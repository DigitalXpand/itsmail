import type { Env } from '../env';
import { logProvider } from './log';
import { resendProvider } from './resend';

export interface OutgoingMail {
  from: { name: string; address: string };
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  /** Message-ID, In-Reply-To and References, so replies stay in their thread. */
  headers: Record<string, string>;
  attachments: { filename: string; contentType: string; content: Uint8Array }[];
}

/** Anything that can send a message. Add your own (SES, Postmark, SMTP relay…) here. */
export interface MailProvider {
  name: string;
  send(mail: OutgoingMail): Promise<{ id: string }>;
}

export function provider(env: Env): MailProvider {
  switch ((env.MAIL_PROVIDER ?? 'resend').toLowerCase()) {
    case 'log':
      return logProvider;
    case 'resend':
      return resendProvider(env);
    default:
      throw new Error(`Unknown MAIL_PROVIDER "${env.MAIL_PROVIDER}".`);
  }
}
