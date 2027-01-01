import type { SupabaseClient } from "@supabase/supabase-js";
import { benifyPurchaseInstant } from "@/lib/benify/issue";
import { stockholmDay } from "@/lib/tickets/event-day";
import { loadCards } from "./decide";
import { CLAIM_MS, issueOrder, mailIssuedOrder, reclaim, saveOrder, type ProcessDeps } from "./process";
import type { FriskvardOrderRow, Provider, ReviewReason } from "./types";

/**
 * Det en människa gör med en order som stannat: utfärda, avfärda, skicka om.
 *
 * Uppgifter som portalens mejl styrkt (ordernummer, belopp, köpdag) tas från
 * raden och går inte att skriva över i formuläret. Bara luckor fylls i.
 */
type Deps = Pick<ProcessDeps, "admin" | "ownerId" | "appUrl" | "sendBenify" | "sendEpassi" | "localeFor" | "now">;

export type HandOutcome = "issued" | "nomail" | "invalid" | "duplicate" | "gone" | "failed";

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const REF: Record<Provider, RegExp> = { benify: /^b:[a-z]+\d+-\d+$/i, epassi: /^[A-Z0-9]{6}$/ };

async function loadRow(admin: SupabaseClient, id: string): Promise<FriskvardOrderRow | null> {
  if (!id) return null;
  const { data, error } = await admin.from("friskvard_orders").select("*").eq("id", id).maybeSingle();
  if (error) return null;
  return data as FriskvardOrderRow | null;
}

function isOpen(row: FriskvardOrderRow, now: Date): boolean {
  if (row.status === "review" || row.status === "dry_run") return true;
  // En körning som dog halvvägs och aldrig fick ett nytt försök.
  return row.status === "processing" && now.getTime() - new Date(row.updated_at).getTime() > CLAIM_MS;
}

export async function issueOrderByHand(
  deps: Deps,
  form: {
    id: string;
    listingId: string;
    name: string;
    email: string;
    orderRef: string;
    amount: string;
    purchaseDay: string;
    pendingId: string;
  }
): Promise<HandOutcome> {
  const now = deps.now ?? new Date();
  const row = await loadRow(deps.admin, form.id);
  if (!row || !isOpen(row, now)) return "gone";

  const { provider } = row;
  const orderRef = row.order_ref ?? (provider === "epassi" ? form.orderRef.toUpperCase() : form.orderRef);
  const amountOre = row.amount_ore ?? Math.round(Number(form.amount.replace(/\s/g, "").replace(",", ".")) * 100);
  const purchasedAt = row.purchased_at ? new Date(row.purchased_at) : benifyPurchaseInstant(form.purchaseDay);
  const name = form.name.slice(0, 120);
  const email = form.email.toLowerCase();
  if (!REF[provider].test(orderRef) || !(amountOre > 0) || !purchasedAt || !name || !EMAIL.test(email)) return "invalid";
  if (purchasedAt.getTime() - now.getTime() > 13 * 3600_000) return "invalid";

  let listingId = form.listingId;
  const pendingId = provider === "epassi" && form.pendingId ? form.pendingId : null;
  if (pendingId) {
    const { data: pending } = await deps.admin
      .from("bookings")
      .select("id, listing_id")
      .eq("id", pendingId)
      .eq("status", "pending")
      .maybeSingle();
    if (!pending) return "gone";
    listingId = pending.listing_id;
  }
  const card = (await loadCards(deps.admin, deps.ownerId)).find((c) => c.id === listingId);
  if (!card) return "invalid";

  const mine = await reclaim(deps.admin, row, {}, now);
  if (!mine) return "gone";
  const release = (reason: ReviewReason) => saveOrder(deps.admin, row.id, { status: "review", reason: row.reason ?? reason }, now);

  let done: Awaited<ReturnType<typeof issueOrder>>;
  try {
    done = await issueOrder(
      deps,
      { provider, orderRef, amountOre, name, email, purchasedAt, purchaseDay: stockholmDay(purchasedAt) },
      card,
      pendingId
    );
  } catch (e) {
    await release("failed");
    throw e;
  }
  if (!done.ok) {
    await release("failed");
    if (done.error === "duplicate") return "duplicate";
    if (done.error === "pending_gone") return "gone";
    return done.error === "invalid" ? "invalid" : "failed";
  }
  await saveOrder(
    deps.admin,
    row.id,
    {
      status: "issued",
      reason: null,
      order_ref: orderRef,
      booking_id: done.bookingId,
      mail_sent_at: done.mailed ? now.toISOString() : null,
      buyer_name: null,
      buyer_email: null,
      mail_subject: null,
    },
    now
  );
  return done.mailed ? "issued" : "nomail";
}

/** Tar bort ordern från listan. Raden ligger kvar så att samma mejl inte öppnar den igen. */
export async function dismissOrder(admin: SupabaseClient, id: string, now = new Date()): Promise<boolean> {
  const row = await loadRow(admin, id);
  if (!row || !isOpen(row, now)) return false;
  const mine = await reclaim(admin, row, {}, now);
  if (!mine) return false;
  await saveOrder(admin, id, { status: "dismissed", buyer_name: null, buyer_email: null, mail_subject: null }, now);
  return true;
}

/** Skickar kortet igen, och rättar adressen om den var fel. */
export async function resendOrderMail(
  deps: Pick<ProcessDeps, "admin" | "appUrl" | "sendBenify" | "sendEpassi" | "localeFor" | "now">,
  form: { id: string; email: string }
): Promise<"resent" | "nomail" | "invalid" | "gone"> {
  const row = await loadRow(deps.admin, form.id);
  if (!row || row.status !== "issued" || !row.booking_id) return "gone";
  const email = form.email.toLowerCase();
  if (!EMAIL.test(email)) return "invalid";
  const { error } = await deps.admin.from("bookings").update({ guest_email: email }).eq("id", row.booking_id).eq("status", "confirmed");
  if (error) return "nomail";
  const now = deps.now ?? new Date();
  if (!(await mailIssuedOrder(deps, row.booking_id))) return "nomail";
  await saveOrder(deps.admin, row.id, { mail_sent_at: now.toISOString() }, now);
  return "resent";
}
