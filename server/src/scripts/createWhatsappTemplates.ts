// src/scripts/createWhatsappTemplates.ts
//
// Creates the two WhatsApp notification templates (Hebrew + English) in
// Twilio's Content API and submits each for Meta approval as a UTILITY
// template. whatsappService.ts sends every notification through them once
// their Content SIDs are set on the api service:
//   TWILIO_WHATSAPP_TEMPLATE_HE=HX…   TWILIO_WHATSAPP_TEMPLATE_EN=HX…
//
// Variables (same for both): {{1}} title, {{2}} body, {{3}} link.
//
// Usage (from server/, needs TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN in .env):
//   npx tsx src/scripts/createWhatsappTemplates.ts            # dry run: shows what would be sent + current status
//   npx tsx src/scripts/createWhatsappTemplates.ts --submit   # creates missing templates, submits them for approval
//
// Safe to run again: a template that already exists (same friendly name) is
// not re-created; its SID and WhatsApp approval status are printed instead.
// Meta only reviews templates for a WhatsApp sender that belongs to a
// verified WhatsApp Business Account — on the sandbox alone approval will
// not go through.
import 'dotenv/config';
import twilio from 'twilio';

const TEMPLATES = [
  {
    friendlyName: 'hit_notification_he',
    language: 'he',
    body:
      'עדכון ממערכת ניהול הפרויקטים והתזות:\n\n*{{1}}*\n{{2}}\n\nלצפייה בפרטים: {{3}}\n\nזוהי הודעה אוטומטית, אין להשיב עליה.',
    sample: {
      '1': 'אבן דרך אושרה',
      '2': 'הצעת המחקר שלך אושרה על ידי המנחה.',
      '3': 'https://hit-organization.web.app/student',
    },
  },
  {
    friendlyName: 'hit_notification_en',
    language: 'en',
    body:
      'Update from the projects and theses system:\n\n*{{1}}*\n{{2}}\n\nView the details: {{3}}\n\nThis is an automated message, please do not reply.',
    sample: {
      '1': 'Milestone approved',
      '2': 'Your research proposal was approved by your supervisor.',
      '3': 'https://hit-organization.web.app/student',
    },
  },
];

async function main() {
  const submit = process.argv.includes('--submit');
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) throw new Error('TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN missing from .env');
  const client = twilio(sid, token);

  // The API's create body is snake_case, so templates made by an earlier
  // version of this script (which sent friendlyName) have no friendly name —
  // recognise those by the name they were submitted to WhatsApp under.
  const existing = await client.content.v1.contents.list({ limit: 200 });
  const nameOf = new Map<string, string>();
  for (const c of existing) {
    if (c.friendlyName) { nameOf.set(c.sid, c.friendlyName); continue; }
    try {
      const a: any = await client.content.v1.contents(c.sid).approvalFetch().fetch();
      if (a?.whatsapp?.name) nameOf.set(c.sid, a.whatsapp.name);
    } catch { /* never submitted */ }
  }
  for (const t of TEMPLATES) {
    const found = existing.find((c) => nameOf.get(c.sid) === t.friendlyName);
    if (found) {
      let status = 'not submitted';
      try {
        const a: any = await client.content.v1.contents(found.sid).approvalFetch().fetch();
        status = a?.whatsapp?.status ?? status;
        if (a?.whatsapp?.rejection_reason) status += ` — ${a.whatsapp.rejection_reason}`;
      } catch { /* no approval request yet */ }
      console.log(`${t.friendlyName}: exists ${found.sid} — WhatsApp approval: ${status}`);
      if (submit && status === 'not submitted') {
        await client.content.v1.contents(found.sid).approvalCreate.create({ name: t.friendlyName, category: 'UTILITY' });
        console.log(`  → submitted for approval`);
      }
      continue;
    }
    if (!submit) {
      console.log(`${t.friendlyName}: would create (${t.language}) and submit as UTILITY:\n${t.body}\n`);
      continue;
    }
    const created = await client.content.v1.contents.create({
      friendly_name: t.friendlyName,
      language: t.language,
      variables: t.sample,
      types: { 'twilio/text': { body: t.body } },
    } as any);
    await client.content.v1.contents(created.sid).approvalCreate.create({ name: t.friendlyName, category: 'UTILITY' });
    console.log(`${t.friendlyName}: created ${created.sid} and submitted for WhatsApp approval`);
  }
  if (!submit) console.log('\nDry run — nothing was created. Add --submit to create and submit.');
  else console.log('\nOnce approved (Twilio Console → Messaging → Content Template Builder), set TWILIO_WHATSAPP_TEMPLATE_HE / _EN on the api service.');
}

main().catch((err) => { console.error(err?.message ?? err); process.exit(1); });
