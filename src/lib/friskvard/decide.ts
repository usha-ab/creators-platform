import type { SupabaseClient } from "@supabase/supabase-js";
import { BENIFY_MAX_AGE_DAYS } from "@/lib/benify/issue";
import type { FriskvardOrder, OrderWarning, Provider, ReviewReason } from "./types";

/**
 * Vad ska hända med ordern? Läser bara, skriver aldrig: torrkörningen och den
 * skarpa vägen fattar därför samma beslut.
 */
export interface FriskvardCard {
  id: string;
  title: string;
  price: number | null;
  session_count: number | null;
  is_active: boolean;
}

export type Decision =
  /** Ordern har redan ett kort. */
  | { action: "already"; bookingId: string; status: string }
  | { action: "issue"; card: FriskvardCard; pendingId: string | null; warnings: OrderWarning[] }
  | { action: "review"; reason: ReviewReason; card: FriskvardCard | null };

const DAY_MS = 24 * 3600_000;
/** Två köp av samma kort inom så här många dagar flaggas som möjligt dubbelköp. */
export const DOUBLE_WINDOW_DAYS = 7;

/**
 * Ägarens friskvårdskort, även de som slutat säljas: ett kort som betalats
 * innan det stängdes ska gå att utfärda. Det öppnas inte för försäljning.
 */
export async function loadCards(admin: SupabaseClient, ownerId: string): Promise<FriskvardCard[]> {
  const { data, error } = await admin
    .from("listings")
    .select("id, title, price, session_count, is_active")
    .eq("user_id", ownerId)
    .eq("listing_type", "package")
    .eq("is_wellness_eligible", true);
  if (error) throw error;
  return ((data ?? []) as FriskvardCard[]).filter((c) => (c.session_count ?? 0) > 0);
}

/** Antal klipp OCH exakt pris. Aldrig det närmaste. */
export function matchCard(
  cards: FriskvardCard[],
  order: Pick<FriskvardOrder, "sessions" | "amountOre">
): { card: FriskvardCard } | { reason: ReviewReason } {
  const sameSize = cards.filter((c) => c.session_count === order.sessions);
  if (sameSize.length === 0) return { reason: "unknown_card" };
  const exact = sameSize.filter((c) => Math.round((c.price ?? 0) * 100) === order.amountOre);
  if (exact.length === 0) return { reason: "price_mismatch" };
  return exact.length === 1 ? { card: exact[0] } : { reason: "ambiguous_card" };
}

