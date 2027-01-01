import { generateKeyPairSync } from "node:crypto";
import { dkimSign } from "mailauth/lib/dkim/sign";

/**
 * Påhittade ordermejl med samma uppbyggnad som portalernas riktiga, signerade
 * med en egen nyckel. Alla namn, adresser och ordernummer är fiktiva.
 */
const pair = () =>
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
export const portalKey = pair();
export const otherKey = pair();

/** DNS med portalernas publika nyckel. */
export const resolver = async (name: string, type: string): Promise<string[][]> => {
  if (type === "TXT" && /^test\._domainkey\.(benify\.com|epassi\.se|forfalskare\.example)$/.test(name)) {
    const key = name.endsWith("forfalskare.example") ? otherKey : portalKey;
    return [[`v=DKIM1; k=rsa; p=${(key.publicKey as unknown as Buffer).toString("base64")}`]];
  }
  throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
};
export const deadDns = async (): Promise<string[][]> => {
  throw Object.assign(new Error("ETIMEOUT"), { code: "ETIMEOUT" });
};

export const RECIPIENT = "ordrar@usha.example";

const word = (s: string) => `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`;
const b64 = (s: string) => Buffer.from(s).toString("base64").replace(/.{76}/g, "$&\r\n");

export interface Signing {
  domain?: string;
  key?: string;
  headerList?: string[];
  unsigned?: boolean;
}

async function build(
  h: { from: string; to?: string; subject: string; date: string },
  body: string,
  contentType: string,
  s: Signing = {}
): Promise<Buffer> {
  const msg = [
    `Message-ID: <${Math.abs(h.subject.length * 7919)}@portal.example>`,
    "MIME-Version: 1.0",
    `Content-Type: ${contentType}`,
    `Date: ${h.date}`,
    `From: ${h.from}`,
    `To: ${h.to ?? `Usha <${RECIPIENT}>`}`,
    `Subject: ${word(h.subject)}`,
    "",
    body,
  ].join("\r\n");
  if (s.unsigned) return Buffer.from(msg);
  const domain = s.domain ?? h.from.replace(/.*@([^>]+)>?$/, "$1");
  const { signatures, errors } = await dkimSign(msg, {
    canonicalization: "relaxed/simple",
    headerList: s.headerList ?? ["Date", "From", "To", "Subject"],
    signatureData: [{ signingDomain: domain, selector: "test", privateKey: s.key ?? (portalKey.privateKey as string) }],
  });
  if (errors?.length) throw errors[0];
  return Buffer.from(signatures + msg);
}

export interface BenifexOpts {
  ref?: string;
  first?: string;
  last?: string;
  day?: string;
  service?: string;
  price?: string;
  total?: string;
  privateEmail?: string | null;
  officeEmail?: string | null;
  split?: boolean;
  subject?: string;
  extra?: string;
  to?: string;
  from?: string;
  date?: string;
  signing?: Signing;
}

export function benifexText(o: BenifexOpts = {}): string {
  const name = `${o.first ?? "Anna"} ${o.last ?? "Exempel"}`;
  const price = o.price ?? "1\u00a0000\u00a0kr";
  const priv = o.privateEmail === undefined ? "anna@exempel.example" : o.privateEmail;
  const office = o.officeEmail === undefined ? "anna.exempel@jobbet.example" : o.officeEmail;
  const day = o.day ?? "2026-12-30";
  return [
    "", "Hello Usha", "",
    `${name} has ordered "Usha – The Lab".`, "",
    `Your order number: ${o.ref ?? "b:bfy1234-56789"}`, "",
    `Usha – The Lab has been ordered by ${name} for delivery on ${day}.`, "",
    `Usha – The Lab for ${name} is active until 2027-12-29.`, "",
    "Your selections", "",
    `Select service: ${o.service ?? "15-visit pass, Thursdays (practice 17–23)"}\t${price}\t`, "",
    "\u00a0\t", "Price and calculation", "",
    "Total (excluding VAT)\t943\u00a0kr\t", "VAT\t57\u00a0kr\t",
    `Total (including VAT)\t${o.total ?? price}\t`,
    ...(o.split ? ["Direct payment details", "", "Invoiced amount\t900\u00a0kr\t", "Directly paid amount\t100\u00a0kr\t"] : []),
    "", "You will get a self-invoice for this order.", "", "\t\t", "",
    "If you discover any errors within your order, please contact Benifex Sweden AB or via email support@portal.example.", "",
    "\t\t", "", `Contact information for ${o.first ?? "Anna"}`, "",
    `First name\t${o.first ?? "Anna"}\t`, `Surname\t${o.last ?? "Exempel"}\t`,
    "User Identifier\tbfy:u:10000001\t", "Mobile number (work)\t+46700000000\t",
    ...(office === null ? [] : [`Office email\t${office}\t`]),
    ...(priv === null ? [] : [`Private email\t${priv}\t`]),
    ...(o.extra ? [o.extra] : []),
    "", "You can view the order by clicking on Usha – The Lab.", "",
  ].join("\n");
}

