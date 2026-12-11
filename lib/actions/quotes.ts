"use server";

import { revalidatePath } from "next/cache";
import { createClient as createSupabase } from "@/lib/supabase/server";
import { auditLog } from "@/lib/audit";
import { getWorkspaceUserId } from "@/lib/workspace";
import { EDITABLE_QUOTE_STATUSES, isQuoteEditable } from "@/lib/quote-status";
import type { Quote, QuoteLine, QuoteStatus, Market } from "@/types/database";

type LineInput = Pick<QuoteLine,
  "position" | "description" | "quantity" | "unit" | "unit_price" | "vat_rate" | "discount_pct"
>;

interface QuoteInput {
  client_id: string;
  market: Market;
  title: string;
  date: string;
  valid_until: string;
  notes?: string;
  terms?: string;
  lines: LineInput[];
}

interface QuoteWithLines extends Quote {
  lines: QuoteLine[];
}

export async function getQuotes(market?: Market, status?: QuoteStatus): Promise<Quote[]> {
  const supabase = await createSupabase();
  const { data: user } = await supabase.auth.getUser();
  if (!user.user) return [];

  let q = supabase
    .from("quotes")
    .select("*, client:clients(id,name,email,market)")
    .order("created_at", { ascending: false });

  if (market) q = q.eq("market", market);
  if (status) q = q.eq("status", status);

  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as Quote[];
}

export async function getQuote(id: string): Promise<QuoteWithLines | null> {
  const supabase = await createSupabase();
  const { data: user } = await supabase.auth.getUser();
  if (!user.user) return null;

  const { data, error } = await supabase
    .from("quotes")
    .select("*, client:clients(*), lines:quote_lines(*)")
    .eq("id", id)
    .order("position", { referencedTable: "quote_lines" })
    .single();

  if (error) return null;
  return data as QuoteWithLines;
}

function calcTotals(lines: LineInput[]): { subtotal_ht: number; total_vat: number; total_ttc: number } {
  let subtotal_ht = 0;
  let total_vat = 0;
  for (const l of lines) {
    const ht = Math.round(l.quantity * l.unit_price * (1 - l.discount_pct / 100) * 100) / 100;
    const vat = Math.round(ht * l.vat_rate / 100 * 100) / 100;
    subtotal_ht += ht;
    total_vat += vat;
  }
  return {
    subtotal_ht: Math.round(subtotal_ht * 100) / 100,
    total_vat: Math.round(total_vat * 100) / 100,
    total_ttc: Math.round((subtotal_ht + total_vat) * 100) / 100,
  };
}

/* Le compteur de numérotation vit sur le profil d'entreprise partagé (workspaceUserId),
   jamais sur le compte du créateur — sinon deux comptes distincts généreraient chacun
   leur propre séquence et produiraient des numéros de document en double. */
async function nextQuoteNumber(supabase: Awaited<ReturnType<typeof createSupabase>>, workspaceUserId: string, market: Market): Promise<string> {
  const col = market === "france" ? "quote_counter_fr" : "quote_counter_gn";
  const pfxCol = market === "france" ? "quote_prefix_fr" : "quote_prefix_gn";

  const { data } = await supabase
    .from("profiles")
    .select(`${col}, ${pfxCol}`)
    .eq("id", workspaceUserId)
    .single();

  if (!data) throw new Error("Profil introuvable");

  const counter: number = (data as Record<string, number>)[col];
  const prefix: string = (data as Record<string, string>)[pfxCol];
  const number = `${prefix}${String(counter).padStart(4, "0")}`;

  await supabase.from("profiles").update({ [col]: counter + 1 }).eq("id", workspaceUserId);
  return number;
}

export async function createQuoteAction(payload: QuoteInput): Promise<{ id: string }> {
  const supabase = await createSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) throw new Error("Non authentifié");
  const workspaceUserId = await getWorkspaceUserId(supabase, auth.user.id);

  const currency = payload.market === "france" ? "EUR" : "GNF";
  const totals = calcTotals(payload.lines);

  /* Le compteur peut être en retard (créations concurrentes, migration de données…) —
     en cas de collision sur le numéro (contrainte UNIQUE), on régénère et retente plutôt
     que d'échouer immédiatement. */
  let quote: { id: string } | null = null;
  let lastError: string | null = null;
  for (let attempt = 0; attempt < 5 && !quote; attempt++) {
    const number = await nextQuoteNumber(supabase, workspaceUserId, payload.market);
    const { data, error: qErr } = await supabase
      .from("quotes")
      .insert({
        user_id: workspaceUserId,
        client_id: payload.client_id,
        market: payload.market,
        number,
        title: payload.title,
        date: payload.date,
        valid_until: payload.valid_until,
        currency,
        notes: payload.notes ?? null,
        terms: payload.terms ?? null,
        ...totals,
      })
      .select("id")
      .single();

    if (!qErr) { quote = data; break; }
    lastError = qErr.message;
    if (qErr.code !== "23505") throw new Error(qErr.message);
  }
  if (!quote) throw new Error(lastError ?? "Échec de la création du devis");

  if (payload.lines.length > 0) {
    const { error: lErr } = await supabase.from("quote_lines").insert(
      payload.lines.map((l) => ({ ...l, quote_id: quote.id }))
    );
    if (lErr) throw new Error(lErr.message);
  }

  auditLog({ action: "quote.created", user_id: auth.user.id, resource_id: quote.id, resource_type: "quote" });
  revalidatePath("/devis");
  return { id: quote.id };
}

