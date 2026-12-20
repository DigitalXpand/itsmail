import type { MailProvider } from './index';

/** Sends nothing: records the message in the Worker's log. For trying ItsMail out. */
export const logProvider: MailProvider = {
  name: 'log',
  async send(mail) {
    console.log('itsmail (log provider): would send', JSON.stringify({ from: mail.from, to: mail.to, subject: mail.subject }));
    return { id: `log-${crypto.randomUUID()}` };
  },
};
