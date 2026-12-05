import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync, existsSync } from "fs";
import path from "path";
import { metadata as forgot } from "../forgot-password/layout";
import { metadata as reset } from "../reset-password/layout";

// "Dubblett utan användarvald kanonisk sida" (Search Console 2026-11-26):
// klientsidorna /forgot-password och /reset-password saknade canonical och
// noindex helt, och nåddes med olika frågesträngar.
describe("auth-sidor utan egen metadata", () => {
  it.each([
    ["/forgot-password", forgot],
    ["/reset-password", reset],
  ])("%s har canonical utan frågesträng och noindex", (p, m) => {
    expect(m.alternates?.canonical).toBe(p);
    expect(m.robots).toEqual({ index: false, follow: true });
  });
});

// Vakt: varje publik sida som renderar något ska själv, eller via sin egen
// layout, ange canonical eller robots. Sidor som bara omdirigerar räknas inte.
describe("publika sidor anger canonical eller robots", () => {
  const appDir = path.resolve(__dirname, "../..");
  const SKIP = new Set(["app", "api", "admin", "(dashboard)", "__tests__"]);
  const pages: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) {
        if (!SKIP.has(name)) walk(p);
      } else if (name === "page.tsx") pages.push(p);
    }
  };
  walk(appDir);

  it("hittar sidor", () => {
    expect(pages.length).toBeGreaterThan(30);
  });

  it("ingen renderande sida saknar canonical/robots", () => {
    const MARK = /canonical|indexable\(|notIndexable\(|privatePage\(|robots/;
    const missing = pages.filter((page) => {
      const src = readFileSync(page, "utf8");
      // Ren omdirigering eller 404: inget att indexera.
      if (!/return\s*\(|<\w/.test(src) && /redirect\(|notFound\(/.test(src)) return false;
      const layout = path.join(path.dirname(page), "layout.tsx");
      if (MARK.test(src)) return false;
      if (existsSync(layout) && MARK.test(readFileSync(layout, "utf8"))) return false;
      return true;
    });
    // Sidor som ärver canonical/robots från en layout högre upp.
    const INHERITS = ["(auth)/signup/bankid/page.tsx"];
    const rel = missing.map((p) => path.relative(appDir, p)).filter((p) => !INHERITS.includes(p));
    expect(rel).toEqual([]);
  });
});
