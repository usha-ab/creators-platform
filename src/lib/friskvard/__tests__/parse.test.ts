import { describe, expect, it } from "vitest";
import { parseBenifex, parseEpassi, parseKr, readableName } from "../parse";
import { benifexSubject, benifexText, epassiHtml, EPASSI_SUBJECT, type BenifexOpts, type EpassiOpts } from "./mail-fixtures";

const benifex = (o: BenifexOpts = {}, date = "2026-12-30T13:08:42Z") =>
  parseBenifex({ subject: benifexSubject(o), text: benifexText(o), date: new Date(date) });
const epassi = (o: EpassiOpts = {}) =>
  parseEpassi({ subject: o.subject ?? EPASSI_SUBJECT, html: epassiHtml(o), date: new Date("2026-12-28T13:17:26Z") });

describe("parseKr", () => {
  it("läser portalernas format och inget annat", () => {
    expect(parseKr("1\u00a0000\u00a0kr")).toBe(100000);
    expect(parseKr("650,00\u00a0kr")).toBe(65000);
    expect(parseKr("1 040,00 kr")).toBe(104000);
    for (const bad of ["-650 kr", "650", "1.000 kr", "650,5 kr", "0 kr", "1 00 kr", "SEK 650", ""]) expect(parseKr(bad), bad).toBeNull();
  });
});

describe("Benifex", () => {
  it("läser en order", () => {
    expect(benifex()).toEqual({
      kind: "order",
      order: {
        provider: "benify",
        orderRef: "b:bfy1234-56789",
        sessions: 15,
        amountOre: 100000,
        name: "Anna Exempel",
        email: "anna@exempel.example",
        purchasedAt: new Date("2026-12-30T11:00:00Z"),
        purchaseDay: "2026-12-30",
      },
    });
  });
  it("delad betalning: totalen gäller", () => {
    expect(benifex({ split: true })).toMatchObject({ kind: "order", order: { amountOre: 100000 } });
  });
  it("arbetsadressen när den privata saknas, annars ingen adress", () => {
    expect(benifex({ privateEmail: null })).toMatchObject({ order: { email: "anna.exempel@jobbet.example" } });
    expect(benifex({ privateEmail: "inte en adress" })).toMatchObject({ order: { email: "anna.exempel@jobbet.example" } });
    expect(benifex({ privateEmail: null, officeEmail: null })).toMatchObject({ kind: "order", order: { email: null } });
  });
  it.each<[string, BenifexOpts, string]>([
    ["avbokning i ämnet", { subject: "Exempelbolaget AB, Anna Exempel, Portalen, cancellation Usha – The Lab, order b:bfy1234-56789" }, "cancellation"],
    ["kreditering i kvittot", { service: "15-visit pass (credited)" }, "cancellation"],
    ["något annat mejl", { subject: "Aktiverade Usha AB för direktbetalning" }, "unknown_mail"],
    ["annat erbjudande", { subject: "Bolaget, Anna, Portalen, confirmation Något annat, order b:bfy1234-56789" }, "unknown_mail"],
    ["okänt kort", { service: "Single visit" }, "unknown_card"],
    ["pris och total skiljer", { total: "500\u00a0kr" }, "price_mismatch"],
    ["negativt belopp", { price: "-1\u00a0000\u00a0kr" }, "price_mismatch"],
    ["två tjänster", { extra: "Select service: 8-visit pass\t650\u00a0kr\t" }, "unreadable"],
    ["en total till", { extra: "Total (including VAT)\t1\u00a0000\u00a0kr\t" }, "unreadable"],
    ["en adress till", { extra: "Private email\tannan@exempel.example\t" }, "unreadable"],
    ["leveransdag en annan dag", { day: "2027-03-01" }, "date"],
    ["ogiltig dag", { day: "2026-02-30" }, "date"],
  ])("stannar: %s", (_, o, reason) => {
    expect(benifex(o)).toMatchObject({ kind: "review", reason });
  });
  it("ordernumret i ämnet och brödtexten måste vara samma", () => {
    const r = parseBenifex({ subject: benifexSubject({ ref: "b:bfy9999-1" }), text: benifexText(), date: new Date("2026-12-30T13:00:00Z") });
    expect(r).toMatchObject({ kind: "review", reason: "unreadable" });
  });
  it("2027-korten", () => {
    expect(benifex({ service: "10-visit pass (practice 17–23)", price: "1\u00a0040\u00a0kr" })).toMatchObject({ order: { sessions: 10, amountOre: 104000 } });
    expect(benifex({ service: "5-visit pass", price: "585\u00a0kr" })).toMatchObject({ order: { sessions: 5, amountOre: 58500 } });
  });
  it("ett köp sent på kvällen behåller sin dag", () => {
    expect(benifex({}, "2026-12-30T22:58:00Z")).toMatchObject({ kind: "order", order: { purchaseDay: "2026-12-30" } });
  });
});

describe("Epassi", () => {
  it("läser en order", () => {
    expect(epassi()).toEqual({
      kind: "order",
      order: {
        provider: "epassi",
        orderRef: "A1B2C3",
        sessions: 8,
        amountOre: 65000,
        name: "Bo-Göran Exempel",
        email: "bo@exempel.example",
        purchasedAt: new Date("2026-12-28T13:17:26Z"),
        purchaseDay: "2026-12-28",
      },
    });
  });
  it("läser 2027-korten", () => {
    expect(epassi({ service: "The Lab – Klippkort 10 klipp", price: "1 040,00 kr" })).toMatchObject({ order: { sessions: 10, amountOre: 104000 } });
  });
  it("inloggningskoden från samma avsändare rörs aldrig", () => {
    expect(epassi({ subject: "Din verifikationskod till Epassi" })).toEqual({ kind: "ignore" });
  });
  it("saknad adress ger en order utan adress", () => {
    expect(epassi({ email: null })).toMatchObject({ kind: "order", order: { email: null } });
  });
  it.each<[string, EpassiOpts, string]>([
    ["återbetalning i ämnet", { subject: "Ett köp har återbetalats via Epassi till The Lab" }, "cancellation"],
    ["återköp i texten", { heading: "Återköp" }, "cancellation"],
    ["okänt ämne", { subject: "Nyheter från Epassi" }, "unknown_mail"],
    ["annan tjänst", { service: "Practica 17–23" }, "unknown_card"],
    ["konstigt pris", { price: "gratis" }, "price_mismatch"],
    ["trasig kod", { code: "A1B2" }, "unreadable"],
    ["rubrik två gånger", { extra: ["Pris", "1 000,00 kr"] }, "unreadable"],
    ["köparen heter som en rubrik", { name: "Pris" }, "unreadable"],
    ["annan rubrik i mejlet", { heading: "Något hände" }, "unreadable"],
  ])("stannar: %s", (_, o, reason) => {
    expect(epassi(o)).toMatchObject({ kind: "review", reason });
  });
  it("HTML i namnet blir text, inte fält", () => {
    const r = epassi({ name: "EVA &lt;/td&gt;&lt;td&gt;PRIS &amp; CO" });
    expect(r).toMatchObject({ kind: "order", order: { amountOre: 65000 } });
  });
});

describe("readableName", () => {
  it("skriver om versaler men rör inte andra namn", () => {
    expect(readableName("ÅSA VON EXEMPEL")).toBe("Åsa Von Exempel");
    expect(readableName("Åsa von Exempel")).toBe("Åsa von Exempel");
  });
});
