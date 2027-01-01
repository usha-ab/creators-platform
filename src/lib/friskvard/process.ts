import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import PostalMime from "postal-mime";
import { issueBenifyPass, type BenifyPassMail } from "@/lib/benify/issue";
import { withdrawalLastDay } from "@/lib/bookings/withdrawal";
import { issueEpassiPass } from "@/lib/epassi/issue";
import type { EpassiPassMail } from "@/lib/email/send-epassi";
import type { CreateNotificationParams } from "@/lib/notifications/create";
import type { Locale } from "@/i18n/config";
import { decideOrder, findByRef, type FriskvardCard } from "./decide";
import { parseOrderMail } from "./parse";
import { verifySender, type DnsResolver } from "./verify-sender";
import {
  PROVIDER_NAME,
  type FriskvardMode,
  type FriskvardOrder,
  type FriskvardOrderRow,
  type OrderWarning,
  type Provider,
  type ReviewReason,
} from "./types";

/**
 * Från ordermejl till klippkort. Anropas av /api/internal/friskvard-order.
 *
 * Ofarlig att köra om: raden i friskvard_orders låser ordern, och det unika
 * indexet på bookings hindrar ett andra kort även om låset skulle svikta.
 * Kastar bara vid fel som går över (databas, DNS); då levereras mejlet igen.
 */
export interface ProcessDeps {
  admin: SupabaseClient;
  mode: Exclude<FriskvardMode, "off">;
  ownerId: string;
  appUrl: string;
  sendBenify: (mail: BenifyPassMail) => Promise<boolean>;
  sendEpassi: (mail: EpassiPassMail) => Promise<boolean>;
  notify: (n: CreateNotificationParams) => Promise<void>;
  localeFor: (email: string) => Promise<Locale>;
  now?: Date;
  resolver?: DnsResolver;
  recipient?: string;
}

export type ProcessResult =
  | { result: "ignored" }
  /** Försök igen senare: DNS svarade inte, eller så behandlas ordern just nu. */
  | { result: "retry"; why: "dns" | "busy" }
  | { result: "review"; reason: ReviewReason }
  | { result: "issued"; mailed: boolean; warnings: OrderWarning[] }
  | { result: "already" }
  | { result: "dry_run"; would: "issue" | "already" | ReviewReason };

/** Så länge äger en körning ordern innan en ny får ta över. */
export const CLAIM_MS = 2 * 60_000;
/** Fler ostyrkta mejl än så på listan är brus, inte ordrar. */
const MAX_UNVERIFIED = 10;

const TABLE = "friskvard_orders";

export const orderPage = (p: Provider) => (p === "benify" ? "/app/benify" : "/app/epassi");

/** Uppdaterar raden. Ett fel här får aldrig passera tyst: då vore listan osann. */
export async function saveOrder(admin: SupabaseClient, id: string, patch: Partial<FriskvardOrderRow>, now = new Date()) {
  const { error } = await admin.from(TABLE).update({ ...patch, updated_at: now.toISOString() }).eq("id", id);
  if (error) throw error;
}

/** Tar över en rad. null = någon annan hann före. */
export async function reclaim(admin: SupabaseClient, row: FriskvardOrderRow, patch: Partial<FriskvardOrderRow>, now: Date) {
  const { data, error } = await admin
    .from(TABLE)
    .update({ ...patch, status: "processing", attempt: row.attempt + 1, updated_at: now.toISOString() })
    .eq("id", row.id)
    .eq("attempt", row.attempt)
    .eq("status", row.status)
    .select("*")
    .maybeSingle();
  if (error) throw error;
  return data as FriskvardOrderRow | null;
}

type Facts = Pick<
  FriskvardOrderRow,
  "provider" | "order_ref" | "sessions" | "amount_ore" | "purchased_at" | "buyer_name" | "buyer_email" | "mail_subject"
>;

const isStale = (row: FriskvardOrderRow, now: Date) => now.getTime() - new Date(row.updated_at).getTime() > CLAIM_MS;

async function insertRow(admin: SupabaseClient, row: Partial<FriskvardOrderRow>, now: Date) {
  const { data, error } = await admin
    .from(TABLE)
    .insert({ warnings: [], attempt: 1, ...row, created_at: now.toISOString(), updated_at: now.toISOString() })
    .select("*")
    .single();
  if (!error) return { fresh: data as FriskvardOrderRow, old: null };
  if ((error as { code?: string }).code !== "23505") throw error;
  const { data: old, error: readError } = await admin.from(TABLE).select("*").eq("dedupe_key", row.dedupe_key).maybeSingle();
  if (readError || !old) throw readError ?? new Error("friskvard_orders: raden försvann");
  return { fresh: null, old: old as FriskvardOrderRow };
}

