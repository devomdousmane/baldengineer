import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceProfile } from "@/lib/workspace";
import { getClients } from "@/lib/actions/clients";
import { getInvoice } from "@/lib/actions/invoices";
import { NewFactureForm } from "@/components/forms/new-facture-form";
import { isInvoiceEditable } from "@/lib/invoice-status";
import type { Market, Profile } from "@/types/database";

export default async function EditFacturePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const invoice = await getInvoice(id);
  if (!invoice) notFound();
  /* Seules les factures brouillon sans paiement sont modifiables — sinon retour à la fiche. */
  if (!isInvoiceEditable(invoice)) redirect(`/factures/${id}`);

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const profile = await getWorkspaceProfile(supabase, user!.id);

  const market = (profile?.default_market ?? "france") as Market;
  const vatRateDefault = profile?.vat_rate_default ?? 20;
  const paymentTermsDays = profile?.payment_terms_days ?? 30;
  const clients = await getClients();

  return (
    <NewFactureForm
      clients={clients}
      defaultMarket={market}
      vatRateDefault={vatRateDefault}
      paymentTermsDays={paymentTermsDays}
      profile={profile as Profile | null}
      invoice={invoice}
    />
  );
}
