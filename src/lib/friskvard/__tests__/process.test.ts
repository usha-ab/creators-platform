import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin, type FakeDb } from "@/lib/tickets/__tests__/fake-db";
import { dismissOrder, issueOrderByHand, resendOrderMail } from "../by-hand";
import { processOrderMail, type ProcessDeps } from "../process";
import { benifexMail, deadDns, epassiMail, forwarded, RECIPIENT, resolver } from "./mail-fixtures";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const K15 = "00000000-0000-4000-8000-000000000015";
const K8 = "00000000-0000-4000-8000-000000000008";
const K10 = "00000000-0000-4000-8000-000000000010";
const NOW = new Date("2027-01-02T10:00:00Z");

const kort = (id: string, session_count: number, price: number, over = {}) => ({
  id, user_id: OWNER, title: `The Lab – ${session_count} klipp`, listing_type: "package",
  session_count, price, is_active: false, is_wellness_eligible: true, ...over,
});

let db: FakeDb;
const row = (i = 0) => db.tables.friskvard_orders[i] as Record<string, unknown>;
const bookings = () => db.tables.bookings as Record<string, unknown>[];

function deps(over: Partial<ProcessDeps> = {}): ProcessDeps & { notify: ReturnType<typeof vi.fn>; sendBenify: ReturnType<typeof vi.fn>; sendEpassi: ReturnType<typeof vi.fn> } {
  return {
    admin: fakeAdmin(db) as never,
    mode: "live",
    ownerId: OWNER,
    appUrl: "https://usha.se",
    sendBenify: vi.fn().mockResolvedValue(true),
    sendEpassi: vi.fn().mockResolvedValue(true),
    notify: vi.fn().mockResolvedValue(undefined),
    localeFor: async () => "sv",
    now: NOW,
    resolver,
    recipient: RECIPIENT,
    ...over,
  } as never;
}

beforeEach(() => {
  db = {
    tables: {
      listings: [kort(K15, 15, 1000), kort(K8, 8, 650), kort(K10, 10, 1040, { is_active: true })],
      bookings: [],
      profiles: [],
      friskvard_orders: [],
    },
    unique: { friskvard_orders: [["dedupe_key"]], bookings: [] },
  };
});

const pending = (over = {}) => ({
  id: "p1", listing_id: K8, creator_id: OWNER, customer_id: null, status: "pending", payment_method: "epassi",
  guest_name: "Bo Exempel", guest_email: "bo@exempel.example", external_order_ref: null,
  scheduled_at: "2026-12-28T13:10:00Z", created_at: "2026-12-28T13:10:00Z", sessions_total: 8, ...over,
});

