import { stockholmDay } from "@/lib/tickets/event-day";
import { benifyPurchaseInstant } from "@/lib/benify/issue";
import type { FriskvardOrder, Provider, ReviewReason } from "./types";

/**
 * Läser ordermejlen från Benifex och Epassi. Ren textmatchning, ingen
 * tolkning: varje rad ska finnas exakt en gång och se ut som väntat, annars
 * läses ordern inte alls. Köparen styr sitt eget namn i mejlet, så en rubrik
 * som dyker upp två gånger gör också mejlet oläsligt.
 */
export interface OrderMail {
  subject: string;
  text?: string | null;
  html?: string | null;
  /** Date-raden, som portalen signerat. */
  date: Date;
}

export type ParseResult =
  | { kind: "order"; order: FriskvardOrder }
  /** Från portalen, men inte en order vi kan utfärda på. */
  | { kind: "review"; reason: ReviewReason; orderRef: string | null }
  /** Från portalen, men angår inte ordrarna (inloggningskoder). */
  | { kind: "ignore" };

const EMAIL = /^[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i;
const CANCEL = /cancel|credit|refund|withdraw|avbest|avbok|annuller|makuler|kredit|återbet|återköp|ångra/i;
const DASH = "[–-]";

const clean = (s: string) => s.replace(/[\u00a0\u202f\u2007]/g, " ").replace(/[\u200b\u200c\u200d\ufeff]/g, "").replace(/ +/g, " ").trim();

/** "1 000 kr" och "650,00 kr" → öre. Allt annat → null. */
export function parseKr(value: string): number | null {
  const m = /^(\d{1,3}(?: \d{3})+|\d+)(?:,(\d{2}))? kr$/.exec(clean(value));
  if (!m) return null;
  const ore = Number(m[1].replace(/ /g, "")) * 100 + Number(m[2] ?? 0);
  return ore > 0 ? ore : null;
}

function validEmail(value: string | null): string | null {
  const v = value?.trim().toLowerCase() ?? "";
  return v.length <= 254 && EMAIL.test(v) ? v : null;
}

/** Epassi skriver namn i versaler. "ANNA-LISA EXEMPEL" → "Anna-Lisa Exempel". */
export function readableName(name: string): string {
  const n = clean(name).slice(0, 120);
  if (n !== n.toLocaleUpperCase("sv") || n === n.toLocaleLowerCase("sv")) return n;
  return n.toLocaleLowerCase("sv").replace(/(^|[\s'’-])(\p{L})/gu, (_, before, c) => before + c.toLocaleUpperCase("sv"));
}

// ---------------------------------------------------------------- Benifex

const BENIFEX_SUBJECT = new RegExp(`, confirmation Usha ${DASH} The Lab, order (b:bfy\\d+-\\d+)$`);
const BENIFEX_REF = /\bb:[a-z]+\d+-\d+\b/i;

export function parseBenifex(mail: OrderMail): ParseResult {
  const subject = clean(mail.subject);
  const anyRef = BENIFEX_REF.exec(subject)?.[0] ?? null;
  const ref = BENIFEX_SUBJECT.exec(subject)?.[1];
  if (!ref) {
    return { kind: "review", reason: CANCEL.test(subject) ? "cancellation" : "unknown_mail", orderRef: null };
  }
  const review = (reason: ReviewReason): ParseResult => ({ kind: "review", reason, orderRef: anyRef });

  const lines = (mail.text ?? "").split(/\r?\n/).map((l) => l.split("\t").map(clean));
  const sentences = lines.filter((l) => l.slice(1).every((c) => !c)).map((l) => l[0]);
  /** undefined = raden saknas, null = raden finns flera gånger. */
  const field = (label: string): string | undefined | null => {
    const hits = lines.filter((l) => l.length > 1 && l[0] === label);
    return hits.length === 0 ? undefined : hits.length === 1 ? hits[0][1] : null;
  };
  const one = (re: RegExp, from: string[]) => {
    const hits = from.map((l) => re.exec(l)).filter((m): m is RegExpExecArray => !!m);
    return hits.length === 1 ? hits[0] : null;
  };

  // Kvittotexten fram till kontaktuppgifterna. Där ska inget stå om avbokning.
  const body = clean((mail.text ?? "").split("Your selections")[1]?.split("If you discover any errors")[0] ?? "");
  if (CANCEL.test(body)) return review("cancellation");

  const orderLine = one(/^Your order number: (\S+)$/, sentences);
  const delivery = one(
    new RegExp(`^Usha ${DASH} The Lab has been ordered by (.+) for delivery on (\\d{4}-\\d{2}-\\d{2})\\.$`),
    sentences
  );
  const services = lines.filter((l) => l[0].startsWith("Select service:"));
  const total = field("Total (including VAT)");
  if (orderLine?.[1] !== ref || !delivery || services.length !== 1 || !total) return review("unreadable");

  const sessions = /^Select service: (\d{1,2})-visit pass\b/.exec(services[0][0])?.[1];
  const servicePrice = parseKr(services[0][1] ?? "");
  const amountOre = parseKr(total);
  if (!sessions) return review("unknown_card");
  // Vid delad betalning (friskvårdssaldo + kort) är det fortfarande totalen som gäller.
  if (!amountOre || servicePrice !== amountOre) return review("price_mismatch");

  const first = field("First name");
  const last = field("Surname");
  const office = field("Office email");
  const priv = field("Private email");
  if (first === null || last === null || office === null || priv === null) return review("unreadable");

  const purchaseDay = delivery[2];
  const purchasedAt = benifyPurchaseInstant(purchaseDay);
  // Leveransdagen är köpdagen. Skiljer den sig från dagen mejlet skickades är något annorlunda.
  const gap = purchasedAt ? mail.date.getTime() - purchasedAt.getTime() : NaN;
  if (!purchasedAt || !(gap > -13 * 3600_000 && gap < 48 * 3600_000)) return review("date");

  return {
    kind: "order",
    order: {
      provider: "benify",
      orderRef: ref,
      sessions: Number(sessions),
      amountOre,
      name: (first && last ? `${first} ${last}` : delivery[1]).slice(0, 120),
      email: validEmail(priv ?? null) ?? validEmail(office ?? null),
      purchasedAt,
      purchaseDay,
    },
  };
}

// ---------------------------------------------------------------- Epassi

const EPASSI_SUBJECT = new RegExp(`^Ett köp har gjorts via Epassi till The Lab(?: ${DASH} .+)?$`);
const EPASSI_LABELS = {
  name: "Namn",
  email: "E-post",
  service: "Namn på tjänsten",
  price: "Pris",
  code: "Epassi verifieringskod",
} as const;
const EPASSI_OTHER_LABELS = ["Kunduppgifter", "Betalningsinformation", "MOMS %", "Momsbelopp", "Kategori"];

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Textbitarna i mejlets HTML, i ordning, utan stilmallar och kommentarer. */
export function htmlTexts(html: string): string[] {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, "")
    .split(/<[^>]*>/)
    .map((s) =>
      clean(
        s
          .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (whole, dec, hex, name) => {
            if (name) return ENTITIES[name.toLowerCase()] ?? whole;
            const code = dec ? Number(dec) : parseInt(hex, 16);
            return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
          })
          .replace(/\s+/g, " ")
      )
    )
    .filter(Boolean);
}

export function parseEpassi(mail: OrderMail): ParseResult {
  const subject = clean(mail.subject);
  // Inloggningskoden till leverantörsportalen kommer från samma adress. Rör den aldrig.
  if (/verifikationskod/i.test(subject)) return { kind: "ignore" };
  if (!EPASSI_SUBJECT.test(subject)) {
    return { kind: "review", reason: CANCEL.test(subject) ? "cancellation" : "unknown_mail", orderRef: null };
  }

  const texts = htmlTexts(mail.html ?? "");
  const labels = new Set<string>([...Object.values(EPASSI_LABELS), ...EPASSI_OTHER_LABELS]);
  /** Cellen efter rubriken. undefined = saknas eller tom, null = rubriken finns flera gånger. */
  const after = (label: string): string | undefined | null => {
    const at = texts.flatMap((x, i) => (x === label ? [i] : []));
    if (at.length > 1) return null;
    const value = at.length ? texts[at[0] + 1] : undefined;
    return value && !labels.has(value) ? value : undefined;
  };

  const code = after(EPASSI_LABELS.code);
  const orderRef = code && /^[A-Z0-9]{6}$/.test(code) ? code : null;
  const review = (reason: ReviewReason): ParseResult => ({ kind: "review", reason, orderRef });
  if (texts.some((x) => CANCEL.test(x) && !x.includes("@"))) return review("cancellation");
  const name = after(EPASSI_LABELS.name);
  const email = after(EPASSI_LABELS.email);
  const service = after(EPASSI_LABELS.service);
  const price = after(EPASSI_LABELS.price);
  if (
    !orderRef || !name || email === null || !service || !price ||
    texts.filter((x) => x === "Nytt köp").length !== 1 ||
    texts.filter((x) => x.startsWith("Ett köp genomfördes genom Epassi")).length !== 1
  ) {
    return review("unreadable");
  }

  const sessions = new RegExp(`^The Lab ${DASH} Klippkort (\\d{1,2}) (?:torsdagar|klipp|kvällar)$`).exec(service)?.[1];
  if (!sessions) return review("unknown_card");
  const amountOre = parseKr(price);
  if (!amountOre) return review("price_mismatch");

  return {
    kind: "order",
    order: {
      provider: "epassi",
      orderRef,
      sessions: Number(sessions),
      amountOre,
      name: readableName(name),
      email: validEmail(email ?? null),
      purchasedAt: mail.date,
      purchaseDay: stockholmDay(mail.date),
    },
  };
}

export function parseOrderMail(provider: Provider, mail: OrderMail): ParseResult {
  if (Number.isNaN(mail.date.getTime())) return { kind: "review", reason: "unreadable", orderRef: null };
  return provider === "benify" ? parseBenifex(mail) : parseEpassi(mail);
}
