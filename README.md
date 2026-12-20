# ItsMail

Webmail for your own domain that runs on **one Cloudflare Worker**. Mail comes in through
Cloudflare Email Routing, gets stored in D1 and R2, and goes out through the provider you
pick (Resend to start with). You don't need a mail server to look after.

- Any number of addresses (`hello@`, `info@`, `sales@`) plus a catch-all (`*@yourdomain.com`)
- Shared inboxes: choose who sees and sends from each address
- Conversations, search, star, archive, spam and trash (Trash and Spam empty after 30 days)
- Reply, reply all, forward with attachments, a signature, and a draft that saves as you type
- HTML mail opens in a sandboxed frame: no scripts, and remote tracking images stay off until you ask
- The raw `.eml` is stored before anything else, so even mail ItsMail can't read is never lost
- Optional `BACKUP_FORWARD` sends a copy of every message to a second inbox as it arrives
- **AI drafting** with Claude: say what you want ("yes to Tuesday, ask for the brief") or polish your draft, with the conversation as context
- **Open and click tracking** for mail you send, when you tick it; your stored copy never carries the pixel
- **Analytics**: mail per day, reply times, open and click rates, busiest addresses and senders
- A plain REST API with bearer tokens, ready for a mobile app
- Light and dark mode, keyboard shortcuts (`c`, `/`, `j`, `k`, `e`, `#`, `s`, `u`), and works on a phone

## Set it up (about 15 minutes)

You'll need a Cloudflare account with your domain on it, and a [Resend](https://resend.com) account.

```sh
git clone https://github.com/DigitalXpand/itsmail && cd itsmail
npm install

npx wrangler d1 create itsmail        # put the database_id it prints into wrangler.jsonc
npx wrangler r2 bucket create itsmail

npx wrangler secret put SETUP_TOKEN    # any long random string; used once
npx wrangler secret put SIGNING_SECRET # any long random string
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put ANTHROPIC_API_KEY # optional: turns on AI drafting

npm run deploy
```

Then:

1. Open the Worker's URL (or give it a custom domain such as `mail.yourdomain.com`). Enter
   the setup token, make your admin account, and list the addresses you want.
2. **Receiving.** In Cloudflare, go to your domain → Email → Email Routing, and turn it on.
   Route each address, or the catch-all, to the Worker `itsmail`.
3. **Sending.** In Resend, add your domain and add the DNS records it shows. Keep one SPF
   record that includes both Cloudflare and Resend.

Moving an existing domain? Email Routing replaces your MX records, so mail stops reaching
the old host. Set everything up and test it with a spare address first.

## Run it locally

```sh
cp .dev.vars.example .dev.vars
npm start                      # builds, migrates a local D1 and serves on http://localhost:8787
```

To fake an incoming message:

```sh
curl -X POST 'http://localhost:8787/cdn-cgi/handler/email?from=a@test.dev&to=hello@example.com' \
  --data-binary @message.eml
```

With `MAIL_PROVIDER=log`, sent mail only goes to the Worker log.

## Use another provider

Providers live in `worker/providers/`. A provider is one function: take an `OutgoingMail`
and return the provider's id. Copy `resend.ts`, write your API call (SES, Postmark,
Mailgun, an SMTP relay…), add it to the `switch` in `index.ts` and set `MAIL_PROVIDER`.
Pull requests are welcome.

## API

Every route is under `/api`. The browser uses an httpOnly cookie plus an `X-ItsMail: 1`
header on writes. Apps sign in with `POST /api/auth/login {"email","password","app":true}`
and send `Authorization: Bearer <token>`.

| Route | What it does |
| --- | --- |
| `GET /me` | You, your addresses, unread counts |
| `GET /threads?folder=&mailbox=&q=&before=` | Conversation list (`inbox`, `starred`, `sent`, `archive`, `spam`, `trash`) |
| `GET /threads/:id` | A conversation's messages and attachments |
| `PATCH /threads` | `{ids, folder?, unread?, starred?}` (folder may be `restore`) |
| `DELETE /threads` | Delete for good (only from Trash or Spam) |
| `GET /messages/:id/html` · `/raw` | HTML body · the original `.eml` |
| `GET /attachments/:id` | Download an attachment |
| `POST /send` | `{from, to, cc, bcc, subject, text, replyTo?, forwardOf?, track?, attachments?}` |
| `POST /ai/draft` | `{instruction, current, replyTo?, subject?}`, returns `{text}` |
| `GET /analytics?days=&mailbox=&tz=` | Totals, per day, per address, top senders, tracking, reply times |
| `/admin/addresses`, `/admin/users` | Manage addresses, people and who sees what |

## Licence

MIT. See [LICENSE](LICENSE).