describe("Benifex, skarpt", () => {
  it("utfärdar ett betalt kort som slutat säljas, utan att öppna det, och mejlar köparen", async () => {
    const d = deps();
    expect(await processOrderMail(forwarded(await benifexMail()), d)).toEqual({ result: "issued", mailed: true, warnings: [] });
    expect(bookings()).toHaveLength(1);
    expect(bookings()[0]).toMatchObject({
      listing_id: K15, payment_method: "benify", external_order_ref: "b:bfy1234-56789", status: "confirmed",
      guest_email: "anna@exempel.example", amount_paid: 100000, sessions_total: 15, created_at: "2026-12-30T11:00:00.000Z",
    });
    expect(db.tables.listings.find((l) => l.id === K15)!.is_active).toBe(false);
    expect(d.sendBenify).toHaveBeenCalledTimes(1);
    expect(row()).toMatchObject({ status: "issued", booking_id: bookings()[0].id, buyer_name: null, buyer_email: null, mail_subject: null });
    expect(d.notify).toHaveBeenCalledWith(expect.objectContaining({ titleKey: "friskvardIssuedTitle", link: "/app/benify" }));
  });

  it("samma mejl igen gör ingenting", async () => {
    const d = deps();
    await processOrderMail(await benifexMail(), d);
    expect(await processOrderMail(forwarded(await benifexMail()), d)).toEqual({ result: "already" });
    expect(bookings()).toHaveLength(1);
    expect(d.sendBenify).toHaveBeenCalledTimes(1);
  });

  it("en order som redan utfärdats för hand ger varken kort eller mejl", async () => {
    bookings().push({ id: "b0", payment_method: "benify", external_order_ref: "b:bfy1234-56789", status: "confirmed" });
    const d = deps();
    expect(await processOrderMail(await benifexMail(), d)).toMatchObject({ result: "issued", warnings: ["already_issued"] });
    expect(bookings()).toHaveLength(1);
    expect(d.sendBenify).not.toHaveBeenCalled();
    expect(d.notify).not.toHaveBeenCalled();
  });

  it("två köp med olika ordernummer ger två kort direkt, utan flagga", async () => {
    const d = deps();
    await processOrderMail(await benifexMail(), d);
    expect(await processOrderMail(await benifexMail({ ref: "b:bfy1234-56790" }), d)).toEqual({ result: "issued", mailed: true, warnings: [] });
    expect(bookings()).toHaveLength(2);
    expect(d.notify).toHaveBeenLastCalledWith(expect.objectContaining({ bodyKey: "friskvardIssuedMsg" }));
  });

  it("ett mejl som inte går iväg syns och går att skicka om, även till en rättad adress", async () => {
    const d = deps({ sendBenify: vi.fn().mockResolvedValue(false) });
    expect(await processOrderMail(await benifexMail(), d)).toMatchObject({ result: "issued", mailed: false });
    expect(row()).toMatchObject({ status: "issued", mail_sent_at: null });
    expect(d.notify).toHaveBeenCalledWith(expect.objectContaining({ titleKey: "friskvardMailFailedTitle" }));

    const again = deps();
    expect(await resendOrderMail(again, { id: row().id as string, email: "Ny@Exempel.example" })).toBe("resent");
    expect(again.sendBenify).toHaveBeenCalledWith(
      expect.objectContaining({ to: "ny@exempel.example", orderNo: "b:bfy1234-56789", priceOre: 100000, withdrawalLastDay: "2027-01-13" })
    );
    expect(row().mail_sent_at).toBe(NOW.toISOString());
  });

  it("ett ångrat kort mejlas inte ut igen", async () => {
    await processOrderMail(await benifexMail(), deps());
    bookings()[0].status = "canceled";
    const d = deps();
    expect(await resendOrderMail(d, { id: row().id as string, email: "anna@exempel.example" })).toBe("nomail");
    expect(d.sendBenify).not.toHaveBeenCalled();
  });

  it.each([
    ["fel pris", { price: "900\u00a0kr" }, "price_mismatch"],
    ["okänt antal klipp", { service: "12-visit pass" }, "unknown_card"],
    ["ingen adress", { privateEmail: null, officeEmail: null }, "missing_email"],
    ["för gammalt", { day: "2026-10-01", date: "Thu, 01 Oct 2026 14:00:00 +0200" }, "date"],
  ])("stannar hos en människa: %s", async (_, o, reason) => {
    const d = deps();
    expect(await processOrderMail(await benifexMail(o), d)).toEqual({ result: "review", reason });
    expect(bookings()).toHaveLength(0);
    expect(row()).toMatchObject({ status: "review", reason });
    expect(d.notify).toHaveBeenCalledWith(expect.objectContaining({ titleKey: "friskvardReviewTitle" }));
  });

  it("gissar inte mellan två kort med samma klipp och pris", async () => {
    db.tables.listings.push(kort("dubbel", 15, 1000));
    expect(await processOrderMail(await benifexMail(), deps())).toEqual({ result: "review", reason: "ambiguous_card" });
  });

  it("använder aldrig någon annans kort eller ett utan friskvårdsmärkning", async () => {
    db.tables.listings = [kort(K15, 15, 1000, { user_id: "annan" }), kort("x", 15, 1000, { is_wellness_eligible: false })];
    expect(await processOrderMail(await benifexMail(), deps())).toEqual({ result: "review", reason: "unknown_card" });
  });
});

