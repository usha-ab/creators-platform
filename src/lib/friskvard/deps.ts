import { createAdminClient } from "@/lib/supabase/admin";
import { createNotification } from "@/lib/notifications/create";
import { sendBenifyPassEmail } from "@/lib/email/send-benify";
import { sendEpassiPassEmail } from "@/lib/email/send-epassi";
import { resolveRecipientLocale } from "@/lib/i18n/recipient";
import { friskvardOwnerId } from "./types";

/** De riktiga kopplingarna. Testerna skickar in sina egna. */
export function friskvardDeps() {
  return {
    admin: createAdminClient(),
    ownerId: friskvardOwnerId(),
    appUrl: process.env.NEXT_PUBLIC_APP_URL || "https://usha.se",
    sendBenify: sendBenifyPassEmail,
    sendEpassi: sendEpassiPassEmail,
    notify: createNotification,
    // Förmånsportalerna säljer bara till anställda i Sverige: svenska när vi inte vet.
    localeFor: (email: string) => resolveRecipientLocale({ email, fallback: "sv" }),
  };
}
