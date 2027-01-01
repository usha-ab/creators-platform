import { createElement } from "react";
import { getResend, getFromEmail } from "./resend";
import { renderEmailToHtml } from "./render";
import { getEmailIntl } from "./i18n";
import { SUPPORT_EMAIL } from "./send-withdrawal";
import type { Locale } from "@/i18n/config";
import { resolveRecipientLocale } from "@/lib/i18n/recipient";
import { EpassiPassEmail, epassiPassText, getEpassiPassSubject, type EpassiPassDetails } from "@/components/emails/EpassiPass";

export type EpassiPassMail = EpassiPassDetails & {
  to: string;
  name: string;
  cardName: string;
  ticketUrl: string;
  customerId: string | null;
  /** Språket när det redan är bestämt. Annars köparens eget, med svenska som reserv. */
  locale?: Locale;
};

/**
 * Beskedet till köparen när ett Epassi-köp bekräftats eller avvisats.
 * Returnerar true när Resend tog emot mejlet.
 */
export async function sendEpassiPassEmail(m: EpassiPassMail): Promise<boolean> {
  try {
    const { t, locale } = await getEmailIntl(
      m.locale ?? (await resolveRecipientLocale({ userId: m.customerId, email: m.to, fallback: "sv" }))
    );
    const props = { ...m, formUrl: `${new URL(m.ticketUrl).origin}/angerblankett`, t, locale };
    const html = await renderEmailToHtml(createElement(EpassiPassEmail, props));
    const { error } = await getResend().emails.send({
      from: getFromEmail(),
      to: m.to,
      replyTo: SUPPORT_EMAIL,
      subject: getEpassiPassSubject(props),
      html,
      text: epassiPassText(props),
    });
    if (error) {
      console.error("Epassi-beskedet gick inte iväg:", error);
      return false;
    }
    return true;
  } catch (e) {
    console.error("Epassi-beskedet gick inte iväg:", e);
    return false;
  }
}
