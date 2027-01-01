import { dkimVerify } from "mailauth/lib/dkim/verify";
import type { Provider } from "./types";

/**
 * Är ordermejlet på riktigt från Benifex eller Epassi?
 *
 * From-raden kan vem som helst skriva. Det som inte går att förfalska är
 * DKIM-signaturen: portalen signerar avsändare, mottagare, ämne, datum och
 * hela brödtexten med en nyckel vars publika del ligger i deras DNS. Den
 * överlever Gmails vidarebefordran, eftersom Gmail bara lägger till rader
 * överst. Kontrollen görs här och inte i Cloudflare-workern, så att en läckt
 * hemlighet till endpointen inte räcker för att få ett kort.
 *
 * Kraven är snävare än DMARC, med flit:
 *  - exakt en From, To, Subject och Date (annars kan en extra rad läggas
 *    ovanför den signerade och visas i stället)
 *  - signaturen täcker alla fyra, och hela brödtexten (ingen l=-tagg)
 *  - signerande domän är exakt avsändarens domän
 *  - mejlet är ställt till oss: ett äkta mejl till en annan leverantör duger inte
 */
const SENDERS: Record<string, { provider: Provider; domain: string }> = {
  "fps@benify.com": { provider: "benify", domain: "benify.com" },
  "noreply@epassi.se": { provider: "epassi", domain: "epassi.se" },
};

const SIGNED_HEADERS = ["from", "to", "subject", "date"] as const;

export type DnsResolver = (domain: string, type: string) => Promise<string[] | string[][]>;

export type SenderCheck =
  /** Äkta mejl från portalen, ställt till oss. */
  | { result: "verified"; provider: Provider }
  /** Säger sig vara från portalen, men det går inte att styrka. */
  | { result: "unverified"; provider: Provider; detail: string }
  /** DNS svarade inte. Försök igen, döm inte. */
  | { result: "temporary"; provider: Provider }
  /** Inte ens påstått från portalen. */
  | { result: "other" };

/** Adressen dit portalerna skickar ordrarna (den signerade To-raden). */
export function orderRecipient(): string {
  return (process.env.FRISKVARD_ORDER_TO || "pablo.acosta@usha.se").trim().toLowerCase();
}

/** "Namn <a@b.se>" eller "a@b.se" → a@b.se. Fler än en adress → null. */
function singleAddress(headerLine: string): string | null {
  const value = headerLine.slice(headerLine.indexOf(":") + 1).replace(/\r?\n[ \t]+/g, " ").trim();
  const m = /^(?:[^<>,]*<([^<>\s,]+@[^<>\s,]+)>|([^<>\s,]+@[^<>\s,]+))$/.exec(value);
  return (m?.[1] ?? m?.[2])?.toLowerCase() ?? null;
}

export async function verifySender(
  raw: Buffer,
  opts: { resolver?: DnsResolver; recipient?: string } = {}
): Promise<SenderCheck> {
  const check = await dkimVerify(raw, {
    minBitLength: 1024,
    rejectRsaSha1: true,
    ...(opts.resolver ? { resolver: opts.resolver as never } : {}),
  });

  const claimed = check.headerFrom.map((a) => SENDERS[a.toLowerCase()]).find(Boolean);
  if (!claimed) return { result: "other" };
  const { provider, domain } = claimed;
  const no = (detail: string): SenderCheck => ({ result: "unverified", provider, detail });

  const headers = check.headers?.parsed ?? [];
  const lines = (key: string) => headers.filter((h) => h.key === key).map((h) => h.line.toString("utf8"));
  if (check.headerFrom.length !== 1 || check.fromSyntax !== "valid") return no("from");
  for (const key of SIGNED_HEADERS) if (lines(key).length !== 1) return no(`header:${key}`);
  for (const key of ["content-type", "content-transfer-encoding"]) if (lines(key).length > 1) return no(`header:${key}`);

  const ours = check.results.filter((r) => r.signingDomain?.toLowerCase() === domain);
  const good = ours.find((r) => {
    const signed = (r.signingHeaders?.keys ?? "").toLowerCase().split(":").map((k) => k.trim());
    return (
      r.status.result === "pass" &&
      (r.algo === "rsa-sha256" || r.algo === "ed25519-sha256") &&
      !r.canonBodyLengthLimited &&
      !r.status.underSized &&
      !r.status.testing &&
      r.signatureTimeValid !== false &&
      SIGNED_HEADERS.every((k) => signed.includes(k))
    );
  });
  if (!good) {
    if (ours.some((r) => r.status.result === "temperror")) return { result: "temporary", provider };
    return no(`dkim:${ours.map((r) => r.status.result).join(",") || "none"}`);
  }

  if (singleAddress(lines("to")[0]) !== (opts.recipient ?? orderRecipient()).toLowerCase()) return no("recipient");
  return { result: "verified", provider };
}
