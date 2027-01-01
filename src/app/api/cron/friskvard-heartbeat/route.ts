import { NextResponse, type NextRequest } from "next/server";
import { verifyCronAuth } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { getFromEmail, getResend } from "@/lib/email/resend";
import { heartbeatState, heartbeatSubject } from "@/lib/friskvard/heartbeat";
import { friskvardMode } from "@/lib/friskvard/types";
import { orderRecipient } from "@/lib/friskvard/verify-sender";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Kontrollmejlet för friskvårdsordrarna (lib/friskvard/heartbeat.ts).
 *
 *   ?task=send   skickar det till samma inkorg som portalernas ordrar
 *   ?task=check  svarar 503 om det inte kommit fram till plattformen
 *
 * Körs av workers/cron, som mejlar ett larm när svaret inte är 200.
 */
export async function GET(req: NextRequest) {
  if (!verifyCronAuth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const task = req.nextUrl.searchParams.get("task");
  if (task !== "send" && task !== "check") return NextResponse.json({ error: "task=send|check" }, { status: 400 });

  const mode = friskvardMode();
  if (mode === "off") return NextResponse.json({ skipped: "off" });

  try {
    if (task === "check") {
      const state = await heartbeatState(createAdminClient(), mode);
      if (state.state !== "missing") return NextResponse.json(state);
      return NextResponse.json(
        {
          fel: "Ordermejlen från Benifex och Epassi når inte plattformen. Mejlen ligger kvar i inkorgen: utfärda korten för hand tills det är lagat. Felsökning: docs/friskvard-automatik.md.",
          senast: state.last ?? "aldrig",
        },
        { status: 503 }
      );
    }

    const secret = process.env.FRISKVARD_INBOUND_SECRET;
    if (!secret) return NextResponse.json({ error: "FRISKVARD_INBOUND_SECRET saknas" }, { status: 500 });
    const { error } = await getResend().emails.send({
      from: getFromEmail(),
      to: orderRecipient(),
      subject: heartbeatSubject(new Date(), secret),
      text: "Automatisk kontroll av att friskvårdsordrarna når plattformen. Du behöver inte göra något.",
    });
    if (error) throw new Error(error.message);
    return NextResponse.json({ sent: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : (e as { message?: string })?.message ?? "okänt fel";
    console.error(`friskvard-heartbeat (${task}):`, message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