/* Modification d'un devis — réservée aux brouillons et aux devis refusés : un devis
   envoyé (en attente de réponse) ne doit plus changer sous les yeux du client.
   Un devis refusé que l'on retravaille repasse en brouillon, prêt à être renvoyé.
   Le numéro est conservé ; le marché aussi (il porte la devise et la numérotation). */
export async function updateQuoteAction(id: string, payload: Omit<QuoteInput, "market">): Promise<{ id: string }> {
  const supabase = await createSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) throw new Error("Non authentifié");

  const { data: existing, error: findErr } = await supabase
    .from("quotes").select("id, status").eq("id", id).single();
  if (findErr || !existing) throw new Error("Devis introuvable");
  if (!isQuoteEditable(existing.status)) throw new Error("Seuls les devis en brouillon ou refusés peuvent être modifiés");

  const totals = calcTotals(payload.lines);
  const { data: updated, error: uErr } = await supabase
    .from("quotes")
    .update({
      client_id: payload.client_id,
      title: payload.title,
      date: payload.date,
      valid_until: payload.valid_until,
      notes: payload.notes ?? null,
      terms: payload.terms ?? null,
      ...totals,
      status: "draft",
      refused_at: null,
    })
    .eq("id", id)
    .in("status", EDITABLE_QUOTE_STATUSES)
    .select("id");
  if (uErr) throw new Error(uErr.message);
  if (!updated?.length) throw new Error("La modification n'a pas été enregistrée");

  /* Remplacement complet des lignes : plus simple et sûr qu'un diff ligne à ligne. */
  const { error: dErr } = await supabase.from("quote_lines").delete().eq("quote_id", id);
  if (dErr) throw new Error(dErr.message);
  if (payload.lines.length > 0) {
    const { error: lErr } = await supabase.from("quote_lines").insert(
      payload.lines.map((l) => ({ ...l, quote_id: id }))
    );
    if (lErr) throw new Error(lErr.message);
  }

  auditLog({ action: "quote.updated", user_id: auth.user.id, resource_id: id, resource_type: "quote" });
  revalidatePath("/devis");
  revalidatePath(`/devis/${id}`);
  return { id };
}

/* Suppression d'un devis et de ses lignes. Interdite une fois converti en facture
   (la facture garde une trace de son devis d'origine). */
export async function deleteQuoteAction(id: string): Promise<void> {
  const supabase = await createSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) throw new Error("Non authentifié");

  const { data: existing, error: findErr } = await supabase
    .from("quotes").select("id, converted_to_invoice_id").eq("id", id).single();
  if (findErr || !existing) throw new Error("Devis introuvable");
  if (existing.converted_to_invoice_id) throw new Error("Ce devis a été converti en facture et ne peut pas être supprimé");

  const { error: lErr } = await supabase.from("quote_lines").delete().eq("quote_id", id);
  if (lErr) throw new Error(lErr.message);

  const { data: deleted, error: qErr } = await supabase.from("quotes").delete().eq("id", id).select("id");
  if (qErr) throw new Error(qErr.message);
  if (!deleted?.length) throw new Error("La suppression n'a pas été effectuée");

  auditLog({ action: "quote.deleted", user_id: auth.user.id, resource_id: id, resource_type: "quote" });
  revalidatePath("/devis");
}

export async function updateQuoteStatusAction(id: string, status: QuoteStatus): Promise<void> {
  const supabase = await createSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) throw new Error("Non authentifié");

  const timestampField: Partial<Record<QuoteStatus, string>> = {
    sent: "sent_at",
    accepted: "accepted_at",
    refused: "refused_at",
  };

  const extra: Record<string, string> = {};
  const field = timestampField[status];
  if (field) extra[field] = new Date().toISOString();

  const { error } = await supabase
    .from("quotes")
    .update({ status, ...extra })
    .eq("id", id);

  if (error) throw new Error(error.message);
  revalidatePath("/devis");
  revalidatePath(`/devis/${id}`);
}

export async function convertQuoteToInvoiceAction(quoteId: string): Promise<{ invoiceId: string }> {
  const supabase = await createSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) throw new Error("Non authentifié");

  const quote = await getQuote(quoteId);
  if (!quote) throw new Error("Devis introuvable");
  if (quote.converted_to_invoice_id) throw new Error("Devis déjà converti");

  /* Import invoice action to reuse counter logic */
  const { createInvoiceAction } = await import("./invoices");
  const { id: invoiceId } = await createInvoiceAction({
    client_id: quote.client_id,
    quote_id: quoteId,
    market: quote.market,
    title: quote.title,
    date: new Date().toISOString().slice(0, 10),
    notes: quote.notes ?? undefined,
    terms: quote.terms ?? undefined,
    lines: (quote.lines ?? []).map((l) => ({
      position: l.position,
      description: l.description,
      quantity: l.quantity,
      unit: l.unit,
      unit_price: l.unit_price,
      vat_rate: l.vat_rate,
      discount_pct: l.discount_pct,
    })),
  });

  await supabase
    .from("quotes")
    .update({ converted_to_invoice_id: invoiceId, status: "accepted" })
    .eq("id", quoteId);

  revalidatePath("/devis");
  revalidatePath("/factures");
  return { invoiceId };
}
