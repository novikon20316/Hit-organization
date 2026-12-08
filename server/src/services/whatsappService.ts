import { getClient } from './smsService.js';
import { WEBSITE_URL } from '../config/links.js';

// Twilio WhatsApp sender — companion to smsService.ts, same Twilio account.
// Same throw-don't-swallow contract: callers decide how to handle failure
// (see services/notify.ts, the shared dispatcher that wraps this).
//
// Configuration (Cloud Run `api` service env vars):
//   TWILIO_WHATSAPP_FROM_NUMBER   the WhatsApp sender, raw phone form (no
//                                 `whatsapp:` prefix — added here). Unset =
//                                 channel off, every user "skipped".
//   TWILIO_WHATSAPP_TEMPLATE_HE   Content SID (HX…) of the approved Hebrew
//   TWILIO_WHATSAPP_TEMPLATE_EN   / English notification template — created
//                                 and submitted for Meta approval by
//                                 src/scripts/createWhatsappTemplates.ts.
//
// Why templates: WhatsApp only lets a business send free text within 24h of
// the user's last message to it. Our notifications are all business-initiated,
// so on a real (non-sandbox) sender they MUST go out as a Meta-approved
// template, or Twilio rejects them (error 63016). With no template SID set we
// fall back to free text, which is what the Twilio sandbox accepts.
//
// Both templates take the same three variables:
//   {{1}} title   {{2}} body   {{3}} link to the item (or the site's home page)

export type WhatsappMessage = {
  lang: 'he' | 'en';
  title: string;
  body: string;
  /** Link to the item on the website; the home page is used when absent. */
  link?: string | null;
};

/** False until a WhatsApp sender is set up (TWILIO_WHATSAPP_FROM_NUMBER).
 *  notify.ts then records WhatsApp as skipped for everyone instead of
 *  trying and failing — the channel turns on by itself once the variable is set. */
export function isWhatsappConfigured(): boolean {
  return !!process.env.TWILIO_WHATSAPP_FROM_NUMBER;
}

function templateSidFor(lang: 'he' | 'en'): string | null {
  const sid = (lang === 'en' ? process.env.TWILIO_WHATSAPP_TEMPLATE_EN : process.env.TWILIO_WHATSAPP_TEMPLATE_HE)?.trim();
  return sid || null;
}

/** WhatsApp rejects template variables containing newlines or tabs, or more
 *  than four spaces in a row (error 63021/21656) — flatten them, and keep the
 *  whole message well under the 1024-character template body limit. */
export function sanitizeTemplateVar(value: string, max: number): string {
  let s = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' · ')
    .replace(/ {2,}/g, ' ')
    .replace(/( · )+/g, ' · ')
    .trim()
    .replace(/^·\s*|\s*·$/g, '')
    .trim();
  if (s.length > max) s = `${s.slice(0, max - 1).trimEnd()}…`;
  return s || '-';
}

export async function sendWhatsapp(toE164: string, msg: WhatsappMessage): Promise<void> {
  const from = process.env.TWILIO_WHATSAPP_FROM_NUMBER;
  if (!from) throw new Error('TWILIO_WHATSAPP_FROM_NUMBER is not configured.');
  const link = msg.link || WEBSITE_URL;
  const contentSid = templateSidFor(msg.lang);

  if (contentSid) {
    await getClient().messages.create({
      to: `whatsapp:${toE164}`,
      from: `whatsapp:${from}`,
      contentSid,
      contentVariables: JSON.stringify({
        1: sanitizeTemplateVar(msg.title, 150),
        2: sanitizeTemplateVar(msg.body, 600),
        3: sanitizeTemplateVar(link, 200),
      }),
    });
    console.log(`💬 WhatsApp template sent → ${toE164}`);
    return;
  }

  // No approved template configured: free text (works on the Twilio sandbox,
  // and on a real sender only inside the 24h customer-service window).
  const footer = msg.lang === 'he' ? `לצפייה, לחצו כאן: ${link}` : `To view, click here: ${link}`;
  await getClient().messages.create({
    to: `whatsapp:${toE164}`,
    from: `whatsapp:${from}`,
    body: `${msg.title}\n${msg.body}\n\n${footer}`,
  });
  console.log(`💬 WhatsApp sent (free text) → ${toE164}`);
}
