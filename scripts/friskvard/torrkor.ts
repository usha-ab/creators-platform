/**
 * Provar ordermejl från Benifex och Epassi utan databas och utan att utfärda.
 *
 *   npx tsx scripts/friskvard/torrkor.ts mejl1.eml mejl2.eml
 *
 * Spara mejlet ur Gmail med "Ladda ned meddelande". Lägg aldrig riktiga mejl i
 * repot: det är publikt. Utskriften maskerar namn, adress och ordernummer.
 * Slår upp portalernas DKIM-nycklar i DNS, i övrigt lämnar inget datorn.
 */
import { readFileSync } from "node:fs";
import PostalMime from "postal-mime";
import { parseOrderMail } from "../../src/lib/friskvard/parse";
import { verifySender } from "../../src/lib/friskvard/verify-sender";

const mask = (s: string | null) => (s ? `${s.slice(0, 2)}… (${s.length} tecken)` : "saknas");

async function main() {
  for (const [i, file] of process.argv.slice(2).entries()) {
    const raw = readFileSync(file);
    const sender = await verifySender(raw);
    console.log(`\nMejl ${i + 1}: avsändare ${JSON.stringify(sender)}`);
    if (sender.result !== "verified") continue;
    const m = await PostalMime.parse(raw);
    const r = parseOrderMail(sender.provider, {
      subject: m.subject ?? "", text: m.text, html: m.html, date: new Date(m.date ?? NaN),
    });
    if (r.kind !== "order") {
      console.log(`  ${r.kind}${r.kind === "review" ? `: ${r.reason}` : ""}`);
      continue;
    }
    const o = r.order;
    console.log(`  order ${mask(o.orderRef)}, ${o.sessions} klipp, ${o.amountOre / 100} kr, köpt ${o.purchaseDay}`);
    console.log(`  namn ${mask(o.name)}, e-post ${mask(o.email)}`);
  }
}
main();
