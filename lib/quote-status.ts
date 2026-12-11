import type { QuoteStatus } from "@/types/database";

/* Statuts dans lesquels un devis peut être modifié : brouillon, ou refusé par le
   client (on le retravaille puis on le renvoie). Un devis envoyé, accepté ou
   expiré reste figé. */
export const EDITABLE_QUOTE_STATUSES: QuoteStatus[] = ["draft", "refused"];

export function isQuoteEditable(status: QuoteStatus): boolean {
  return EDITABLE_QUOTE_STATUSES.includes(status);
}
