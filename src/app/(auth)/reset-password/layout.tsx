import type { Metadata } from "next";
import { notIndexable } from "@/lib/seo/metadata";

// Sidan är en klientkomponent och kan inte exportera metadata själv. Utan den
// här layouten saknade /reset-password både canonical och noindex, och
// Search Console (2026-11-26) varnade för "Dubblett utan användarvald
// kanonisk sida". Återställningslänkarna bär var sin ?code= eller ?error=,
// så varje länk blev en egen dubblett. Sidan hör inte hemma i ett sökresultat.
export const metadata: Metadata = {
  ...notIndexable(),
  alternates: { canonical: "/reset-password" },
};

export default function ResetPasswordLayout({ children }: { children: React.ReactNode }) {
  return children;
}
