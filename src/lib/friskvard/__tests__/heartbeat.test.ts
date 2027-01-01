import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({ config: null as { value: { sent_at: string } } | null, dbError: null as unknown, send: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => {
  const q = {
    select: () => q,
    eq: () => q,
    maybeSingle: async () => ({ data: h.config, error: h.dbError }),
    upsert: async (row: { value: { sent_at: string } }) => ((h.config = { value: row.value }), { error: null }),
  };
  return { createAdminClient: () => ({ from: () => q }) };
});
vi.mock("@/lib/email/resend", () => ({ getResend: () => ({ emails: { send: h.send } }), getFromEmail: () => "x@exempel.example" }));
import { GET } from "@/app/api/cron/friskvard-heartbeat/route";
import { POST } from "@/app/api/internal/friskvard-order/route";
import { HEARTBEAT_SUBJECT, heartbeatSubject, readHeartbeat } from "../heartbeat";

const SENT = new Date("2027-01-20T06:00:00Z");
const mail = (subject: string, body = "hej") => Buffer.from(`From: x@exempel.example\r\nSubject: ${subject}\r\nTo: y@exempel.example\r\n\r\n${body}`);
const cron = (task: string, auth = "Bearer c") =>
  GET(new NextRequest(`https://usha.se/api/cron/friskvard-heartbeat?task=${task}`, { headers: { authorization: auth } }));
const deliver = (raw: Buffer) =>
  POST(
    new NextRequest("https://usha.se/api/internal/friskvard-order", {
      method: "POST",
      body: new Uint8Array(raw),
      headers: { authorization: "Bearer hemlig" },
    })
  );

beforeEach(() => {
  vi.useFakeTimers({ now: SENT, toFake: ["Date"] });
  vi.stubEnv("CRON_SECRET", "c");
  vi.stubEnv("FRISKVARD_INBOUND_SECRET", "hemlig");
  vi.stubEnv("FRISKVARD_AUTO", "live");
  h.config = null;
  h.dbError = null;
  h.send.mockReset().mockResolvedValue({ error: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("kontrollmejlets signatur", () => {
  it("läses tillbaka, även med vikt ämnesrad", () => {
    const subject = heartbeatSubject(SENT, "hemlig");
    expect(subject.length).toBeLessThan(78);
    expect(readHeartbeat(mail(subject), "hemlig")).toEqual(SENT);
    expect(readHeartbeat(mail(subject.replace(" ", "\r\n ")), "hemlig")).toEqual(SENT);
  });
  it("förfalskat, utan hemlighet eller i brödtexten räknas inte", () => {
    const subject = heartbeatSubject(SENT, "hemlig");
    expect(readHeartbeat(mail(heartbeatSubject(SENT, "fel")), "hemlig")).toBeNull();
    expect(readHeartbeat(mail(heartbeatSubject(SENT, "")), "")).toBeNull();
    expect(readHeartbeat(mail(subject.replace(/ \d/, " 9")), "hemlig")).toBeNull();
    expect(readHeartbeat(mail("Order", `\r\nSubject: ${subject}`), "hemlig")).toBeNull();
  });
  it("workern släpper igenom samma ämne", () => {
    const worker = readFileSync(join(process.cwd(), "workers/friskvard-mail/src/index.ts"), "utf8");
    expect(worker).toContain(`HEARTBEAT_SUBJECT = "${HEARTBEAT_SUBJECT} "`);
  });
});

describe("larmet om ordermejlen slutar komma fram", () => {
  it("hela varvet: skickat, framme, tyst. Uteblivet nästa dag: 503", async () => {
    expect((await cron("send")).status).toBe(200);
    expect(await (await deliver(mail(h.send.mock.calls[0][0].subject))).json()).toEqual({ result: "heartbeat" });

    vi.setSystemTime(new Date("2027-01-20T08:00:00Z"));
    expect((await cron("check")).status).toBe(200);

    vi.setSystemTime(new Date("2027-01-21T08:00:00Z"));
    const res = await cron("check");
    expect(res.status).toBe(503);
    expect((await res.json()).senast).toBe(SENT.toISOString());
  });
  it("ett gammalt mejl som levereras om döljer inte ett avbrott", async () => {
    h.config = { value: { sent_at: SENT.toISOString() } };
    await deliver(mail(heartbeatSubject(new Date("2027-01-18T06:00:00Z"), "hemlig")));
    expect(h.config.value.sent_at).toBe(SENT.toISOString());
  });
  it("aldrig mottaget: larm i live, tyst i provläge, avstängt när allt är av", async () => {
    expect((await cron("check")).status).toBe(503);
    vi.stubEnv("FRISKVARD_AUTO", "dry");
    expect(await (await cron("check")).json()).toEqual({ state: "not_set_up" });
    vi.stubEnv("FRISKVARD_AUTO", "");
    expect(await (await cron("check")).json()).toEqual({ skipped: "off" });
    await cron("send");
    expect(h.send).not.toHaveBeenCalled();
  });
  it("larmar när kontrollen själv inte går att göra", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.dbError = { message: "nere" };
    expect((await cron("check")).status).toBe(500);
    h.send.mockResolvedValue({ error: { message: "nej" } });
    expect((await cron("send")).status).toBe(500);
  });
  it("kräver cron-hemligheten", async () => {
    expect((await cron("send", "Bearer fel")).status).toBe(401);
    expect(h.send).not.toHaveBeenCalled();
  });
});
