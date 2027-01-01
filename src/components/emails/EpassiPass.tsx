import type { Translate } from "@/lib/i18n/server";
import type { Locale } from "@/i18n/config";
import { formatEmailDate, formatSek } from "@/lib/email/i18n";
import { withCompanyPhone } from "@/lib/company";
import { withdrawalLastDay } from "@/lib/bookings/withdrawal";
import { Shell } from "./Withdrawal";
import { dayDate, linkify } from "./BenifyPass";

/**
 * Besked till köparen när ett Epassi-köp hanterats, för hand eller automatiskt.
 *
 * Bekräftat: kortet och länken till det (/biljett/[id]), där QR-koden finns.
 * Mejlet ÄR bekräftelsen enligt 2 kap. 4 § distansavtalslagen och bär pris,
 * säljare, ångerrätt och reklamation. Texterna är juristens, ordagrant
 * (2027-01-01, B2).
 * Avvisat: ingen betalning hittades i Epassi. Gästköp har inget konto att
 * skicka en notis till, så mejlet är beskedet.
 */

export type EpassiOutcome = "confirmed" | "rejected";

export type EpassiPassDetails =
  | {
      outcome: "confirmed";
      sessions: number;
      priceOre: number;
      /** Epassis verifieringskod. null = bekräftat för hand, koden är inte känd. */
      orderRef: string | null;
      /** Bokningens created_at: dagen kortet utfärdades, som ångerfristen räknas från. */
      issuedAt: Date;
      expiresAt: Date | null;
    }
  | { outcome: "rejected" };

export type EpassiPassMailProps = EpassiPassDetails & {
  name: string;
  cardName: string;
  ticketUrl: string;
  /** Standardformuläret för ånger. */
  formUrl: string;
  t: Translate;
  locale: Locale;
};

const P = { fontSize: 14, color: "#a1a1a1", margin: "0 0 16px", lineHeight: 1.6 } as const;
const DAY_FORMAT: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" };

export function getEpassiPassSubject(p: { outcome: EpassiOutcome; t: Translate }): string {
  return p.t(p.outcome === "confirmed" ? "epassiConfirmedSubject" : "epassiRejectedSubject");
}

export function epassiPassTexts(p: EpassiPassMailProps): string[] {
  const { t } = p;
  const greeting = t("epassiGreeting", { name: p.name });
  if (p.outcome === "rejected") {
    return [greeting, t("epassiRejectedBody", { cardName: p.cardName })];
  }
  return [
    greeting,
    t("epassiConfirmedBody", { cardName: p.cardName }),
    ...(p.expiresAt ? [t("epassiConfirmedValid", { expiresAt: formatEmailDate(p.expiresAt, p.locale, DAY_FORMAT) })] : []),
    t("epassiConfirmedLink", { ticketUrl: p.ticketUrl }),
    t("epassiConfirmedDoor"),
    t("epassiConfirmedPrice", { cardName: p.cardName, sessions: p.sessions, price: formatSek(p.priceOre / 100) }),
    ...(p.orderRef ? [t("epassiConfirmedCode", { orderRef: p.orderRef })] : []),
    withCompanyPhone(t("benifyPassSeller")),
    t("epassiConfirmedWithdrawal", {
      withdrawalDeadline: formatEmailDate(dayDate(withdrawalLastDay(p.issuedAt)), p.locale, DAY_FORMAT),
      ticketUrl: p.ticketUrl,
    }),
    t("benifyPassEarlyStart"),
    t("epassiConfirmedComplaint"),
    t("benifyPassCancelled"),
    t("benifyPassTerms"),
  ];
}

/** Samma innehåll som ren text, för mejlklienter utan HTML. */
export function epassiPassText(p: EpassiPassMailProps): string {
  const form = p.t("benifyPassFormPhrase");
  return epassiPassTexts(p)
    .map((line) => (line.includes(form) ? `${line}\n(${p.formUrl})` : line))
    .join("\n\n");
}

export function EpassiPassEmail(p: EpassiPassMailProps) {
  const [greeting, ...rest] = epassiPassTexts(p);
  const links = [
    { phrase: p.ticketUrl, href: p.ticketUrl },
    { phrase: p.t("benifyPassFormPhrase"), href: p.formUrl },
  ];
  return (
    <Shell>
      <p style={{ fontSize: 18, fontWeight: 600, color: "#fafaf9", margin: "0 0 8px" }}>{greeting}</p>
      {rest.map((line, i) => (
        <p key={i} style={i === rest.length - 1 ? { ...P, margin: 0 } : P}>
          {linkify(line, links)}
        </p>
      ))}
    </Shell>
  );
}