export const benifexSubject = (o: BenifexOpts = {}) =>
  o.subject ??
  `Exempelbolaget AB, ${o.first ?? "Anna"} ${o.last ?? "Exempel"}, Portalen, confirmation Usha – The Lab, order ${o.ref ?? "b:bfy1234-56789"}`;

/** S/MIME-kuvert runt text, HTML och en logga, som det riktiga. */
export function benifexMail(o: BenifexOpts = {}): Promise<Buffer> {
  const text = benifexText(o);
  const body = [
    "--ytter", 'Content-Type: multipart/alternative; boundary="inner"', "",
    "--inner", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64(text),
    "--inner", "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64(`<p>${text.replace(/\n/g, "<br>")}</p>`),
    "--inner--", "",
    "--ytter", "Content-Type: application/pkcs7-signature; name=smime.p7s", "Content-Transfer-Encoding: base64",
    'Content-Disposition: attachment; filename="smime.p7s"', "", b64("inte en riktig signatur"),
    "--ytter--", "",
  ].join("\r\n");
  return build(
    { from: o.from ?? "Benifex <fps@benify.com>", to: o.to, subject: benifexSubject(o), date: o.date ?? "Wed, 30 Dec 2026 14:08:42 +0100" },
    body,
    'multipart/signed; protocol="application/pkcs7-signature"; micalg=sha-256; boundary="ytter"',
    o.signing
  );
}

export interface EpassiOpts {
  code?: string;
  name?: string;
  email?: string | null;
  service?: string;
  price?: string;
  subject?: string;
  heading?: string;
  extra?: [string, string];
  to?: string;
  date?: string;
  signing?: Signing;
}

export const EPASSI_SUBJECT = "Ett köp har gjorts via Epassi till The Lab – Tarraxo & Urban Kizomba";

export function epassiHtml(o: EpassiOpts = {}): string {
  const row = (k: string, v: string) => `<tr>\n  <td align="left" width="40%">\n  ${k}\n </td>\n <td align="left">\n   ${v}\n </td>\n</tr>`;
  return `<!DOCTYPE html><html lang="en"><head><title>${EPASSI_SUBJECT}</title><style>td { Pris: 0 }</style></head><body>
<!--[if gte mso 9]><td>Namn</td><![endif]-->
<table><tr><td>\n ${o.heading ?? "Nytt köp"}\n </td></tr>
<tr><td>\n Ett köp genomfördes genom Epassi.\n <a href="https://portal.example/">\n Visa köpet\n </a></td></tr></table>
<table><tr><td colspan="2">Kunduppgifter</td></tr>
${row("Namn", o.name ?? "BO-GÖRAN EXEMPEL")}
${o.email === null ? "" : row("E-post", o.email ?? "bo@exempel.example")}
</table><table><tr><td colspan="2">Betalningsinformation</td></tr>
${row("Namn på tjänsten", o.service ?? "The Lab – Klippkort 8 torsdagar")}
${row("Pris", o.price ?? "650,00\u00a0kr")}
${row("MOMS %", "6,00 %")}
${row("Momsbelopp", "36,79\u00a0kr")}
${row("Kategori", "Dans")}
${o.extra ? row(...o.extra) : ""}
</table><table><tr><td>Epassi verifieringskod</td></tr><tr><td><table><tr><td>\n ${o.code ?? "A1B2C3"}\n</td></tr></table></td></tr></table>
<table><tr><td>Behöver du hjälp? Need help?</td></tr><tr><td>Läs vår <a href="#">FAQ</a> eller kontakta kundsupporten.</td></tr></table>
</body></html>`;
}

export function epassiMail(o: EpassiOpts = {}): Promise<Buffer> {
  const body = ["--m", "Content-Type: text/html;charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64(epassiHtml(o)), "--m--", ""].join("\r\n");
  return build(
    { from: "Epassi <noreply@epassi.se>", to: o.to ?? RECIPIENT, subject: o.subject ?? EPASSI_SUBJECT, date: o.date ?? "Mon, 28 Dec 2026 15:17:26 +0200" },
    body,
    'multipart/mixed; boundary="m"',
    o.signing
  );
}

/** Det Gmail och Cloudflare gör på vägen: nya rader överst, resten orört. */
export const forwarded = (raw: Buffer) =>
  Buffer.concat([Buffer.from(`Received: from mail.example by mx.example; Wed, 30 Dec 2026 14:09:00 +0100\r\nX-Forwarded-To: in@ordrar.example\r\nX-Forwarded-For: ${RECIPIENT} in@ordrar.example\r\n`), raw]);
