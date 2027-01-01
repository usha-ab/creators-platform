import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator } from "next-intl";
import type { Translate } from "@/lib/i18n/server";
import { locales, type Locale } from "@/i18n/config";
import { withCompanyPhone } from "@/lib/company";
import {
  EpassiPassEmail,
  epassiPassText,
  epassiPassTexts,
  getEpassiPassSubject,
  type EpassiOutcome,
  type EpassiPassDetails,
  type EpassiPassMailProps,
} from "@/components/emails/EpassiPass";

function translatorFor(locale: Locale): Translate {
  const messages = JSON.parse(readFileSync(join(process.cwd(), "src/i18n/messages", `${locale}.json`), "utf8"));
  const t = createTranslator({ locale, messages, namespace: "emails", onError: (e) => { throw e; } });
  const fn = ((key: string, params?: Record<string, string | number>) =>
    t(key as never, params as never) as unknown as string) as Translate;
  fn.has = (key: string) => messages.emails?.[key] != null;
  return fn;
}

const details = (outcome: EpassiOutcome, orderRef: string | null): EpassiPassDetails =>
  outcome === "rejected"
    ? { outcome }
    : {
        outcome,
        sessions: 10,
        priceOre: 104000,
        orderRef,
        issuedAt: new Date("2027-01-14T23:30:00Z"), // 15 januari i svensk tid
        expiresAt: new Date("2027-10-14T11:00:00Z"),
      };

const props = (locale: Locale, outcome: EpassiOutcome, orderRef: string | null = "AB12CD"): EpassiPassMailProps => ({
  ...details(outcome, orderRef),
  name: "Ana",
  cardName: "The Lab 10-kort",
  ticketUrl: "https://usha.se/biljett/abc",
  formUrl: "https://usha.se/angerblankett",
  t: translatorFor(locale),
  locale,
});

describe("Epassi-beskedet till köparen", () => {
  it("bekräftat: kort, giltighet och länk till biljetten", () => {
    const p = props("sv", "confirmed");
    expect(getEpassiPassSubject(p)).toBe("Ditt klippkort till The Lab är aktiverat");
    const text = epassiPassText(p);
    expect(text).toContain("Hej Ana!");
    expect(text).toContain("The Lab 10-kort");
    expect(text).toContain("14 oktober 2027");
    expect(text).toContain("https://usha.se/biljett/abc");
    expect(renderToStaticMarkup(createElement(EpassiPassEmail, p))).toContain('href="https://usha.se/biljett/abc"');
  });

  it("bekräftat: pris, kod, säljare, ångerrätt och reklamation i juristens ordning", () => {
    const lines = epassiPassTexts(props("sv", "confirmed")).map((l) => l.replace(/\s/g, " "));
    const starts = [
      "Hej Ana!",
      "Vi har sett din Epassi-betalning.",
      "Gäller till och med:",
      "Ditt kort och din QR-kod:",
      "Visa QR-koden i dörren",
      "Kort: The Lab 10-kort, 10 kvällar. Pris: 1 040 kr inkl. moms, betalt via Epassi",
      "Epassis verifieringskod: AB12CD",
      "Säljare: Usha AB",
      "Ångerrätt: Du har 14 dagars ångerrätt, räknat från den dag kortet utfärdades. Sista dag att ångra köpet är 29 januari 2027.",
      "Vill du börja använda kortet innan",
      "Reklamation: Blev något fel med köpet",
      "Ställer vi in en torsdag",
      "Villkor: usha.se/terms",
    ];
    expect(lines).toHaveLength(starts.length);
    starts.forEach((s, i) => expect(lines[i].startsWith(s), `${i}: ${lines[i]}`).toBe(true));
  });

  it("länkar till ångerblanketten, i HTML och ren text", () => {
    const p = props("sv", "confirmed");
    expect(renderToStaticMarkup(createElement(EpassiPassEmail, p))).toMatch(
      /href="https:\/\/usha\.se\/angerblankett"[^>]*>standardformuläret för ånger</
    );
    expect(epassiPassText(p)).toContain("(https://usha.se/angerblankett)");
  });

  it("utelämnar kodraden när koden inte är känd", () => {
    expect(epassiPassText(props("sv", "confirmed", null))).not.toContain("verifieringskod");
  });

  it("telefonnumret läggs sist i säljarraden, och ett tomt nummer lämnar inga spår", () => {
    expect(withCompanyPhone("Säljare: X", "+46 8 000 00")).toBe("Säljare: X, +46 8 000 00");
    for (const empty of [null, "", "  "]) expect(withCompanyPhone("Säljare: X", empty)).toBe("Säljare: X");
  });

  it("avvisat: ingen biljettlänk, ber köparen höra av sig", () => {
    const p = props("sv", "rejected");
    expect(getEpassiPassSubject(p)).toBe("Vi hittade ingen Epassi-betalning");
    const text = epassiPassText(p);
    expect(text).toContain("The Lab 10-kort");
    expect(text).not.toContain("/biljett/");
    expect(text).not.toContain("Ångerrätt");
  });

  it.each(locales)("%s: alla nycklar finns", (locale) => {
    for (const outcome of ["confirmed", "rejected"] as const) {
      const p = props(locale, outcome);
      expect(getEpassiPassSubject(p)).toBeTruthy();
      expect(epassiPassText(p)).toContain("Ana");
    }
  });
});
