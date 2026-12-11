import type { Invoice } from "@/types/database";

/* Une facture émise (envoyée, payée, transmise en Factur-X…) ne se modifie ni ne se
   supprime : obligation légale de numérotation continue et d'inaltérabilité — on la
   corrige par un avoir. Seul un brouillon sans encaissement reste modifiable. */
type InvoiceLike = Pick<Invoice, "status" | "paid_amount" | "facturx_status">;

export function isInvoiceEditable(inv: InvoiceLike): boolean {
  return inv.status === "draft"
    && Number(inv.paid_amount ?? 0) === 0
    && (!inv.facturx_status || inv.facturx_status === "none");
}

/* Même règle pour la suppression. */
export const isInvoiceDeletable = isInvoiceEditable;
