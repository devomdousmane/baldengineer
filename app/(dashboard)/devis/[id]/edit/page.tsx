import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceProfile } from "@/lib/workspace";
import { getClients } from "@/lib/actions/clients";
import { getQuote } from "@/lib/actions/quotes";
import { NewDevisForm } from "@/components/forms/new-devis-form";
import { isQuoteEditable } from "@/lib/quote-status";
import type { Market, Profile } from "@/types/database";

export default async function EditDevisPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const quote = await getQuote(id);
  if (!quote) notFound();
  /* Seuls les brouillons et les devis refusés sont modifiables — sinon retour à la fiche. */
  if (!isQuoteEditable(quote.status)) redirect(`/devis/${id}`);

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const profile = await getWorkspaceProfile(supabase, user!.id);

  const market = (profile?.default_market ?? "france") as Market;
  const vatRateDefault = profile?.vat_rate_default ?? 20;
  const clients = await getClients();

  return (
    <NewDevisForm
      clients={clients}
      defaultMarket={market}
      vatRateDefault={vatRateDefault}
      profile={profile as Profile | null}
      quote={quote}
    />
  );
}