describe("förfalskade mejl", () => {
  it("ger inget kort och tar inte ordernumret i anspråk", async () => {
    const d = deps();
    const fake = await benifexMail({ signing: { unsigned: true } });
    expect(await processOrderMail(fake, d)).toEqual({ result: "review", reason: "sender_unverified" });
    expect(bookings()).toHaveLength(0);
    expect(row()).toMatchObject({ order_ref: null, buyer_name: null, buyer_email: null });
    // Det äkta mejlet går fram ändå.
    expect(await processOrderMail(await benifexMail(), d)).toMatchObject({ result: "issued" });
  });
  it("en flod av dem fyller inte listan", async () => {
    for (let i = 0; i < 14; i++) {
      await processOrderMail(await benifexMail({ ref: `b:bfy1-${i}`, signing: { unsigned: true } }), deps());
    }
    expect(db.tables.friskvard_orders.length).toBe(10);
  });
  it("DNS nere: försök igen, skriv inget", async () => {
    expect(await processOrderMail(await benifexMail(), deps({ resolver: deadDns }))).toEqual({ result: "retry", why: "dns" });
    expect(db.tables.friskvard_orders).toHaveLength(0);
  });
});

describe("avbrott och samtidighet", () => {
  const stale = (over = {}) => ({
    id: "o1", dedupe_key: "benify:b:bfy1234-56789", provider: "benify", order_ref: "b:bfy1234-56789", status: "processing",
    warnings: [], attempt: 1, updated_at: "2027-01-02T09:00:00Z", ...over,
  });
  it("en order som behandlas just nu lämnas ifred", async () => {
    db.tables.friskvard_orders.push(stale({ updated_at: NOW.toISOString() }));
    expect(await processOrderMail(await benifexMail(), deps())).toEqual({ result: "retry", why: "busy" });
    expect(bookings()).toHaveLength(0);
  });
  it("dog körningen före kortet utfärdas det nu", async () => {
    db.tables.friskvard_orders.push(stale());
    expect(await processOrderMail(await benifexMail(), deps())).toMatchObject({ result: "issued", mailed: true });
    expect(bookings()).toHaveLength(1);
  });
  it("dog den mellan kortet och mejlet skickas mejlet nu, utan ett andra kort", async () => {
    await processOrderMail(await benifexMail(), deps());
    Object.assign(row(), stale({ id: row().id }));
    const d = deps();
    expect(await processOrderMail(await benifexMail(), d)).toMatchObject({ result: "issued", mailed: true });
    expect(bookings()).toHaveLength(1);
    expect(d.sendBenify).toHaveBeenCalledTimes(1);
  });
  it("det unika indexet stoppar ett andra kort även om låset sviktar", async () => {
    db.unique!.bookings = [["payment_method", "external_order_ref"]];
    const d = deps({
      localeFor: async () => {
        // Någon utfärdar samma order för hand efter att vi kollat men innan vi skriver.
        bookings().push({ id: "hand", payment_method: "epassi", external_order_ref: "A1B2C3", status: "confirmed" });
        return "sv";
      },
    });
    expect(await processOrderMail(await epassiMail(), d)).toMatchObject({ result: "issued", warnings: ["already_issued"] });
    expect(bookings()).toHaveLength(1);
  });
});

