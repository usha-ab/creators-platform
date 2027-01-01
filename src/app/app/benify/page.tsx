import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { HeartPulse } from "lucide-react";
import { getCurrentUser } from "@/lib/supabase/current-user";
import { createAdminClient } from "@/lib/supabase/admin";
import { stockholmDay } from "@/lib/tickets/event-day";
import { FriskvardOrderInbox } from "@/components/friskvard/order-inbox";
import { issueBenifyPassAction } from "./actions";

export const dynamic = "force-dynamic";

/**
 * Benify-köp: utfärda klippkort från en Benify-order.
 *
 * Köpet görs i Benify-portalen (Benifex) och Usha får ordern per mejl. Här
 * fyller ägaren i ordern; kortet blir en gästbokning med payment_method
 * 'benify' och köparen får bekräftelsen med ångerinformation direkt.
 * Ångrade köp syns i listan och ska krediteras i Benify.
 *
 * Nås från Epassi-sidan och från notisen "Kreditera i Benify".
 */

type Row = {
  id: string;
  status: string;
  created_at: string;
  guest_name: string | null;
  external_order_ref: string | null;
  listings: { title: string } | { title: string }[] | null;
};

const ERRORS = ["invalid", "card", "forbidden", "duplicate", "failed"] as const;
const ERROR_KEY = {
  invalid: "errInvalid",
  card: "errCard",
  forbidden: "errForbidden",
  duplicate: "errDuplicate",
  failed: "errFailed",
} as const;

export default async function BenifyPage({
  searchParams,
}: {
  searchParams?: Promise<{ ok?: string; err?: string; email?: string; url?: string; order?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/app/benify");
  const t = await getTranslations("benifyAdmin");
  const sp = (await searchParams) ?? {};

  const admin = createAdminClient();
  const { data: prof } = await admin.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
  const isAdmin = !!prof?.is_admin;

  const cardsQ = admin
    .from("listings")
    .select("id, title, price, session_count")
    .eq("listing_type", "package")
    .eq("is_active", true)
    .eq("is_wellness_eligible", true)
    .gt("session_count", 0)
    .order("title");
  const recentQ = admin
    .from("bookings")
    .select("id, status, created_at, guest_name, external_order_ref, listings(title)")
    .eq("payment_method", "benify")
    .order("created_at", { ascending: false })
    .limit(20);
  const [{ data: cards }, { data: recent }] = await Promise.all([
    isAdmin ? cardsQ : cardsQ.eq("user_id", user.id),
    isAdmin ? recentQ : recentQ.eq("creator_id", user.id),
  ]);

  const today = stockholmDay(new Date());
  const err = ERRORS.find((e) => e === sp.err);
  const input =
    "mt-1 w-full rounded-lg border border-[var(--usha-border)] bg-[var(--usha-black)] px-3 py-2 text-sm text-[var(--usha-white)]";
  const label = "block text-xs text-[var(--usha-muted)]";
  const titleOf = (r: Row) => (Array.isArray(r.listings) ? r.listings[0]?.title : r.listings?.title) ?? "—";

  return (
    <div className="mx-auto max-w-2xl px-4 py-6">
      <div className="mb-2 flex items-center gap-2">
        <HeartPulse size={22} className="text-[var(--usha-gold)]" />
        <h1 className="text-xl font-bold">{t("title")}</h1>
      </div>
      <p className="mb-6 text-sm leading-relaxed text-[var(--usha-muted)]">{t("intro")}</p>

      {sp.ok === "1" && (
        <p className="mb-4 rounded-xl border border-[var(--usha-gold)]/40 p-3 text-sm">{t("issued", { email: sp.email ?? "" })}</p>
      )}
      {sp.ok === "nomail" && (
        <p className="mb-4 break-all rounded-xl border border-red-400/40 p-3 text-sm">{t("issuedNoMail", { url: sp.url ?? "" })}</p>
      )}
      {err && <p className="mb-4 rounded-xl border border-red-400/40 p-3 text-sm text-red-400">{t(ERROR_KEY[err])}</p>}

      {isAdmin && <FriskvardOrderInbox admin={admin} provider="benify" outcome={sp.order} />}

      <h2 className="mb-3 text-sm font-semibold">{t("formHeading")}</h2>
      {(cards ?? []).length === 0 ? (
        <p className="mb-8 rounded-2xl border border-[var(--usha-border)] bg-[var(--usha-card)] p-5 text-sm text-[var(--usha-muted)]">
          {t("noCards")}
        </p>
      ) : (
        <form action={issueBenifyPassAction} className="mb-8 space-y-3 rounded-2xl border border-[var(--usha-border)] bg-[var(--usha-card)] p-5">
          <label className={label}>
            {t("card")}
            <select name="listingId" required className={input}>
              {(cards ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                  {c.price ? ` · ${c.price} kr` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className={label}>
            {t("orderNo")}
            <input name="orderNo" required maxLength={64} className={input} />
          </label>
          <label className={label}>
            {t("name")}
            <input name="name" required maxLength={120} autoComplete="off" className={input} />
          </label>
          <label className={label}>
            {t("email")}
            <input name="email" type="email" required maxLength={254} autoComplete="off" className={input} />
          </label>
          <label className={label}>
            {t("amount")}
            <input name="amount" required inputMode="decimal" className={input} />
          </label>
          <label className={label}>
            {t("purchaseDate")}
            <input name="purchaseDay" type="date" required max={today} className={input} />
          </label>
          <label className={label}>
            {t("language")}
            <select name="locale" defaultValue="sv" className={input}>
              <option value="sv">Svenska</option>
              <option value="en">English</option>
              <option value="es">Español</option>
            </select>
          </label>
          <button
            type="submit"
            className="rounded-lg bg-[var(--usha-gold)] px-4 py-2 text-sm font-semibold text-black"
          >
            {t("issue")}
          </button>
        </form>
      )}

      {(recent ?? []).length > 0 && (
        <>
          <h2 className="mb-3 text-sm font-semibold">{t("recentHeading")}</h2>
          <ul className="space-y-2">
            {(recent as Row[]).map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 text-sm">
                <a href={`/biljett/${r.id}`} className="min-w-0 truncate hover:underline">
                  {r.guest_name ?? "—"} · {titleOf(r)}
                  {r.external_order_ref ? ` · ${t("orderLabel", { order: r.external_order_ref })}` : ""}
                </a>
                <span className={`shrink-0 text-xs ${r.status === "canceled" ? "text-red-400" : "text-[var(--usha-muted)]"}`}>
                  {r.status === "canceled" ? t("statusWithdrawn") : t("statusActive")}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
