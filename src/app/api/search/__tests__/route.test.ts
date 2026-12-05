import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import { NextRequest } from "next/server";

// PGRST201 (sep–nov 2026): listings har TRE främmande nycklar till profiles
// (user_id, venue_profile_id, created_by). En embed `profiles(...)` utan namn
// är tvetydig, PostgREST svarar fel och sökningen visade noll evenemang.
// Embeden måste namnge kolumnen: `profiles!user_id(...)`.
// FK:n listings → profiles får INTE tas bort (minnet reference_listings_profiles_fk).

const selects: Record<string, string> = {};

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: () => ({ allowed: true }),
  getRateLimitKey: () => "k",
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (k: string) => k,
}));
vi.mock("@/lib/navigation/page-search", () => ({ matchPages: () => [] }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const chain = {
        select(s: string) {
          selects[table] = s;
          return chain;
        },
        eq: () => chain,
        or: () => chain,
        order: () => chain,
        limit: async () => ({ data: [], error: null }),
      };
      return chain;
    },
  }),
}));

describe("/api/search", () => {
  beforeEach(() => {
    for (const k of Object.keys(selects)) delete selects[k];
  });

  it("bäddar in profiles via user_id, inte tvetydigt", async () => {
    const { GET } = await import("../route");
    const res = await GET(new NextRequest("https://usha.se/api/search?q=zouk"));
    expect(res.status).toBe(200);
    expect(selects.listings).toContain("profiles!user_id(full_name)");
    expect(selects.listings).not.toMatch(/(^|[\s,])profiles\(/);
  });
});

// Vakt för hela kodbasen: ingen embed `profiles(` utan FK-namn. Den här typen
// av fel syns varken i typkontroll eller bygge, bara som tomma listor i prod.
describe("embeds av profiles namnger alltid främmande nyckel", () => {
  const root = path.resolve(__dirname, "../../../../");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "__tests__") continue;
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(p);
    }
  };
  walk(root);

  it("hittar källfiler att granska", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("inga `profiles(` utan !kolumn", () => {
    const bad: string[] = [];
    for (const f of files) {
      readFileSync(f, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/(^|[\s,'"`(])profiles\(/.test(line)) bad.push(`${path.relative(root, f)}:${i + 1}`);
        });
    }
    expect(bad).toEqual([]);
  });
});
