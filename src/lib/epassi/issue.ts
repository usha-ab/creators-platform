import type { SupabaseClient } from "@supabase/supabase-js";
import { platformCommissionOre } from "@/lib/stripe/commission";
import { passBookingFields } from "@/lib/passes/series-pass";
import type { EpassiPassMail } from "@/lib/email/send-epassi";
import type { Locale } from "@/i18n/config";

/**
 * Utfärdar ett klippkort från ett Epassi-köp vars verifieringskod är känd
 * (ordermejlet). Koden sparas i external_order_ref, som är unik per betalsätt:
 * samma köp kan aldrig ge två kort, hur många gånger mejlet än kommer.
 *
 * Finns en vilande bokning från köpboxen bekräftas den, annars skapas kortet
 * som gästbokning. Kortet får vara stängt för försäljning: det är betalt.
 * Den manuella bekräftelsen på /app/epassi känner inte koden.
 */
export interface EpassiIssueInput {
  listing: { id: string; title: string; session_count: number | null };
  ownerId: string;
  orderRef: string;
  name: string;
  email: string;
  amountOre: number;
  /** Vilande bokning att bekräfta i stället för att skapa en ny. */
  pendingId: string | null;
}

export type EpassiIssueResult =
  | { ok: true; bookingId: string; customerId: string | null; mailed: boolean }
  | { ok: false; error: "duplicate" | "pending_gone" | "failed" };

export async function issueEpassiPass(
  admin: SupabaseClient,
  input: EpassiIssueInput,
  ctx: {
    appUrl: string;
    locale: Locale;
    sendMail: (mail: EpassiPassMail) => Promise<boolean>;
    now?: Date;
  }
): Promise<EpassiIssueResult> {
  const now = ctx.now ?? new Date();
  // Som den manuella vägen: giltigheten räknas från när kortet blir användbart.
  const pass = passBookingFields(input.listing.session_count, now);
  if (!("pass_expires_at" in pass) || !pass.pass_expires_at) return { ok: false, error: "failed" };

  const shared = {
    status: "confirmed",
    external_order_ref: input.orderRef,
    guest_name: input.name,
    guest_email: input.email,
    amount_paid: input.amountOre,
    // Ångerfristen räknas från created_at (withdrawal.ts). Utfärdas kortet långt
    // efter köpet ska kunden ändå få hela fristen, så den börjar nu.
    created_at: now.toISOString(),
    platform_fee_amount: platformCommissionOre(input.amountOre, 1),
    scheduled_at: now.toISOString(),
    ...pass,
  };

  const { data, error } = input.pendingId
    ? await admin
        .from("bookings")
        .update({ ...shared, updated_at: now.toISOString() })
        .eq("id", input.pendingId)
        .eq("payment_method", "epassi")
        .eq("creator_id", input.ownerId)
        .eq("listing_id", input.listing.id)
        .eq("status", "pending")
        .select("id, customer_id")
        .maybeSingle()
    : await admin
        .from("bookings")
        .insert({
          ...shared,
          listing_id: input.listing.id,
          creator_id: input.ownerId,
          customer_id: null,
          booking_type: "ticket",
          payment_method: "epassi",
          is_free: false,
        })
        .select("id, customer_id")
        .single();
  if ((error as { code?: string } | null)?.code === "23505") return { ok: false, error: "duplicate" };
  if (error) {
    console.error("Epassi: kunde inte utfärda klippkortet", error);
    return { ok: false, error: "failed" };
  }
  if (!data) return { ok: false, error: "pending_gone" };

  const mailed = await ctx
    .sendMail({
      to: input.email,
      outcome: "confirmed",
      name: input.name,
      cardName: input.listing.title,
      sessions: pass.sessions_total,
      priceOre: input.amountOre,
      orderRef: input.orderRef,
      issuedAt: now,
      expiresAt: new Date(pass.pass_expires_at),
      ticketUrl: `${ctx.appUrl.replace(/\/$/, "")}/biljett/${data.id}`,
      customerId: data.customer_id,
      locale: ctx.locale,
    })
    .catch((e) => (console.error("Epassi: mejlet med kortet gick inte iväg", e), false));
  return { ok: true, bookingId: data.id, customerId: data.customer_id, mailed };
}
