import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ send: vi.fn(), profile: null as { locale: string } | null }));
vi.mock("../resend", () => ({ getResend: () => ({ emails: { send: h.send } }), getFromEmail: () => "Usha <x@exempel.example>" }));
vi.mock("@/lib/supabase/admin", () => {
  const q = { select: () => q, eq: () => q, limit: () => q, maybeSingle: async () => ({ data: h.profile }) };
  return { createAdminClient: () => ({ from: () => q }) };
});
import { sendEpassiPassEmail } from "../send-epassi";

const mail = {
  to: "bo@exempel.example", name: "Bo", cardName: "The Lab", customerId: null, outcome: "confirmed" as const,
  sessions: 10, priceOre: 104000, orderRef: null, issuedAt: new Date("2027-01-20T10:00:00Z"),
  expiresAt: new Date("2027-11-20T10:00:00Z"), ticketUrl: "https://usha.se/biljett/abc",
};

describe("språket i Epassi-mejlet", () => {
  beforeEach(() => h.send.mockReset().mockResolvedValue({ error: null }));

  it("är svenska när köparens språk är okänt", async () => {
    h.profile = null;
    expect(await sendEpassiPassEmail(mail)).toBe(true);
    const sent = h.send.mock.calls[0][0];
    expect(sent.text).toContain("Ångerrätt:");
    expect(sent.html).toContain("https://usha.se/angerblankett");
  });

  it("är köparens eget när det är känt", async () => {
    h.profile = { locale: "es" };
    await sendEpassiPassEmail(mail);
    expect(h.send.mock.calls[0][0].text).toContain("Derecho de desistimiento:");
  });
});
