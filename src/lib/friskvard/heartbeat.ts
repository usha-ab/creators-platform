import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Larm när ordermejlen slutar komma fram.
 *
 * Det kan gå veckor mellan köpen, så tystnad säger ingenting. I stället går ett
 * eget kontrollmejl samma väg som ordrarna varje morgon: till inkorgen, genom
 * Gmails filter, Cloudflare och workern, in till plattformen. Kommer det inte
 * fram svarar cronjobbet med fel, och usha-cron mejlar sitt vanliga larm.
 *
 * Vad det inte ser står i docs/friskvard-automatik.md.
 */

/** Ren ASCII utan radbrytning, så att workern kan läsa ämnet rakt av. Står också i workern och Gmail-filtret. */
export const HEARTBEAT_SUBJECT = "Friskvardskontroll";

/**
 * Skickas kl. 7 och kontrolleras kl. 9. Är det senaste äldre än ett dygn (med
 * marginal för klockan) har dagens mejl inte kommit fram.
 */
export const HEARTBEAT_MAX_AGE_MS = 25 * 3600_000;

const KEY = "friskvard_heartbeat";

function sign(ms: string, secret: string): string {
  return createHmac("sha256", secret).update(`friskvard-heartbeat:${ms}`).digest("hex").slice(0, 32);
}

/** Ämnesraden bär tidpunkten, signerad: bara vårt eget mejl räknas. */
export function heartbeatSubject(sentAt: Date, secret: string): string {
  const ms = String(sentAt.getTime());
  return `${HEARTBEAT_SUBJECT} ${ms}.${sign(ms, secret)}`;
}

/** När kontrollmejlet skickades. null = det är inte ett äkta kontrollmejl. */
export function readHeartbeat(raw: Buffer, secret: string): Date | null {
  const text = raw.toString("latin1");
  const end = text.search(/\r?\n\r?\n/);
  const headers = (end < 0 ? text : text.slice(0, end)).replace(/\r?\n[ \t]+/g, " ");
  const m = new RegExp(`^subject:\\s*${HEARTBEAT_SUBJECT} (\\d{13})\\.([0-9a-f]{32})\\s*$`, "im").exec(headers);
  if (!m || !secret) return null;
  return timingSafeEqual(Buffer.from(m[2].toLowerCase()), Buffer.from(sign(m[1], secret))) ? new Date(Number(m[1])) : null;
}

async function lastHeartbeat(admin: SupabaseClient): Promise<Date | null> {
  const { data, error } = await admin.from("app_config").select("value").eq("key", KEY).maybeSingle();
  if (error) throw error;
  const sentAt = (data?.value as { sent_at?: string } | null)?.sent_at;
  return sentAt ? new Date(sentAt) : null;
}

/** Antecknar att mejlet kom fram. Sändningstiden sparas, så ett gammalt mejl som levereras om döljer inget. */
export async function recordHeartbeat(admin: SupabaseClient, sentAt: Date): Promise<void> {
  const last = await lastHeartbeat(admin);
  if (last && last >= sentAt) return;
  const { error } = await admin
    .from("app_config")
    .upsert({ key: KEY, value: { sent_at: sentAt.toISOString() }, updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) throw error;
}

export type HeartbeatState =
  | { state: "ok"; last: string }
  | { state: "missing"; last: string | null }
  /** Provläge och inget kontrollmejl har kommit än: Gmail-filtret är inte upplagt. */
  | { state: "not_set_up" };

/** I skarpt läge larmar det även när inget kontrollmejl någonsin kommit. */
export async function heartbeatState(admin: SupabaseClient, mode: "dry" | "live", now = new Date()): Promise<HeartbeatState> {
  const last = await lastHeartbeat(admin);
  if (!last) return mode === "live" ? { state: "missing", last: null } : { state: "not_set_up" };
  const fresh = now.getTime() - last.getTime() <= HEARTBEAT_MAX_AGE_MS;
  return { state: fresh ? "ok" : "missing", last: last.toISOString() };
}
