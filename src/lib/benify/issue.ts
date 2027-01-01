import type { SupabaseClient } from "@supabase/supabase-js";
import type { Locale } from "@/i18n/config";
import { platformCommissionOre } from "@/lib/stripe/commission";
import { passExpiryFrom } from "@/lib/passes/series-pass";
import { withdrawalLastDay } from "@/lib/bookings/withdrawal";
import { stockholmLocalToUtcISO } from "@/lib/time";

/**
 * Klippkort köpta med friskvårdsbidrag i Benify (Benifex).
 *
 * Benify har inget API mot Usha: köpet görs i Benify-portalen och Usha får ett
 * mejl med ordern. Ägaren av kortet (eller en admin) utfärdar då kortet här,
 * som en gästbokning med payment_method 'benify'. Underlag: juristen
 * 2026-12-07 (benify-texter, del D).
 *
 * Köpdagen i Benify är den dag avtalet ingicks (2 kap. 12 §
 * distansavtalslagen). Därför sätts created_at till köpdagen: ångerfristen i
 * withdrawal.ts räknas från created_at, och giltighetstiden (lika många
 * månader som klipp) räknas från samma dag, inte från utfärdandet.
 */

/** Äldre köp än så här är ett skrivfel, inte en order som väntat. */
export const BENIFY_MAX_AGE_DAYS = 60;

export interface BenifyIssueInput {
  listingId: string;
  name: string;
  email: string;
  orderNo: string;
  /** Beloppet i Benify, i kronor inkl. moms. */
  amountKr: number;
  /** Köpdagen i Benify, YYYY-MM-DD (svensk tid). */
  purchaseDay: string;
  locale: Locale;
}

export type BenifyIssueError = "invalid" | "card" | "forbidden" | "duplicate" | "failed";

export type BenifyIssueResult =
  | { ok: true; bookingId: string; ticketUrl: string; mailed: boolean }
  | { ok: false; error: BenifyIssueError };

export interface BenifyPassMail {
  to: string;
  name: string;
  locale: Locale;
  cardName: string;
  sessions: number;
  priceOre: number;
  purchasedAt: Date;
  orderNo: string;
  expiresAt: Date;
  ticketUrl: string;
  /** Sista dag att ångra köpet, YYYY-MM-DD. */
  withdrawalLastDay: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Köpdagen som ett ögonblick: mitt på dagen svensk tid, så att dagen aldrig glider. */
export function benifyPurchaseInstant(day: string): Date | null {
  if (!DAY.test(day)) return null;
  const iso = stockholmLocalToUtcISO(`${day}T12:00`);
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day ? null : d;
}

/** Rensar och kontrollerar formuläret. null = något saknas eller är orimligt. */
export function validateBenifyInput(raw: BenifyIssueInput, now: Date = new Date()): (BenifyIssueInput & { purchasedAt: Date }) | null {
  const name = raw.name.trim().slice(0, 120);
  const email = raw.email.trim().toLowerCase().slice(0, 254);
  const orderNo = raw.orderNo.trim().slice(0, 64);
  if (!UUID.test(raw.listingId) || !name || !EMAIL.test(email) || !orderNo) return null;
  if (!Number.isFinite(raw.amountKr) || raw.amountKr <= 0 || raw.amountKr > 100_000) return null;
  const purchasedAt = benifyPurchaseInstant(raw.purchaseDay);
  if (!purchasedAt) return null;
  // Köpdagen får inte ligga i framtiden (svensk tid) och inte vara för gammal.
  const today = benifyPurchaseInstant(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm" }).format(now));
  if (!today || purchasedAt.getTime() > today.getTime()) return null;
  if (today.getTime() - purchasedAt.getTime() > BENIFY_MAX_AGE_DAYS * 24 * 3600_000) return null;
  return { ...raw, name, email, orderNo, amountKr: Math.round(raw.amountKr * 100) / 100, purchasedAt };
}

/**
 * Utfärdar kortet och skickar bekräftelsen (2 kap. 4 §), som också bär
 * ångerinformationen och länken till ångerfunktionen (/biljett/[id]).
 */
export async function issueBenifyPass(
  admin: SupabaseClient,
  raw: BenifyIssueInput,
  ctx: {
    actorId: string;
    isAdmin: boolean;
    appUrl: string;
    sendMail: (mail: BenifyPassMail) => Promise<boolean>;
    now?: Date;
    /**
     * Utfärda även ett kort som slutat säljas. Bara för ordrar som redan är
     * betalda (friskvårdsordrar): kortet öppnas inte för försäljning.
     */
    allowInactive?: boolean;
  }
): Promise<BenifyIssueResult> {
  const input = validateBenifyInput(raw, ctx.now ?? new Date());
  if (!input) return { ok: false, error: "invalid" };

  const { data: listing } = await admin
    .from("listings")
    .select("id, user_id, title, listing_type, session_count, is_active, is_wellness_eligible")
    .eq("id", input.listingId)
    .maybeSingle();
  if (
    !listing ||
    listing.listing_type !== "package" ||
    !(listing.session_count > 0) ||
    (!listing.is_active && !ctx.allowInactive) ||
    !listing.is_wellness_eligible
  ) {
    return { ok: false, error: "card" };
  }
  if (listing.user_id !== ctx.actorId && !ctx.isAdmin) return { ok: false, error: "forbidden" };

  const { data: existing } = await admin
    .from("bookings")
    .select("id")
    .eq("payment_method", "benify")
    .eq("external_order_ref", input.orderNo)
    .maybeSingle();
  if (existing) return { ok: false, error: "duplicate" };

  const sessions = Number(listing.session_count);
  const priceOre = Math.round(input.amountKr * 100);
  const expiresAt = passExpiryFrom(input.purchasedAt, sessions);
  const purchasedIso = input.purchasedAt.toISOString();

  const { data: booking, error } = await admin
    .from("bookings")
    .insert({
      listing_id: listing.id,
      creator_id: listing.user_id,
      customer_id: null,
      status: "confirmed",
      booking_type: "ticket",
      created_at: purchasedIso,
      scheduled_at: purchasedIso,
      payment_method: "benify",
      external_order_ref: input.orderNo,
      guest_name: input.name,
      guest_email: input.email,
      sessions_total: sessions,
      sessions_redeemed: 0,
      pass_expires_at: expiresAt.toISOString(),
      amount_paid: priceOre,
      // Samma provision som kortkassan och Epassi, även på Ushas egna kvällar.
      platform_fee_amount: platformCommissionOre(priceOre, 1),
      is_free: false,
    })
    .select("id")
    .single();
  if (error || !booking) {
    if ((error as { code?: string } | null)?.code === "23505") return { ok: false, error: "duplicate" };
    console.error("Benify: kunde inte utfärda klippkortet", error);
    return { ok: false, error: "failed" };
  }

  const ticketUrl = `${ctx.appUrl.replace(/\/$/, "")}/biljett/${booking.id}`;
  let mailed = false;
  try {
    mailed = await ctx.sendMail({
      to: input.email,
      name: input.name,
      locale: input.locale,
      cardName: listing.title,
      sessions,
      priceOre,
      purchasedAt: input.purchasedAt,
      orderNo: input.orderNo,
      expiresAt,
      ticketUrl,
      withdrawalLastDay: withdrawalLastDay(input.purchasedAt),
    });
  } catch (err) {
    console.error("Benify: bekräftelsemejlet gick inte iväg", err);
  }
  return { ok: true, bookingId: booking.id, ticketUrl, mailed };
}
