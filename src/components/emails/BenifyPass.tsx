import type { ReactNode } from "react";
import type { Locale } from "@/i18n/config";
import type { Translate } from "@/lib/i18n/server";
import { formatEmailDate, formatSek } from "@/lib/email/i18n";
import { withCompanyPhone } from "@/lib/company";
import { Shell } from "./Withdrawal";

/**
 * Bekräftelsen när ett klippkort köpt i Benify utfärdas.
 *
 * Mejlet ÄR bekräftelsen enligt 2 kap. 4 § distansavtalslagen och bär
 * ångerinformationen. Länken till kortet (/biljett/[id]) är ångerfunktionen
 * (2 kap. 10 a §). Texterna är juristens, ordagrant (2026-12-07, del D4).
 */

export interface BenifyPassMailProps {
  name: string;
  cardName: string;
  sessions: number;
  priceOre: number;
  purchasedAt: Date;
  orderNo: string;
  expiresAt: Date;
  ticketUrl: string;
  /** YYYY-MM-DD */
  withdrawalLastDay: string;
  formUrl: string;
  t: Translate;
  locale: Locale;
}

const DAY_FORMAT: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" };
const P = { fontSize: 14, color: "#a1a1a1", margin: "0 0 16px", lineHeight: 1.6 } as const;
const LINE = { fontSize: 13, color: "#fafaf9", margin: "0 0 6px" } as const;
const A = { color: "#c8a445" } as const;

/** Ett ögonblick mitt på dagen, så att datumet blir rätt i svensk tid. */
export function dayDate(day: string): Date {
  return new Date(`${day}T12:00:00Z`);
}

export function getBenifyPassSubject(t: Translate): string {
  return t("benifyPassSubject");
}

/** Gör de angivna fraserna i texten till länkar. Fraser som inte finns lämnas. */
export function linkify(text: string, links: { phrase: string; href: string }[]): ReactNode[] {
  let parts: ReactNode[] = [text];
  links.forEach(({ phrase, href }, li) => {
    parts = parts.flatMap((part, pi) => {
      if (typeof part !== "string" || !phrase) return [part];
      const i = part.indexOf(phrase);
      if (i < 0) return [part];
      return [
        part.slice(0, i),
        <a key={`${li}-${pi}`} href={href} style={A}>
          {phrase}
        </a>,
        part.slice(i + phrase.length),
      ];
    });
  });
  return parts;
}

export function benifyPassTexts(p: BenifyPassMailProps) {
  const { t, locale } = p;
  const day = (d: Date) => formatEmailDate(d, locale, DAY_FORMAT);
  return {
    greeting: t("benifyPassGreeting", { name: p.name }),
    intro: t("benifyPassIntro"),
    card: t("benifyPassCard", { cardName: p.cardName, sessions: p.sessions }),
    price: t("benifyPassPrice", {
      price: formatSek(p.priceOre / 100),
      purchaseDate: day(p.purchasedAt),
      orderNo: p.orderNo,
    }),
    valid: t("benifyPassValid", { expiresAt: day(p.expiresAt) }),
    link: t("benifyPassLink", { ticketUrl: p.ticketUrl }),
    door: t("benifyPassDoor"),
    seller: withCompanyPhone(t("benifyPassSeller")),
    withdrawal: t("benifyPassWithdrawal", {
      withdrawalDeadline: day(dayDate(p.withdrawalLastDay)),
      ticketUrl: p.ticketUrl,
    }),
    formPhrase: t("benifyPassFormPhrase"),
    earlyStart: t("benifyPassEarlyStart"),
    cancelled: t("benifyPassCancelled"),
    terms: t("benifyPassTerms"),
  };
}

/** Samma innehåll som ren text, för mejlklienter utan HTML. */
export function benifyPassText(p: BenifyPassMailProps): string {
  const x = benifyPassTexts(p);
  return [
    x.greeting,
    x.intro,
    "",
    x.card,
    x.price,
    x.valid,
    x.link,
    x.door,
    "",
    x.seller,
    "",
    x.withdrawal,
    `(${p.formUrl})`,
    x.earlyStart,
    x.cancelled,
    "",
    x.terms,
  ].join("\n");
}

export function BenifyPassEmail(p: BenifyPassMailProps) {
  const x = benifyPassTexts(p);
  const ticket = { phrase: p.ticketUrl, href: p.ticketUrl };
  return (
    <Shell>
      <p style={{ fontSize: 18, fontWeight: 600, color: "#fafaf9", margin: "0 0 8px" }}>{x.greeting}</p>
      <p style={P}>{x.intro}</p>
      <table width="100%" cellPadding={0} cellSpacing={0} style={{ marginBottom: 20 }}>
        <tbody>
          <tr>
            <td style={{ padding: "12px 16px", borderRadius: 12, backgroundColor: "#0a0a0b" }}>
              <p style={LINE}>{x.card}</p>
              <p style={LINE}>{x.price}</p>
              <p style={LINE}>{x.valid}</p>
              <p style={LINE}>{linkify(x.link, [ticket])}</p>
              <p style={{ ...LINE, margin: 0 }}>{x.door}</p>
            </td>
          </tr>
        </tbody>
      </table>
      <p style={P}>{x.seller}</p>
      <p style={P}>{linkify(x.withdrawal, [ticket, { phrase: x.formPhrase, href: p.formUrl }])}</p>
      <p style={P}>{x.earlyStart}</p>
      <p style={P}>{x.cancelled}</p>
      <p style={{ ...P, margin: 0 }}>{x.terms}</p>
    </Shell>
  );
}