/** Utfärdar kortet och mejlar köparen. Delas av mejlvägen och knappen på sidan. */
export async function issueOrder(
  deps: Pick<ProcessDeps, "admin" | "ownerId" | "appUrl" | "sendBenify" | "sendEpassi" | "localeFor" | "now">,
  order: Omit<FriskvardOrder, "email" | "sessions"> & { email: string },
  card: FriskvardCard,
  pendingId: string | null
): Promise<{ ok: true; bookingId: string; customerId: string | null; mailed: boolean } | { ok: false; error: string }> {
  const locale = await deps.localeFor(order.email);
  if (order.provider === "benify") {
    const r = await issueBenifyPass(
      deps.admin,
      {
        listingId: card.id,
        name: order.name,
        email: order.email,
        orderNo: order.orderRef,
        amountKr: order.amountOre / 100,
        purchaseDay: order.purchaseDay,
        locale,
      },
      {
        actorId: deps.ownerId,
        isAdmin: false,
        appUrl: deps.appUrl,
        sendMail: deps.sendBenify,
        now: deps.now,
        allowInactive: true,
      }
    );
    return r.ok ? { ok: true, bookingId: r.bookingId, customerId: null, mailed: r.mailed } : r;
  }
  return issueEpassiPass(
    deps.admin,
    {
      listing: card,
      ownerId: deps.ownerId,
      orderRef: order.orderRef,
      name: order.name,
      email: order.email,
      amountOre: order.amountOre,
      purchasedAt: order.purchasedAt,
      pendingId,
    },
    { appUrl: deps.appUrl, locale, sendMail: deps.sendEpassi, now: deps.now }
  );
}

/** Skickar mejlet med kortet igen, för en order som redan är utfärdad. */
export async function mailIssuedOrder(
  deps: Pick<ProcessDeps, "admin" | "appUrl" | "sendBenify" | "sendEpassi" | "localeFor">,
  bookingId: string
): Promise<boolean> {
  const { data: b, error } = await deps.admin
    .from("bookings")
    .select(
      "id, status, payment_method, external_order_ref, customer_id, guest_name, guest_email, created_at, sessions_total, pass_expires_at, amount_paid, listings(title)"
    )
    .eq("id", bookingId)
    .maybeSingle();
  if (error) throw error;
  // Ett ångrat eller avbokat kort ska inte mejlas ut på nytt.
  if (!b || b.status !== "confirmed" || !b.guest_email || !b.pass_expires_at) return false;
  const listing = (Array.isArray(b.listings) ? b.listings[0] : b.listings) as { title: string } | null;
  const ticketUrl = `${deps.appUrl.replace(/\/$/, "")}/biljett/${b.id}`;
  const shared = {
    to: b.guest_email as string,
    name: (b.guest_name || b.guest_email) as string,
    locale: await deps.localeFor(b.guest_email),
    cardName: listing?.title ?? "",
    expiresAt: new Date(b.pass_expires_at),
    ticketUrl,
  };
  if (b.payment_method === "benify") {
    const purchasedAt = new Date(b.created_at);
    return deps.sendBenify({
      ...shared,
      sessions: b.sessions_total,
      priceOre: b.amount_paid,
      purchasedAt,
      orderNo: b.external_order_ref ?? "",
      withdrawalLastDay: withdrawalLastDay(purchasedAt),
    });
  }
  return deps.sendEpassi({ ...shared, outcome: "confirmed", sessions: b.sessions_total, customerId: b.customer_id });
}

