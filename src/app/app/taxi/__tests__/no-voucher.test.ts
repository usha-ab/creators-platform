import { describe, it, expect, vi } from "vitest";
import sv from "@/i18n/messages/sv.json";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";

/**
 * Matkupongen är borttagen (Pablo 2026-12-02): taxipass ger bara fri entré.
 * Ingen inlösen och ingen restaurangkod ska gå att nå, och inga texter ska
 * lova mat eller dryck. Tabellen taxi_vouchers ligger kvar som historik.
 */

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/notifications/create", () => ({ createNotification: vi.fn() }));

describe("ingen matkupong", () => {
  it("volontärens actions har ingen inlösen", async () => {
    const mod = await import("../actions");
    expect(Object.keys(mod)).not.toContain("redeemVoucher");
  });

  it("arrangörens actions har ingen restaurangkod eller tak", async () => {
    const mod = await import("../../events/[id]/taxi/actions");
    expect(Object.keys(mod)).not.toContain("setVoucherSettings");
  });

  it("inga texter lovar mat eller dryck", () => {
    const text = JSON.stringify([sv, en, es]);
    for (const bad of [/matkupong/i, /meal voucher/i, /vale de comida/i, /burgare/i, /alkoholfri dryck/i, /non-alcoholic drink/i, /bebida sin alcohol/i]) {
      expect(text).not.toMatch(bad);
    }
    for (const m of [sv, en, es] as unknown as { taxiPass: Record<string, string> }[]) {
      expect(Object.keys(m.taxiPass).filter((k) => /voucher/i.test(k))).toEqual([]);
    }
  });
});
