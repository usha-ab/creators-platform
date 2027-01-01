/**
 * Friskvårdsordrar: klippkort köpta i Benifex (Benify) eller Epassi.
 *
 * Ingen av portalerna har ett API mot Usha. Ordern kommer som mejl, och den
 * automatiska vägen läser mejlet. Se docs/friskvard-automatik.md.
 */
export type Provider = "benify" | "epassi";

/** Så heter portalen för människor. */
export const PROVIDER_NAME: Record<Provider, string> = { benify: "Benifex", epassi: "Epassi" };

/** En order vars mejl stämde på varje punkt. */
export interface FriskvardOrder {
  provider: Provider;
  /** Benifex: ordernumret. Epassi: verifieringskoden. Unik per köp. */
  orderRef: string;
  sessions: number;
  amountOre: number;
  name: string;
  /** null = mejlet saknade en användbar adress. */
  email: string | null;
  purchasedAt: Date;
  /** Köpdagen i svensk tid, YYYY-MM-DD. */
  purchaseDay: string;
}

/** Varför en order inte utfärdades av sig själv. Texterna: friskvardOrders.reason_*. */
export const REVIEW_REASONS = [
  "sender_unverified",
  "cancellation",
  "unknown_mail",
  "unreadable",
  "missing_email",
  "unknown_card",
  "price_mismatch",
  "ambiguous_card",
  "date",
  "pending_unclear",
  "maybe_issued",
  "failed",
] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];

/** Saker att titta på för en order som ändå utfärdades. */
export type OrderWarning = "possible_double" | "already_issued";

export interface FriskvardOrderRow {
  id: string;
  dedupe_key: string;
  provider: Provider;
  order_ref: string | null;
  status: "processing" | "issued" | "review" | "dry_run" | "dismissed";
  reason: ReviewReason | null;
  warnings: OrderWarning[];
  sessions: number | null;
  amount_ore: number | null;
  purchased_at: string | null;
  buyer_name: string | null;
  buyer_email: string | null;
  mail_subject: string | null;
  booking_id: string | null;
  mail_sent_at: string | null;
  attempt: number;
  created_at: string;
  updated_at: string;
}

export type FriskvardMode = "off" | "dry" | "live";

/** Strömbrytaren FRISKVARD_AUTO. Allt utom exakt "dry" och "live" är av. */
export function friskvardMode(value: string | undefined = process.env.FRISKVARD_AUTO): FriskvardMode {
  const v = value?.trim();
  return v === "live" || v === "dry" ? v : "off";
}

/** Ägaren av friskvårdskorten, och den som får notiserna. Samma som api/internal/notify. */
export function friskvardOwnerId(): string {
  return process.env.NOTIFY_OWNER_ID || "15d852ed-1f33-446f-9bcb-821c2444c84f";
}