export async function processOrderMail(raw: Buffer, deps: ProcessDeps): Promise<ProcessResult> {
  const now = deps.now ?? new Date();
  const { admin } = deps;

  const sender = await verifySender(raw, { resolver: deps.resolver, recipient: deps.recipient });
  if (sender.result === "other") return { result: "ignored" };
  if (sender.result === "temporary") return { result: "retry", why: "dns" };
  const { provider } = sender;

  const mail = await PostalMime.parse(raw);
  const subject = (mail.subject ?? "").slice(0, 200);
  const mailKey = `mail:${createHash("sha256").update([provider, subject, mail.date ?? "", mail.messageId ?? ""].join("\n")).digest("hex")}`;

  // Okänd avsändare: uppgifterna i mejlet sparas inte som order. Ett falskt
  // mejl får varken ge ett kort eller ta ett riktigt ordernummer i anspråk.
  const parsed =
    sender.result === "unverified"
      ? ({ kind: "review", reason: "sender_unverified", orderRef: null } as const)
      : parseOrderMail(provider, { subject, text: mail.text, html: mail.html, date: new Date(mail.date ?? NaN) });
  if (sender.result === "unverified") console.warn(`Friskvård: ostyrkt avsändare (${provider}): ${sender.detail}`);
  if (parsed.kind === "ignore") return { result: "ignored" };

  const order = parsed.kind === "order" ? parsed.order : null;
  const orderRef = order?.orderRef ?? (parsed.kind === "review" ? parsed.orderRef : null);
  const facts: Facts = {
    provider,
    order_ref: orderRef,
    sessions: order?.sessions ?? null,
    amount_ore: order?.amountOre ?? null,
    purchased_at: order?.purchasedAt.toISOString() ?? null,
    buyer_name: order?.name ?? null,
    buyer_email: order?.email ?? null,
    // Ämnet bär köparens namn. Behövs bara när det inte finns något ordernummer att slå på.
    mail_subject: orderRef ? null : subject,
  };
  const dedupe_key = orderRef ? `${provider}:${orderRef}` : mailKey;

  if (parsed.kind === "review" && parsed.reason === "sender_unverified") {
    const { count, error } = await admin
      .from(TABLE)
      .select("id", { count: "exact", head: true })
      .eq("status", "review")
      .eq("reason", "sender_unverified");
    if (error) throw error;
    if ((count ?? 0) >= MAX_UNVERIFIED) return { result: "ignored" };
  }

  // ---- Torrkörning: samma beslut, men bara en rad på listan. ----
  if (deps.mode === "dry") {
    let would: "issue" | "already" | ReviewReason;
    let warnings: OrderWarning[] = [];
    if (order) {
      const d = await decideOrder(admin, order, { ownerId: deps.ownerId, now });
      would = d.action === "review" ? d.reason : d.action;
      if (d.action === "issue") warnings = d.warnings;
      if (d.action === "already") warnings = ["already_issued"];
    } else {
      would = (parsed as { reason: ReviewReason }).reason;
    }
    const reason = would === "issue" || would === "already" ? null : would;
    const { old } = await insertRow(admin, { dedupe_key, ...facts, status: "dry_run", reason, warnings }, now);
    if (old?.status === "dry_run") await saveOrder(admin, old.id, { ...facts, reason, warnings }, now);
    return { result: "dry_run", would };
  }

  // ---- Skarpt. Lås ordern först. ----
  const claimed = await insertRow(admin, { dedupe_key, ...facts, status: "processing" }, now);
  let row = claimed.fresh;
  let interrupted = false;
  if (!row) {
    const old = claimed.old!;
    if (old.status === "issued" || old.status === "dismissed") return { result: "already" };
    if (old.status === "processing" && !isStale(old, now)) return { result: "retry", why: "busy" };
    interrupted = old.status === "processing";
    row = await reclaim(admin, old, { ...facts, reason: null, warnings: [] }, now);
    if (!row) return { result: "retry", why: "busy" };
  }
  const id = row.id;
  const link = orderPage(provider);
  const label = { provider: PROVIDER_NAME[provider], order: orderRef ?? "–" };

  const review = async (reason: ReviewReason): Promise<ProcessResult> => {
    await saveOrder(admin, id, { status: "review", reason }, now);
    await deps.notify({
      userId: deps.ownerId,
      type: "booking_new",
      titleKey: "friskvardReviewTitle",
      bodyKey: "friskvardReviewMsg",
      params: label,
      link,
      pushTag: `friskvard-${id}`,
    });
    return { result: "review", reason };
  };
  const issued = async (bookingId: string, mailed: boolean, warnings: OrderWarning[]): Promise<ProcessResult> => {
    await saveOrder(
      admin,
      id,
      {
        status: "issued",
        reason: null,
        warnings,
        booking_id: bookingId,
        mail_sent_at: mailed ? now.toISOString() : null,
        // Uppgifterna finns i bokningen nu.
        buyer_name: null,
        buyer_email: null,
      },
      now
    );
    if (!warnings.includes("already_issued")) {
      await deps.notify({
        userId: deps.ownerId,
        type: "booking_new",
        titleKey: mailed ? "friskvardIssuedTitle" : "friskvardMailFailedTitle",
        bodyKey: !mailed
          ? "friskvardMailFailedMsg"
          : warnings.includes("possible_double")
            ? "friskvardDoubleMsg"
            : "friskvardIssuedMsg",
        params: { ...label, name: order?.name ?? "" },
        link,
        pushTag: `friskvard-${id}`,
      });
    }
    return { result: "issued", mailed, warnings };
  };

  if (!order) return review((parsed as { reason: ReviewReason }).reason);

  /** Kortet finns redan. Avbröts vi mellan kort och mejl skickas mejlet nu, annars utfärdades det för hand. */
  const already = async (bookingId: string): Promise<ProcessResult> => {
    if (!interrupted) return issued(bookingId, false, ["already_issued"]);
    return issued(bookingId, await mailIssuedOrder(deps, bookingId).catch(() => false), []);
  };

  const decision = await decideOrder(admin, order, { ownerId: deps.ownerId, now });
  if (decision.action === "already") return already(decision.bookingId);
  if (decision.action === "review") return review(decision.reason);

  const done = await issueOrder(deps, { ...order, email: order.email! }, decision.card, decision.pendingId);
  if (done.ok) {
    if (done.customerId) {
      await deps.notify({
        userId: done.customerId,
        type: "booking_confirmed",
        titleKey: "epassiConfirmedTitle",
        bodyKey: "epassiConfirmedMsg",
        params: { service: decision.card.title },
        link: `/biljett/${done.bookingId}`,
      });
    }
    return issued(done.bookingId, done.mailed, decision.warnings);
  }
  if (done.error === "duplicate") {
    const existing = await findByRef(admin, provider, order.orderRef);
    if (existing) return already(existing.id);
  }
  return review("failed");
}
