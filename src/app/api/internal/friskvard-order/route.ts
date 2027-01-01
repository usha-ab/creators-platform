import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { friskvardDeps } from "@/lib/friskvard/deps";
import { readHeartbeat, recordHeartbeat } from "@/lib/friskvard/heartbeat";
import { processOrderMail } from "@/lib/friskvard/process";
import { friskvardMode } from "@/lib/friskvard/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Ordermejlen är 20–70 kB. */
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * Tar emot ett ordermejl från Benifex eller Epassi, oförändrat (message/rfc822),
 * från Cloudflare-workern usha-friskvard-mail. Se docs/friskvard-automatik.md.
 *
 * Hemligheten håller bruset ute. Den räcker inte för att få ett kort: mejlet
 * måste dessutom bära portalens DKIM-signatur (lib/friskvard/verify-sender.ts).
 *
 * 200 = mottaget och klart. 5xx = leverera igen senare; workern låter då
 * Gmail försöka på nytt. Svaret innehåller aldrig köparens uppgifter.
 */
function authorized(req: NextRequest): boolean {
  const secret = process.env.FRISKVARD_INBOUND_SECRET;
  if (!secret) return false;
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(req.headers.get("authorization") ?? ""), hash(`Bearer ${secret}`));
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const mode = friskvardMode();
  if (mode === "off") return NextResponse.json({ result: "off" });

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES) {
    return NextResponse.json({ error: "too_large" }, { status: 413 });
  }
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.length === 0) return NextResponse.json({ error: "empty" }, { status: 400 });
  if (raw.length > MAX_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413 });

  try {
    const deps = friskvardDeps();
    // Vårt eget kontrollmejl (cron/friskvard-heartbeat), ingen order.
    const heartbeat = readHeartbeat(raw, process.env.FRISKVARD_INBOUND_SECRET ?? "");
    if (heartbeat) {
      await recordHeartbeat(deps.admin, heartbeat);
      return NextResponse.json({ result: "heartbeat" });
    }
    const outcome = await processOrderMail(raw, { ...deps, mode });
    console.log("friskvard-order:", JSON.stringify(outcome));
    return NextResponse.json(outcome, { status: outcome.result === "retry" ? 503 : 200 });
  } catch (e) {
    console.error("friskvard-order: avbrutet, mejlet levereras igen", e instanceof Error ? e.message : (e as { message?: string })?.message);
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}
