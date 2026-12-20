import type { Env } from '../env';
import { toBase64 } from '../util';
import type { MailProvider } from './index';

const quote = (name: string) => `"${name.replace(/["\\\r\n]/g, '')}"`;

export function resendProvider(env: Env): MailProvider {
  return {
    name: 'resend',
    async send(mail) {
      if (!env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set.');
      const res = await fetch(`${env.RESEND_API_URL ?? 'https://api.resend.com'}/emails`, {
        method: 'POST',
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          from: mail.from.name ? `${quote(mail.from.name)} <${mail.from.address}>` : mail.from.address,
          to: mail.to,
          cc: mail.cc.length ? mail.cc : undefined,
          bcc: mail.bcc.length ? mail.bcc : undefined,
          reply_to: mail.replyTo,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          headers: mail.headers,
          attachments: mail.attachments.length
            ? mail.attachments.map((a) => ({ filename: a.filename, content: toBase64(a.content), content_type: a.contentType }))
            : undefined,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok || !body.id) throw new Error(body.message ?? `Resend answered ${res.status}.`);
      return { id: body.id };
    },
  };
}
