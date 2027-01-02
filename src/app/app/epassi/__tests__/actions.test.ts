import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin, type FakeDb } from "@/lib/tickets/__tests__/fake-db";
import { withdrawalState } from "@/lib/bookings/withdrawal";

const h = vi.hoisted(() => ({ db: { tables: {} } as FakeDb, mail: vi.fn(), user: { id: "owner" } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/current-user", () => ({ getCurrentUser: async () => h.user }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => fakeAdmin(h.db) }));
vi.mock("@/lib/notifications/create", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/email/send-epassi", () => ({ sendEpassiPassEmail: h.mail }));
import { confirmEpassiPass, rejectEpassiPass } from "../actions";

const NOW = new Date("2027-01-20T10:00:00Z");
const form = () => {
  const f = new FormData();
  f.set("bookingId", "b1");
  return f;
};
const booking = () => h.db.tables.bookings[0] as Record<string, never>;

describe("manuell bekräftelse av ett Epassi-köp", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    h.mail.mockReset().mockResolvedValue(true);
    h.user = { id: "owner" };
    h.db.tables = {
      listings: [{ id: "k10", title: "The Lab – 10 klipp", price: 1040 }],
      profiles: [],
      bookings: [
        {
          id: "b1", creator_id: "owner", customer_id: null, guest_name: "Bo", guest_email: "bo@exempel.example",
          listing_id: "k10", status: "pending", payment_method: "epassi", sessions_total: 10,
          created_at: "2027-01-02T10:00:00.000Z",
        },
      ],
    };
  });
  afterEach(() => vi.useRealTimers());

  it("räknar ångerfristen från bekräftelsen, inte från trycket i köpboxen", async () => {
    await confirmEpassiPass(form());
    expect(booking()).toMatchObject({ status: "confirmed", amount_paid: 104000, created_at: NOW.toISOString() });
    // Från trycket hade fristen gått ut den 16 januari.
    expect(withdrawalState(booking() as never, NOW)).toEqual({ kind: "open", lastDay: "2027-02-03" });
  });

  it("mejlet får pris och samma utfärdandedag som bokningen, men ingen kod", async () => {
    await confirmEpassiPass(form());
    expect(h.mail).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "confirmed", sessions: 10, priceOre: 104000, orderRef: null, issuedAt: NOW })
    );
  });

  it("flyttar inte fristen för ett kort som redan är bekräftat", async () => {
    Object.assign(h.db.tables.bookings[0], { status: "confirmed" });
    await confirmEpassiPass(form());
    expect(booking().created_at).toBe("2027-01-02T10:00:00.000Z");
    expect(h.mail).not.toHaveBeenCalled();
  });

  it("någon annan än ägaren kan inte bekräfta", async () => {
    h.user = { id: "annan" };
    await confirmEpassiPass(form());
    expect(booking().status).toBe("pending");
  });

  it("avvisat köp: tiden rörs inte", async () => {
    await rejectEpassiPass(form());
    expect(booking()).toMatchObject({ status: "canceled", created_at: "2027-01-02T10:00:00.000Z" });
    expect(h.mail).toHaveBeenCalledWith(expect.objectContaining({ outcome: "rejected" }));
  });
});
