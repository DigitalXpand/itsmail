import PostalMime from 'postal-mime';
import type { Address } from 'postal-mime';
import type { Env } from './env';
import { saveMessage, type Person } from './store';
import { htmlToText, newId } from './util';

const MAX_BYTES = 30 * 1024 * 1024;

/** The address row that takes mail for this recipient: the exact address, else its domain's catch-all. */
export async function mailboxFor(env: Env, recipient: string): Promise<string | null> {
  const to = recipient.toLowerCase();
  const domain = to.split('@')[1] ?? '';
  const row = await env.DB.prepare('SELECT address FROM addresses WHERE address IN (?, ?) ORDER BY address = ? DESC LIMIT 1')
    .bind(to, `*@${domain}`, to)
    .first<{ address: string }>();
  return row?.address ?? null;
}

const flat = (list?: Address[]): Person[] =>
  (list ?? []).flatMap((a) => (a.group ? a.group : [a])).map((a) => ({ name: a.name ?? '', address: (a.address ?? '').toLowerCase() }));

/**
 * Cloudflare Email Routing hands every incoming message to this.
 * The raw message is written to storage before anything else, so even if
 * parsing fails the mail is never lost: it still shows in the inbox, and the
 * original can be downloaded.
 */
export async function receive(message: ForwardableEmailMessage, env: Env): Promise<void> {
  const mailbox = await mailboxFor(env, message.to);
  if (!mailbox) {
    message.setReject('No such mailbox here.');
    return;
  }
  if (message.rawSize > MAX_BYTES) {
    message.setReject('Message too large.');
    return;
  }

  const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
  const id = newId();
  const rawKey = `raw/${id}.eml`;
  await env.BLOBS.put(rawKey, raw, { httpMetadata: { contentType: 'message/rfc822' } });

  try {
    const mail = await PostalMime.parse(raw, { attachmentEncoding: 'arraybuffer' });
    const from = flat(mail.from ? [mail.from] : [])[0] ?? { name: '', address: message.from };
    const text = mail.text?.trim() || (mail.html ? htmlToText(mail.html) : '');
    const spam = /^yes/i.test(message.headers.get('x-spam-flag') ?? '');
    await saveMessage(env, {
      id,
      mailbox,
      recipient: message.to.toLowerCase(),
      folder: spam ? 'spam' : 'inbox',
      direction: 'in',
      messageId: mail.messageId,
      inReplyTo: mail.inReplyTo,
      references: mail.references,
      from,
      replyTo: flat(mail.replyTo)[0]?.address,
      to: flat(mail.to),
      cc: flat(mail.cc),
      subject: mail.subject ?? '',
      text,
      html: mail.html ?? undefined,
      attachments: mail.attachments.map((a) => ({
        filename: a.filename ?? 'attachment',
        mime: a.mimeType,
        content: a.content instanceof Uint8Array ? a.content : new Uint8Array(a.content as ArrayBuffer),
        contentId: a.contentId,
        inline: a.disposition === 'inline' || !!a.related,
      })),
      size: raw.byteLength,
      rawKey,
      date: Date.parse(mail.date ?? '') || Date.now(),
      unread: true,
    });
  } catch (err) {
    // Could not read it: keep it visible anyway, with the original attached.
    console.error('itsmail: could not parse message', id, err);
    await saveMessage(env, {
      id,
      mailbox,
      recipient: message.to.toLowerCase(),
      folder: 'inbox',
      direction: 'in',
      from: { name: '', address: message.from },
      to: [{ name: '', address: message.to }],
      cc: [],
      subject: message.headers.get('subject') ?? '(could not read this message)',
      text: 'ItsMail could not read this message. Download the original to open it in another mail app.',
      attachments: [],
      size: raw.byteLength,
      rawKey,
      date: Date.now(),
      unread: true,
    });
  }

  if (env.BACKUP_FORWARD) {
    await message.forward(env.BACKUP_FORWARD).catch((err: unknown) => console.error('itsmail: backup forward failed', err));
  }
}
