import { getTranslations } from "next-intl/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadCards, type FriskvardCard } from "@/lib/friskvard/decide";
import { orderPage } from "@/lib/friskvard/process";
import { friskvardMode, friskvardOwnerId, REVIEW_REASONS, type FriskvardOrderRow, type Provider } from "@/lib/friskvard/types";
import { stockholmDay } from "@/lib/tickets/event-day";
import { dismissFriskvardOrderAction, issueFriskvardOrderAction, resendFriskvardMailAction } from "./actions";

/**
 * Ordermejlen från portalen: det som väntar på en människa överst, sedan det
 * som utfärdats av sig självt. Visas bara för admin, på /app/benify och
 * /app/epassi. Tomt tills migrationen är körd och automatiken påslagen.
 */
type IssuedRow = FriskvardOrderRow & {
  bookings: { status: string; guest_name: string | null; guest_email: string | null } | null;
};
type PendingRow = { id: string; guest_name: string | null; guest_email: string | null; listings: { title: string } | null };

const OUTCOMES = ["issued", "nomail", "invalid", "duplicate", "gone", "failed", "dismissed", "resent"] as const;
const BAD = new Set<string>(["nomail", "invalid", "duplicate", "gone", "failed"]);

const input =
  "mt-1 w-full rounded-lg border border-[var(--usha-border)] bg-[var(--usha-black)] px-3 py-2 text-sm text-[var(--usha-white)]";
const label = "block text-xs text-[var(--usha-muted)]";
const ghost = "rounded-lg border border-[var(--usha-border)] px-3 py-2 text-sm";