describe("Epassi, skarpt", () => {
  it("utan vilande bokning skapas kortet direkt från mejlet", async () => {
    const d = deps();
    expect(await processOrderMail(await epassiMail(), d)).toMatchObject({ result: "issued", mailed: true });
    expect(bookings()[0]).toMatchObject({
      listing_id: K8, payment_method: "epassi", external_order_ref: "A1B2C3", status: "confirmed", customer_id: null,
      guest_name: "Bo-Göran Exempel", amount_paid: 65000, sessions_total: 8, created_at: NOW.toISOString(),
    });
    expect(String(bookings()[0].pass_expires_at).slice(0, 10)).toBe("2027-09-02");
    expect(d.sendEpassi).toHaveBeenCalledWith(expect.objectContaining({ to: "bo@exempel.example", outcome: "confirmed", locale: "sv" }));
    expect(d.sendEpassi).toHaveBeenCalledWith(
      expect.objectContaining({ sessions: 8, priceOre: 65000, orderRef: "A1B2C3", issuedAt: NOW })
    );
  });

  it("en säker vilande bokning bekräftas i stället för ett nytt kort", async () => {
    bookings().push(pending());
    expect(await processOrderMail(await epassiMail(), deps())).toMatchObject({ result: "issued" });
    expect(bookings()).toHaveLength(1);
    // Hela ångerfristen från utfärdandet, även om den vilande raden är äldre.
    expect(bookings()[0]).toMatchObject({ id: "p1", status: "confirmed", external_order_ref: "A1B2C3", amount_paid: 65000, created_at: NOW.toISOString() });
  });

  it("inloggad köpare med samma kontoadress får också en notis", async () => {
    db.tables.profiles.push({ id: "u1", email: "bo@exempel.example", full_name: "Bo" });
    bookings().push(pending({ customer_id: "u1" }));
    const d = deps();
    await processOrderMail(await epassiMail(), d);
    expect(d.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1", titleKey: "epassiConfirmedTitle" }));
  });

  it.each([
    ["annat kort", { listing_id: K10 }],
    ["samma namn men annan adress", { guest_name: "Bo Göran Exempel", guest_email: "annan@exempel.example" }],
    ["skapad av någon annans konto", { customer_id: "u2" }],
  ])("liknande men osäker vilande bokning stannar hos en människa: %s", async (_, over) => {
    db.tables.profiles.push({ id: "u2", email: "tjuv@exempel.example", full_name: "Tjuv" });
    bookings().push(pending(over));
    expect(await processOrderMail(await epassiMail(), deps())).toEqual({ result: "review", reason: "pending_unclear" });
    expect(bookings()).toHaveLength(1);
    expect(bookings()[0].status).toBe("pending");
  });

  it("andras vilande bokningar påverkar inget", async () => {
    bookings().push(pending({ guest_name: "Cecilia Annan", guest_email: "cecilia@exempel.example" }));
    expect(await processOrderMail(await epassiMail(), deps())).toMatchObject({ result: "issued" });
    expect(bookings()).toHaveLength(2);
    expect(bookings()[0].status).toBe("pending");
  });

  it("ett kort som redan bekräftats för hand utan kod ger inte ett till", async () => {
    bookings().push(pending({ status: "confirmed", scheduled_at: "2026-12-28T20:00:00Z" }));
    expect(await processOrderMail(await epassiMail(), deps())).toEqual({ result: "review", reason: "maybe_issued" });
  });
});

describe("redan utfärdade för hand, med samma nummer", () => {
  it.each([
    ["epassi", "A1B2C3", () => epassiMail()],
    ["benify", "b:bfy1234-56789", () => benifexMail()],
  ] as const)("ett gammalt %s-mejl som körs om ger inget nytt kort", async (method, ref, mail) => {
    bookings().push({ id: "hand", payment_method: method, external_order_ref: ref, status: "confirmed" });
    const d = deps();
    expect(await processOrderMail(await mail(), d)).toMatchObject({ result: "issued", warnings: ["already_issued"] });
    expect(bookings()).toHaveLength(1);
    expect(d.sendEpassi).not.toHaveBeenCalled();
    expect(d.sendBenify).not.toHaveBeenCalled();
  });
});

describe("torrkörning", () => {
  it("visar vad som skulle hänt men utfärdar, mejlar och notifierar inte", async () => {
    const d = deps({ mode: "dry" });
    expect(await processOrderMail(await benifexMail(), d)).toEqual({ result: "dry_run", would: "issue" });
    expect(await processOrderMail(await benifexMail({ ref: "b:bfy1-2", price: "1\u00a0kr" }), d)).toEqual({ result: "dry_run", would: "price_mismatch" });
    expect(bookings()).toHaveLength(0);
    expect(d.sendBenify).not.toHaveBeenCalled();
    expect(d.notify).not.toHaveBeenCalled();
    expect(row()).toMatchObject({ status: "dry_run", reason: null, buyer_email: "anna@exempel.example" });
  });
  it("samma mejl utfärdas på riktigt när automatiken slagits på", async () => {
    await processOrderMail(await benifexMail(), deps({ mode: "dry" }));
    expect(await processOrderMail(await benifexMail(), deps())).toMatchObject({ result: "issued" });
    expect(db.tables.friskvard_orders).toHaveLength(1);
  });
  it("rör inte en order som redan utfärdats", async () => {
    await processOrderMail(await benifexMail(), deps());
    await processOrderMail(await benifexMail(), deps({ mode: "dry" }));
    expect(row().status).toBe("issued");
  });
});

describe("för hand", () => {
  const form = { id: "", listingId: K15, name: "Anna Exempel", email: "anna@exempel.example", orderRef: "", amount: "", purchaseDay: "", pendingId: "" };

  it("utfärdar en order där adressen saknades. Belopp och ordernummer kommer från mejlet, inte formuläret", async () => {
    await processOrderMail(await benifexMail({ privateEmail: null, officeEmail: null }), deps());
    const d = deps();
    expect(await issueOrderByHand(d, { ...form, id: row().id as string, amount: "1", orderRef: "b:bfy0-0" })).toBe("issued");
    expect(bookings()[0]).toMatchObject({ amount_paid: 100000, external_order_ref: "b:bfy1234-56789", guest_email: "anna@exempel.example" });
    expect(await issueOrderByHand(d, { ...form, id: row().id as string })).toBe("gone");
    expect(bookings()).toHaveLength(1);
  });

  it("kopplar till den vilande bokningen som valts", async () => {
    bookings().push(pending({ guest_email: "gammal@exempel.example", guest_name: "Bo Göran Exempel" }));
    await processOrderMail(await epassiMail(), deps());
    expect(await issueOrderByHand(deps(), { ...form, id: row().id as string, email: "bo@exempel.example", pendingId: "p1" })).toBe("issued");
    expect(bookings()).toHaveLength(1);
    expect(bookings()[0]).toMatchObject({ status: "confirmed", listing_id: K8, external_order_ref: "A1B2C3" });
  });

  it("ett ostyrkt mejl kräver att allt fylls i", async () => {
    await processOrderMail(await epassiMail({ signing: { unsigned: true } }), deps());
    const id = row().id as string;
    const full = { ...form, id, listingId: K8, orderRef: "z9y8x7", amount: "650", purchaseDay: "2026-12-28" };
    expect(await issueOrderByHand(deps(), { ...full, orderRef: "" })).toBe("invalid");
    expect(await issueOrderByHand(deps(), { ...full, amount: "" })).toBe("invalid");
    expect(await issueOrderByHand(deps(), { ...full, purchaseDay: "" })).toBe("invalid");
    expect(await issueOrderByHand(deps(), full)).toBe("issued");
    expect(bookings()[0]).toMatchObject({ external_order_ref: "Z9Y8X7" });
  });

  it("en avfärdad order öppnas inte av samma mejl, och uppgifterna är borta", async () => {
    await processOrderMail(await benifexMail({ price: "900\u00a0kr" }), deps());
    expect(await dismissOrder(deps().admin, row().id as string, NOW)).toBe(true);
    expect(row()).toMatchObject({ status: "dismissed", buyer_name: null, buyer_email: null });
    expect(await processOrderMail(await benifexMail({ price: "900\u00a0kr" }), deps())).toEqual({ result: "already" });
  });
});
