import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/**
 * Den delade scrollrörelsen är ren CSS. De här testerna vaktar löftena:
 * stilla vid prefers-reduced-motion, statisk sida där scrolltidslinje
 * saknas, ingen animation som flyttar layouten, och att klasserna bara
 * sitter där de får sitta.
 */
const root = path.join(__dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

const css = read("src/styles/scroll-motion.css");
// Kommentarer bort, så att ord i förklaringstexten inte räknas.
const code = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Sidorna som fått rörelsen. Alla läser klasserna ur samma fil. */
const ANVANDARE = [
  "src/app/series/[slug]/page.tsx",
  "src/app/app/home-content.tsx",
  "src/app/app/calendar/calendar-content.tsx",
  "src/app/app/calendar/followed-events.tsx",
  "src/app/kalender/page.tsx",
  "src/app/event/[slug]/page.tsx",
];

describe("delad scrollrörelse", () => {
  it("lägger varje animation bakom reduced-motion och @supports", () => {
    const media = code.indexOf("@media (prefers-reduced-motion: no-preference)");
    const supports = code.indexOf("@supports (animation-timeline: view())");
    expect(media).toBeGreaterThanOrEqual(0);
    expect(supports).toBeGreaterThan(media);
    // Inga animation-egenskaper före grindarna.
    expect(code.slice(0, supports)).not.toMatch(/animation-/);
  });

  it("animerar bara transform och opacity (ingen CLS)", () => {
    const keyframes = code.match(/@keyframes[\s\S]*?\n}/g) ?? [];
    expect(keyframes.length).toBe(2);
    for (const block of keyframes) {
      const props = [...block.matchAll(/^\s*([a-z-]+)\s*:/gm)].map((m) => m[1]);
      expect(props.length).toBeGreaterThan(0);
      for (const prop of props) expect(["transform", "opacity"]).toContain(prop);
    }
  });

  it("låter nedtonade kort behålla sin opacity", () => {
    const rise = code.match(/@keyframes usha-rise[\s\S]*?\n}/)?.[0] ?? "";
    expect(rise).not.toMatch(/\bto\s*{/);
  });

  it("laddas globalt från rotlayouten, utan klientkod", () => {
    const layout = read("src/app/layout.tsx");
    expect(layout).toContain('import "@/styles/scroll-motion.css"');
  });

  it("seriesidan använder den delade rörelsen som förut", () => {
    const page = read("src/app/series/[slug]/page.tsx");
    expect(page).not.toContain("motion.module.css");
    expect(page).toContain("usha-hero-drift");
    expect(page.match(/usha-rise/g)?.length).toBe(4);
    expect(page).not.toMatch(/^["']use client["']/m);
  });

  it("omslagsramen klipper utan att bli scrollbehållare", () => {
    // overflow: hidden gör ramen till view()-källa och då står omslaget still.
    const ram = code.match(/\.usha-hero-frame\s*{[^}]*}/)?.[0] ?? "";
    expect(ram).toMatch(/overflow:\s*clip/);
    const page = read("src/app/series/[slug]/page.tsx");
    const frame = page.match(/<div className="([^"]*usha-hero-frame[^"]*)">\s*<img[\s\S]*?usha-hero-drift/)?.[1] ?? "";
    expect(frame).not.toBe("");
    expect(frame).not.toMatch(/overflow-hidden/);
  });

  it("omslagsramen har fast proportion (ingen CLS när bilden laddar)", () => {
    const page = read("src/app/series/[slug]/page.tsx");
    const frame = page.match(/<div className="([^"]*usha-hero-frame[^"]*)">/)?.[1] ?? "";
    expect(frame).toMatch(/aspect-\[2\/1\]/);
    expect(page).toMatch(/usha-hero-drift h-full w-full object-cover/);
  });

  it("används på listorna i appen", () => {
    for (const fil of ANVANDARE) expect(read(fil), fil).toContain("usha-rise");
  });

  it("eventsidan: bara korten under vecket, aldrig köpdelen", () => {
    const page = read("src/app/event/[slug]/page.tsx");
    const sektion = page.indexOf("function EventCardSection(");
    expect(sektion).toBeGreaterThan(0);
    // Allt före kortsektionen (rubrik, pris, biljettval, köpknapp, formulär)
    // är orört.
    expect(page.slice(0, sektion)).not.toMatch(/usha-(rise|hero-drift)/);
  });

  it("aldrig runt köparket: en animerad förälder fångar position: fixed", () => {
    // BuyTicketCta öppnar ett fixed-ark. Under en element med transform-
    // animation krymper arket till förälderns storlek, så kassan går sönder.
    const home = read("src/app/app/home-content.tsx");
    for (const m of home.matchAll(/<BuyTicketCta/g)) {
      const fore = home.slice(0, m.index);
      const sektion = fore.slice(fore.lastIndexOf("<section"));
      expect(sektion).not.toMatch(/usha-(rise|hero-drift)/);
    }
  });

  it("sitter bara på de valda listorna, aldrig i formulär, kassa, dörr, skanning eller admin", () => {
    // Vitlista: varje ny plats ska väljas med flit och läggas till ovan.
    const src = path.join(root, "src");
    const traffar = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => /\.(tsx|ts|jsx|js)$/.test(f) && !f.includes("__tests__"))
      .filter((f) => /usha-(rise|hero-drift)/.test(readFileSync(path.join(src, f), "utf8")))
      .map((f) => path.join("src", f).split(path.sep).join("/"))
      .sort();
    expect(traffar).toEqual([...ANVANDARE].sort());
  });
});
