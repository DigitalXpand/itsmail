import { app, tidy } from './api';
import type { Env } from './env';
import { receive } from './inbound';

export default {
  fetch: app.fetch,
  /** Cloudflare Email Routing delivers here. */
  email: (message, env) => receive(message, env),
  scheduled: (_event, env, ctx) => ctx.waitUntil(tidy(env)),
} satisfies ExportedHandler<Env>;