/** Jämförbar form av ett namn: små bokstäver, utan accenter och dubbla mellanslag. */
export function nameKey(name: string | null | undefined): string {
  return (name ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export async function findByRef(admin: SupabaseClient, provider: Provider, orderRef: string) {
  const { data, error } = await admin
    .from("bookings")
    .select("id, status")
    .eq("payment_method", provider)
    .eq("external_order_ref", orderRef)
    .maybeSingle();
  if (error) throw error;
  return data as { id: string; status: string } | null;
}

interface EpassiRow {
  id: string;
  listing_id: string;
  status: string;
  customer_id: string | null;
  guest_name: string | null;
  guest_email: string | null;
  scheduled_at: string | null;
}

/**
 * Epassi-köpet kan ha börjat hos oss (vilande bokning från köpboxen). Bekräftas
 * bara när det är säkert att det är samma köp: samma kort och samma e-post.
 * Är den skapad av ett inloggat konto måste också kontots adress stämma,
 * annars kunde någon lägga en vilande bokning i en annans namn och få kortet.
 *
 * Liknar något utan att stämma stannar ordern hos Pablo. Att skapa ett nytt
 * kort bredvid en vilande bokning vore att ge två kort för ett köp.
 */
async function epassiPending(
  admin: SupabaseClient,
  ownerId: string,
  order: FriskvardOrder,
  email: string,
  card: FriskvardCard
): Promise<{ pendingId: string | null } | { reason: ReviewReason }> {
  const { data, error } = await admin
    .from("bookings")
    .select("id, listing_id, status, customer_id, guest_name, guest_email, scheduled_at")
    .eq("payment_method", "epassi")
    .eq("creator_id", ownerId)
    .is("external_order_ref", null)
    .in("status", ["pending", "confirmed", "completed"]);
  if (error) throw error;
  const rows = (data ?? []) as EpassiRow[];

  const ids = [...new Set(rows.map((r) => r.customer_id).filter((x): x is string => !!x))];
  const profiles = new Map<string, { email: string | null; full_name: string | null }>();
  if (ids.length) {
    const { data: people, error: pErr } = await admin.from("profiles").select("id, email, full_name").in("id", ids);
    if (pErr) throw pErr;
    for (const p of people ?? []) profiles.set(p.id, p);
  }

  const wanted = nameKey(order.name);
  const facts = rows.map((r) => {
    const profile = r.customer_id ? profiles.get(r.customer_id) : undefined;
    const account = profile?.email?.trim().toLowerCase() ?? null;
    const guest = r.guest_email?.trim().toLowerCase() ?? null;
    return {
      row: r,
      sameEmail: guest === email || account === email,
      certain: (guest ?? account) === email && (!r.customer_id || account === email),
      sameName: [r.guest_name, profile?.full_name].some((n) => nameKey(n) === wanted),
    };
  });
  const related = facts.filter((f) => f.sameEmail || f.sameName);

  const pending = related.filter((f) => f.row.status === "pending");
  const sure = pending.filter((f) => f.certain && f.row.listing_id === card.id);
  if (sure.length === 1 && pending.length === 1) return { pendingId: sure[0].row.id };
  if (pending.length > 0) return { reason: "pending_unclear" };

  // Bekräftad för hand, utan verifieringskod, efter köpet: troligen samma köp.
  const since = order.purchasedAt.getTime() - DAY_MS;
  const handled = related.some(
    (f) => f.row.listing_id === card.id && f.row.scheduled_at && new Date(f.row.scheduled_at).getTime() >= since
  );
  return handled ? { reason: "maybe_issued" } : { pendingId: null };
}

export async function decideOrder(
  admin: SupabaseClient,
  order: FriskvardOrder,
  ctx: { ownerId: string; now: Date }
): Promise<Decision> {
  const existing = await findByRef(admin, order.provider, order.orderRef);
  if (existing) return { action: "already", bookingId: existing.id, status: existing.status };

  const match = matchCard(await loadCards(admin, ctx.ownerId), order);
  if ("reason" in match) return { action: "review", reason: match.reason, card: null };
  const { card } = match;
  const review = (reason: ReviewReason): Decision => ({ action: "review", reason, card });
  if (!order.email) return review("missing_email");
  const email = order.email;

  const age = ctx.now.getTime() - order.purchasedAt.getTime();
  // Benifex köpdag är satt till mitt på dagen, så ett morgonköp ligger några timmar fram.
  if (age < -13 * 3600_000 || age > BENIFY_MAX_AGE_DAYS * DAY_MS) return review("date");

  let pendingId: string | null = null;
  if (order.provider === "epassi") {
    const pending = await epassiPending(admin, ctx.ownerId, order, email, card);
    if ("reason" in pending) return review(pending.reason);
    pendingId = pending.pendingId;
  }

  const { data: recent, error } = await admin
    .from("bookings")
    .select("id, created_at, payment_method")
    .eq("listing_id", card.id)
    .eq("guest_email", email)
    .in("status", ["confirmed", "completed"]);
  if (error) throw error;
  const double = ((recent ?? []) as { created_at: string }[]).some(
    (b) => Math.abs(new Date(b.created_at).getTime() - order.purchasedAt.getTime()) <= DOUBLE_WINDOW_DAYS * DAY_MS
  );
  return { action: "issue", card, pendingId, warnings: double ? ["possible_double"] : [] };
}
