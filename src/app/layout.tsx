import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { isKioskPath } from "@/lib/tickets/kiosk-path";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { IntlProvider } from "@/components/intl-provider";
import { pickMessages, PUBLIC_NAMESPACES } from "@/lib/i18n/client-namespaces";
import { ToastProvider } from "@/components/ui/toaster";
import { ConnectionStatus } from "@/components/ConnectionStatus";
import { GoogleAnalytics } from "@/components/google-analytics";
import { ConsentBanner } from "@/components/consent-banner";
import { FeedbackLauncher } from "@/components/feedback/feedback-launcher";
import { NativeShellBridge } from "@/components/native-shell-bridge";
import { Analytics as VercelAnalytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import Script from "next/script";
import { Outfit, JetBrains_Mono } from "next/font/google";

// Typsnitten serveras från vår egen domän i stället för via ett @import mot
// Google Fonts. Det @import:et var den enda renderingsblockerande resursen på
// sajten (~0,8 s på simulerad mobil) — webbläsaren fick inte måla förrän
// Googles CSS hämtats. Latin-delmängden täcker å, ä, ö och spanska tecken.
const outfit = Outfit({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700", "800", "900"],
  variable: "--font-outfit",
  display: "swap",
});
const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mono",
  display: "swap",
});
import "./globals.css";
import "@/styles/scroll-motion.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  themeColor: "#D4AF37",
};

// og:locale wants a full language_TERRITORY tag, not the bare app locale.
const OG_LOCALE: Record<string, string> = { sv: "sv_SE", en: "en_US", es: "es_ES" };

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  const t = await getTranslations("meta");
  const title = t("siteTitle");
  const description = t("siteDescription");
  const ogDescription = t("siteOgDescription");

  return {
    metadataBase: new URL("https://usha.se"),
    title,
    description,
    // NOTE: manifest, apple-touch-icon and the apple/mobile web-app meta tags are
    // declared manually in <head> (see RootLayout) because metadata-API tags
    // render into <body> in production streaming, which breaks PWA installability
    // (Chrome) and the iOS "Add to Home Screen" standalone experience (Safari).
    // Do not re-add `manifest`, `appleWebApp` or `mobile-web-app-capable` here.
    icons: {
      // Ordningen är medveten. SVG:n först — en webbläsare som klarar den
      // väljer den och får ett märke som är skarpt i alla storlekar. .ico:n
      // ligger sist som botten för gamla webbläsare och för de verktyg som
      // hämtar /favicon.ico rakt av utan att läsa sidans <head>. Den filen
      // saknades helt tidigare, så varje sådan förfrågan gav 404.
      icon: [
        { url: "/favicon.svg", type: "image/svg+xml" },
        { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
        { url: "/icon-light-192.png", type: "image/png", sizes: "192x192", media: "(prefers-color-scheme: light)" },
        { url: "/favicon.ico", sizes: "16x16 32x32" },
      ],
      // apple-touch-icon is declared manually in <head> (see RootLayout) so it
      // lands in <head> rather than <body> in production streaming.
    },
    openGraph: {
      title,
      description: ogDescription,
      type: "website",
      locale: OG_LOCALE[locale] ?? "sv_SE",
      // Deliberately NO `url` here. Next.js overwrites (never merges) the
      // openGraph object per segment, so a root-level url would silently become
      // og:url on every page that doesn't declare its own openGraph block —
      // telling crawlers that /marketplace, /login etc. are the start page.
      // metadataBase + a per-page `url` is the correct pattern.
      siteName: "Usha Platform",
    },
    twitter: {
      card: "summary_large_image",
      title,
      description: ogDescription,
    },
  };
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const locale = await getLocale();
  // Bara de namespace publika sidors klientkomponenter behöver: 35 kB i
  // stället för 179. Allt som går till providern serialiseras in i HTML:en,
  // och en besökare på en danskväll behöver inte dashboardens texter.
  // /app, (dashboard) och (auth) sätter sina egna i sina layouter — en
  // nästlad provider ersätter föräldern, den slår inte ihop.
  const messages = pickMessages(await getMessages(), PUBLIC_NAMESPACES);
  const cookieStore = await cookies();
  const pathname = (await headers()).get("x-usha-path") ?? "";
  const themeCookie = cookieStore.get("usha-theme")?.value;
  // Light by default (cookieless). Only an explicit "dark" choice renders dark
  // server-side; the inline script below then follows the device's setting for
  // visitors who haven't chosen, so a dark-mode device still gets dark.
  const themeClass = themeCookie === "dark" ? "dark" : "";

  return (
    <html lang={locale} className={`${themeClass} ${outfit.variable} ${jetbrainsMono.variable}`} suppressHydrationWarning>
      <head>
        {/* PWA tags are declared explicitly here instead of via the Next.js
            metadata API: in production streaming, metadata-generated tags render
            into <body>, and React does NOT hoist <link rel="manifest"> to <head>.
            Chrome only reads a manifest linked from <head>, so a body-placed link
            makes the app non-installable (no install icon, no beforeinstallprompt).
            Elements inside this manual <head> are reliably emitted in <head>. */}
        {/* Kioskens sidor länkar en egen manifest med display: fullscreen, så
            att "Lägg till på startskärmen" på plattan ger en ikon som öppnar
            självinsläppet i helskärm. Chrome på vissa plattor ignorerar
            requestFullscreen helt; en installerad helskärmsapp går förbi det. */}
        <link rel="manifest" href={isKioskPath(pathname) ? "/kiosk.webmanifest" : "/manifest.json"} />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        {/* iOS "Add to Home Screen" standalone hints — Safari only honors these
            from <head>. mobile-web-app-capable is the modern name; the apple-
            prefixed variant covers older iOS (<16.4) that ignore the manifest. */}
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="apple-mobile-web-app-title" content="Usha Platform" />
        {/* fb:app_id must be `property`, not `name`. The Next.js metadata API's
            `other` field always renders `name=`, which Meta's Open Graph parser
            ignores — so the tag has to be written by hand here. The app id is
            public by nature (it travels in every OAuth redirect); the secret
            must never appear in markup. */}
        {process.env.FACEBOOK_APP_ID ? (
          <meta property="fb:app_id" content={process.env.FACEBOOK_APP_ID} />
        ) : null}
        <script dangerouslySetInnerHTML={{ __html: `
          (function(){
            try {
              var t = localStorage.getItem('usha-theme');
              // No explicit choice → follow the device; default to LIGHT unless
              // the device is set to dark mode.
              if (!t) t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
              if (t === 'dark') {
                document.documentElement.classList.add('dark');
              } else {
                document.documentElement.classList.remove('dark');
              }
            } catch(e) {
              document.documentElement.classList.remove('dark');
            }
          })();
        `}} />
      </head>
      <body className="grain min-h-screen bg-[var(--usha-black)] text-[var(--usha-white)] antialiased" suppressHydrationWarning>
        <IntlProvider locale={locale} messages={messages}>
          <ConnectionStatus />
          <NativeShellBridge />
          <ToastProvider>{children}</ToastProvider>
          <ConsentBanner />
          <FeedbackLauncher />
        </IntlProvider>
        <Script id="sw-register" strategy="afterInteractive">{`
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.register('/sw.js')
              .then(function(reg) { console.log('[SW] Registered:', reg.scope) })
              .catch(function(err) { console.log('[SW] Failed:', err) })
          }
        `}</Script>
        <GoogleAnalytics />
        <VercelAnalytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
