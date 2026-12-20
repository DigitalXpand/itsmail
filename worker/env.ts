export interface Env {
  DB: D1Database;
  BLOBS: R2Bucket;
  ASSETS: Fetcher;
  MAIL_PROVIDER?: string;
  BACKUP_FORWARD?: string;
  SETUP_TOKEN?: string;
  SIGNING_SECRET?: string;
  RESEND_API_KEY?: string;
  /** Point the Resend provider somewhere else, e.g. a local stub while testing. */
  RESEND_API_URL?: string;
  /** Turns on AI drafting. */
  ANTHROPIC_API_KEY?: string;
  /** Optional: another Claude model id for drafting. */
  AI_MODEL?: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'member';
  signature: string;
}
