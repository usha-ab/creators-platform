import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Row = Record<string, string>;
const h = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, string>[]>, fail: "" }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let del = false;
      const q = {
        select: () => q,
        delete: () => ((del = true), q),
        in: (c: string, v: string[]) => (filters.push((r) => v.includes(r[c])), q),
        lt: (c: string, v: string) => (filters.push((r) => r[c] < v), q),
        then(res: (v: unknown) => unknown) {
          if (h.fail === table) return Promise.resolve({ data: null, count: null, error: { message: "nere" } }).then(res);
          const hit = h.tables[table].filter((r) => filters.every((f) => f(r)));
          if (del) h.tables[table] = h.tables[table].filter((r) => !hit.includes(r));
          return Promise.resolve({ data: hit, count: hit.length, error: null }).then(res);
        },
      };
      return q;
    },
  }),
}));
import { GET } from "../route";

const call = (query = "") =>
  GET(new NextRequest(`https://usha.se/api/cron/data-retention${query}`, { headers: { authorization: "Bearer c" } }));
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const left = () => h.tables.friskvard_orders.map((r) => r.id);

describe("gallring av friskvårdsordrar", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "c");
    h.fail = "";
    h.tables = {
      csp_reports: [],
      friskvard_orders: ["review", "processing", "dismissed", "dry_run", "issued"].flatMap((status) => [
        { id: `${status}-91`, status, updated_at: daysAgo(91) },
        { id: `${status}-89`, status, updated_at: daysAgo(89) },
      ]),
    };
  });
  afterEach(() => vi.unstubAllEnvs());

  it("tar allt som inte blev ett kort efter 90 dagar, även väntande och fastnade", async () => {
    expect((await (await call()).json()).friskvard_orders.raderade).toBe(4);
    expect(left()).toEqual(["review-89", "processing-89", "dismissed-89", "dry_run-89", "issued-91", "issued-89"]);
  });

  it("dry_run räknar men raderar inget", async () => {
    expect((await (await call("?dry_run=1")).json()).friskvard_orders.mogna).toBe(4);
    expect(left()).toHaveLength(10);
  });

  it("svarar 500 när gallringen misslyckas, så att usha-cron larmar", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.fail = "friskvard_orders";
    expect((await call()).status).toBe(500);
  });
});
