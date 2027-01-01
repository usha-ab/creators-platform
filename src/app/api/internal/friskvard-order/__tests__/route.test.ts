import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const process_ = vi.hoisted(() => vi.fn());
vi.mock("@/lib/friskvard/process", () => ({ processOrderMail: process_ }));
vi.mock("@/lib/friskvard/deps", () => ({ friskvardDeps: () => ({}) }));
import { POST } from "../route";

const req = (auth?: string, body = "From: a\r\n\r\nb") =>
  new NextRequest("https://usha.se/api/internal/friskvard-order", { method: "POST", body, headers: auth ? { authorization: auth } : {} });

describe("POST /api/internal/friskvard-order", () => {
  beforeEach(() => {
    vi.stubEnv("FRISKVARD_INBOUND_SECRET", "hemlig");
    vi.stubEnv("FRISKVARD_AUTO", "live");
    process_.mockReset().mockResolvedValue({ result: "issued", mailed: true, warnings: [] });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("kräver hemligheten, och är stängd när den inte är satt", async () => {
    expect((await POST(req())).status).toBe(401);
    expect((await POST(req("Bearer fel"))).status).toBe(401);
    vi.stubEnv("FRISKVARD_INBOUND_SECRET", "");
    expect((await POST(req("Bearer undefined"))).status).toBe(401);
    expect((await POST(req("Bearer "))).status).toBe(401);
    expect(process_).not.toHaveBeenCalled();
  });
  it("är av tills någon skriver exakt dry eller live", async () => {
    for (const v of ["", "on", "true", "LIVE"]) {
      vi.stubEnv("FRISKVARD_AUTO", v);
      expect(await (await POST(req("Bearer hemlig"))).json()).toEqual({ result: "off" });
    }
    expect(process_).not.toHaveBeenCalled();
    vi.stubEnv("FRISKVARD_AUTO", "dry");
    await POST(req("Bearer hemlig"));
    expect(process_).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({ mode: "dry" }));
  });
  it("ber om ny leverans bara när felet går över", async () => {
    expect((await POST(req("Bearer hemlig"))).status).toBe(200);
    process_.mockResolvedValue({ result: "review", reason: "price_mismatch" });
    expect((await POST(req("Bearer hemlig"))).status).toBe(200);
    process_.mockResolvedValue({ result: "retry", why: "dns" });
    expect((await POST(req("Bearer hemlig"))).status).toBe(503);
    vi.spyOn(console, "error").mockImplementation(() => {});
    process_.mockRejectedValue(new Error("databasen nere"));
    expect((await POST(req("Bearer hemlig"))).status).toBe(500);
  });
  it("nekar för stora mejl", async () => {
    expect((await POST(req("Bearer hemlig", "x".repeat(2 * 1024 * 1024 + 1)))).status).toBe(413);
  });
});
