/**
 * Ushas telefonnummer i säljaruppgifterna (2 kap. 2 § p. 1 distansavtalslagen).
 * Enda stället det skrivs. Internationellt format, till exempel "+46 8 …":
 * samma på alla språk. null = inget nummer valt än, och då visas ingenting.
 * Måste vara satt innan FRISKVARD_AUTO ställs på live.
 */
export const COMPANY_PHONE: string | null = null;

/** Säljarraden i mejlen, med telefonnumret sist när det finns ett. */
export function withCompanyPhone(sellerLine: string, phone: string | null = COMPANY_PHONE): string {
  const number = phone?.trim();
  return number ? `${sellerLine}, ${number}` : sellerLine;
}
