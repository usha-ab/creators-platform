import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * Servern nekar bokning av pass efter kl. 23 dagen före kvällen, oavsett vad
 * sidan visar. Databasen är en liten fake: skrivningar loggas så vi ser att
 * ingen anmälan sparades. redirect() kastar, som i Next.
 */

const USER = "11111111-1111-1111-1111-111111111111";
const LISTING = "22222222-2222-2222-2222-222222222222";
const SHIFT = "33333333-3333-3333-3333-333333333333";

const writes: { table: string; op: string }[] = [];

function chain(table: string) {
  let op: "select" | "insert" | "update" = "select";
  const result = () => {
    if (op !== "select") {
      writes.push({ table, op });
      return { data: null, error: null };
    }
    if (table === "profiles") return { data: { bankid_verified_at: "2026-01-01", bankid_birth_date: "1990-01-01" }, error: null };
    if (table === "volunteer_approvals") return { data: [{ role: "taxi_dancer", status: "approved" }], error: null };
    return { data: [], error: null };
  };
  const b: Record<string, unknown> = {
    select: () => b,
    insert: () => ((op = "insert"), b),
    update: () => ((op = "update"), b),
    eq: () => b,
    in: () => b,
    single: async () => result(),
    maybeSingle: async () => ({ ...result(), data: op === "select" && table === "taxi_signups" ? null : result().data }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej),
  };
  return b;
}
const fakeClient = {
  auth: { getUser: async () => ({ data: { user: { id: USER } } }) },
  from: (t: string) => chain(t),
};

let eventDate = "2026-12-10";
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => fakeClient }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("@/lib/notifications/create", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/taxi/record-shift-pay", () => ({ recordShiftPayrollLine: vi.fn() }));
vi.mock("@/lib/taxi/data", () => ({
  loadEvening: async () => ({
    id: LISTING,
    title: "The Lab",
    slug: null,
    event_date: eventDate,
    event_time: "17:00:00",
    user_id: "host",
    series_id: "lab",
    is_practica: false,
  }),
  loadShifts: async () => [
    {
      id: SHIFT,
      pay_ore: 0,
      starts_at: `${eventDate}T17:00:00+01:00`,
      ends_at: `${eventDate}T19:00:00+01:00`,
      capacity: 2,
      role: "taxi_dancer",
      role_label: null,
      booked: 0,
    },
  ],
  loadStrikeFacts: async () => [],
}));

import { signUpForShifts } from "../actions";

function form() {
  const f = new FormData();
  f.set("listingId", LISTING);
  f.append("shiftId", SHIFT);
  f.set("volunteer", "on");
  f.set("rules", "on");
  f.set("photo", "no");
  return f;
}

async function outcome(): Promise<string> {
  try {
    await signUpForShifts(form());
    return "no redirect";
  } catch (e) {
    return String((e as Error).message);
  }
}

describe("signUpForShifts: bokningsstopp kl. 23 dagen före", () => {
  beforeEach(() => {
    writes.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("onsdag 22:59 före torsdagens kväll: bokningen går igenom", async () => {
    eventDate = "2026-12-10";
    vi.setSystemTime(new Date("2026-12-09T22:59:00+01:00"));
    expect(await outcome()).toBe(`REDIRECT /app/taxi/${LISTING}?notice=signedUp`);
    expect(writes).toEqual([{ table: "taxi_signups", op: "insert" }]);
  });

  it("onsdag 23:00: nekas med bookingClosed och inget sparas", async () => {
    eventDate = "2026-12-10";
    vi.setSystemTime(new Date("2026-12-09T23:00:00+01:00"));
    expect(await outcome()).toBe(`REDIRECT /app/taxi/${LISTING}?notice=bookingClosed`);
    expect(writes).toEqual([]);
  });

  it("kvällen före ikraftträdandet (3 dec) går att boka samma dag", async () => {
    eventDate = "2026-12-03";
    vi.setSystemTime(new Date("2026-12-03T12:00:00+01:00"));
    expect(await outcome()).toBe(`REDIRECT /app/taxi/${LISTING}?notice=signedUp`);
  });
});
