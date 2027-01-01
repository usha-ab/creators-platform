import PostalMime from "postal-mime";

/**
 * usha-friskvard-mail: brevbäraren mellan Gmail och plattformen.
 *
 * Gmail vidarebefordrar ordermejlen från Benifex och Epassi hit, och workern
 * skickar dem oförändrade till /api/internal/friskvard-order. Den läser inte
 * ordern och avgör ingenting. Äktheten (DKIM) kontrolleras i plattformen.
 *
 * Svarar plattformen inte kastar vi felet. Cloudflare svarar då Gmail med ett
 * tillfälligt fel (4xx), och Gmail levererar mejlet igen senare. Därför behövs
 * ingen egen kö, och endpointen tål att få samma mejl flera gånger.
 */
export interface Env {
  APP_URL: string;
  /** Samma värde som i Vercel: wrangler secret put FRISKVARD_INBOUND_SECRET */
  FRISKVARD_INBOUND_SECRET: string;
}

const PORTALS = ["fps@benify.com", "noreply@epassi.se"];
/** Plattformens eget kontrollmejl (src/lib/friskvard/heartbeat.ts). Signaturen prövas där, inte här. */
const HEARTBEAT_SUBJECT = "Friskvardskontroll ";
const GMAIL_CONFIRMATION = "forwarding-noreply@google.com";
const MAX_BYTES = 2 * 1024 * 1024;

export default {
  async email(message: ForwardableEmailMessage, env: Env): Promise<void> {
    const from = (message.headers.get("from") ?? "").toLowerCase();

    // Gmail skickar en kod hit när vidarebefordran läggs upp. Den står i texten
    // och syns i workerns logg; utan den går adressen inte att godkänna.
    if (from.includes(GMAIL_CONFIRMATION)) {
      const mail = await PostalMime.parse(message.raw);
      console.log("Gmails bekräftelse:", (mail.text ?? mail.html ?? "").slice(0, 1500));
      return;
    }
    const heartbeat = (message.headers.get("subject") ?? "").startsWith(HEARTBEAT_SUBJECT);
    if (!heartbeat && !PORTALS.some((p) => from.includes(p))) {
      message.setReject("Not accepted here");
      return;
    }
    if (message.rawSize > MAX_BYTES) {
      message.setReject("Message too large");
      return;
    }

    const res = await fetch(`${env.APP_URL}/api/internal/friskvard-order`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.FRISKVARD_INBOUND_SECRET}`,
        "content-type": "message/rfc822",
        "user-agent": "usha-friskvard-mail",
      },
      body: await new Response(message.raw).arrayBuffer(),
      redirect: "error",
      signal: AbortSignal.timeout(55_000),
    });
    const answer = (await res.text()).slice(0, 300);
    if (!res.ok) throw new Error(`Plattformen svarade ${res.status}: ${answer}`);
    console.log(`Levererat: ${answer}`);
  },
} satisfies ExportedHandler<Env>;