export async function FriskvardOrderInbox({
  admin,
  provider,
  outcome,
}: {
  admin: SupabaseClient;
  provider: Provider;
  outcome?: string;
}) {
  const base = () => admin.from("friskvard_orders").select("*").eq("provider", provider);
  const [open, done] = await Promise.all([
    base().in("status", ["review", "dry_run", "processing"]).order("created_at", { ascending: false }).limit(50),
    admin
      .from("friskvard_orders")
      .select("*, bookings(status, guest_name, guest_email)")
      .eq("provider", provider)
      .eq("status", "issued")
      .order("updated_at", { ascending: false })
      .limit(15),
  ]);
  // Före migrationen finns inte tabellen. Resten av sidan ska fungera ändå.
  if (open.error || done.error) return null;

  const t = await getTranslations("friskvardOrders");
  const mode = friskvardMode();
  const orders = (open.data ?? []) as FriskvardOrderRow[];
  const issued = (done.data ?? []) as unknown as IssuedRow[];
  const said = OUTCOMES.find((o) => o === outcome);
  if (mode === "off" && orders.length === 0 && issued.length === 0 && !said) return null;

  const ownerId = friskvardOwnerId();
  const cards = orders.length ? await loadCards(admin, ownerId).catch(() => [] as FriskvardCard[]) : [];
  const pending: PendingRow[] =
    provider === "epassi" && orders.length
      ? (((
          await admin
            .from("bookings")
            .select("id, guest_name, guest_email, listings(title)")
            .eq("payment_method", "epassi")
            .eq("creator_id", ownerId)
            .eq("status", "pending")
            .limit(50)
        ).data ?? []) as unknown as PendingRow[])
      : [];

  return (
    <section className="mb-8">
      <h2 className="mb-1 text-sm font-semibold">{t("heading", { n: orders.length })}</h2>
      <p className="mb-3 text-xs leading-relaxed text-[var(--usha-muted)]">{t(`mode_${mode}`)}</p>
      {said && (
        <p className={`mb-3 rounded-xl border p-3 text-sm ${BAD.has(said) ? "border-red-400/40" : "border-[var(--usha-gold)]/40"}`}>
          {t(`outcome_${said}`)}
        </p>
      )}

      <ul className="space-y-3">
        {orders.map((o) => (
          <OpenOrder key={o.id} order={o} cards={cards} pending={pending} t={t} />
        ))}
      </ul>

      {issued.length > 0 && (
        <>
          <h3 className="mb-2 mt-5 text-sm font-semibold">{t("issuedHeading")}</h3>
          <ul className="space-y-2">
            {issued.map((o) => {
              const b = o.bookings;
              const byHand = o.warnings.includes("already_issued");
              const noMail = !o.mail_sent_at && !byHand;
              return (
                <li key={o.id} className="rounded-xl border border-[var(--usha-border)] p-3 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <a href={`/biljett/${o.booking_id}`} className="min-w-0 truncate hover:underline">
                      {b?.guest_name ?? "—"} · {o.order_ref}
                    </a>
                    <span className={`shrink-0 text-xs ${noMail ? "text-red-400" : "text-[var(--usha-muted)]"}`}>
                      {b?.status === "canceled" ? t("canceled") : byHand ? t("alreadyIssued") : noMail ? t("mailFailed") : t("mailSent")}
                    </span>
                  </div>
                  {o.warnings.includes("possible_double") && <p className="mt-1 text-xs text-red-400">{t("possibleDouble")}</p>}
                  {b?.status === "confirmed" && b.guest_email && !byHand && (
                    <details className="mt-1" open={noMail}>
                      <summary className="cursor-pointer text-xs text-[var(--usha-gold)]">{t("resend")}</summary>
                      <form action={resendFriskvardMailAction} className="mt-2 flex flex-wrap items-end gap-2">
                        <input type="hidden" name="id" value={o.id} />
                        <input type="hidden" name="page" value={orderPage(provider)} />
                        <label className={`${label} min-w-0 flex-1`}>
                          {t("email")}
                          <input name="email" type="email" required maxLength={254} defaultValue={b.guest_email} className={input} />
                        </label>
                        <button type="submit" className={ghost}>
                          {t("resendButton")}
                        </button>
                      </form>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

function OpenOrder({
  order: o,
  cards,
  pending,
  t,
}: {
  order: FriskvardOrderRow;
  cards: FriskvardCard[];
  pending: PendingRow[];
  t: Awaited<ReturnType<typeof getTranslations<"friskvardOrders">>>;
}) {
  const reason = REVIEW_REASONS.find((r) => r === o.reason);
  const match = cards.filter((c) => c.session_count === o.sessions && Math.round((c.price ?? 0) * 100) === o.amount_ore);
  const handled = o.warnings.includes("already_issued");
  const why =
    o.status === "processing"
      ? t("stuck")
      : reason
        ? t(`reason_${reason}`)
        : handled
          ? t("dryAlready")
          : t("dryWouldIssue");
  const page = orderPage(o.provider);

  return (
    <li className="rounded-2xl border border-[var(--usha-border)] bg-[var(--usha-card)] p-4">
      <p className="font-semibold">{o.buyer_name ?? o.order_ref ?? t("noOrderRef")}</p>
      {o.buyer_email && <p className="text-xs text-[var(--usha-muted)]">{o.buyer_email}</p>}
      <p className="mt-1 text-xs text-[var(--usha-muted)]">
        {[
          o.order_ref,
          o.sessions ? t("sessions", { n: o.sessions }) : null,
          o.amount_ore ? `${(o.amount_ore / 100).toLocaleString("sv-SE")} kr` : null,
          stockholmDay(new Date(o.purchased_at ?? o.created_at)),
          o.mail_subject,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <p className="mt-2 text-sm">{why}</p>
      {o.warnings.includes("possible_double") && <p className="mt-1 text-xs text-red-400">{t("possibleDouble")}</p>}

      <div className="mt-3 space-y-3">
        {!handled && (
          <details>
            <summary className="cursor-pointer text-sm text-[var(--usha-gold)]">{t("issueByHand")}</summary>
            <form action={issueFriskvardOrderAction} className="mt-3 space-y-3">
              <input type="hidden" name="id" value={o.id} />
              <input type="hidden" name="page" value={page} />
              {o.provider === "epassi" && pending.length > 0 && (
                <label className={label}>
                  {t("pending")}
                  <select name="pendingId" defaultValue="" className={input}>
                    <option value="">{t("pendingNone")}</option>
                    {pending.map((p) => (
                      <option key={p.id} value={p.id}>
                        {[p.guest_name, p.guest_email, p.listings?.title].filter(Boolean).join(" · ")}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className={label}>
                {t("card")}
                <select name="listingId" required defaultValue={match.length === 1 ? match[0].id : ""} className={input}>
                  <option value="" disabled>
                    {t("chooseCard")}
                  </option>
                  {cards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title} · {c.price} kr{c.is_active ? "" : ` · ${t("closed")}`}
                    </option>
                  ))}
                </select>
              </label>
              {!o.order_ref && (
                <label className={label}>
                  {t(o.provider === "benify" ? "orderNo" : "code")}
                  <input name="orderRef" required maxLength={64} autoComplete="off" className={input} />
                </label>
              )}
              <label className={label}>
                {t("name")}
                <input name="name" required maxLength={120} autoComplete="off" defaultValue={o.buyer_name ?? ""} className={input} />
              </label>
              <label className={label}>
                {t("email")}
                <input name="email" type="email" required maxLength={254} autoComplete="off" defaultValue={o.buyer_email ?? ""} className={input} />
              </label>
              {!o.amount_ore && (
                <label className={label}>
                  {t("amount")}
                  <input name="amount" required inputMode="decimal" className={input} />
                </label>
              )}
              {!o.purchased_at && (
                <label className={label}>
                  {t("purchaseDate")}
                  <input name="purchaseDay" type="date" required max={stockholmDay(new Date())} className={input} />
                </label>
              )}
              <button type="submit" className="rounded-lg bg-[var(--usha-gold)] px-4 py-2 text-sm font-semibold text-black">
                {t("issue")}
              </button>
            </form>
          </details>
        )}
        <form action={dismissFriskvardOrderAction}>
          <input type="hidden" name="id" value={o.id} />
          <input type="hidden" name="page" value={page} />
          <button type="submit" className={ghost}>
            {t("dismiss")}
          </button>
        </form>
      </div>
    </li>
  );
}
