import Anthropic from '@anthropic-ai/sdk';
import type { Env, User } from './env';

const SYSTEM = `You write emails for a small business, as the person signed in.
Write only the email body: no subject line, no "Subject:", no signature (one is added for them), no notes about what you did.
Match the language of the conversation. Be clear, warm and brief; plain words, short paragraphs, no filler or flattery.
Never invent facts, prices, dates or promises that are not in the conversation or the instruction; if something is needed and unknown, leave a [square bracket] placeholder.`;

export interface DraftInput {
  user: User;
  instruction: string;
  current: string;
  /** The conversation so far, oldest first. */
  thread: { from: string; date: number; text: string }[];
  subject: string;
}

/** Drafts or rewrites an email body with Claude. ANTHROPIC_API_KEY turns this on. */
export async function draftEmail(env: Env, input: DraftInput): Promise<string> {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const history = input.thread
    .slice(-8)
    .map((m) => `<message from="${m.from}" date="${new Date(m.date).toISOString()}">\n${m.text.slice(0, 6000)}\n</message>`)
    .join('\n');
  const prompt = [
    `I am ${input.user.name} <${input.user.email}>.`,
    input.subject ? `Subject: ${input.subject}` : '',
    history ? `The conversation so far:\n${history}` : 'This is a new email.',
    input.current.trim() ? `My draft so far:\n<draft>\n${input.current.slice(0, 12000)}\n</draft>` : '',
    `What I want: ${input.instruction.trim() || (input.current.trim() ? 'Improve my draft: clearer and better written, same meaning.' : 'Write a fitting reply.')}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const response = await client.beta.messages.create({
    model: env.AI_MODEL || 'claude-opus-5-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium' },
    system: SYSTEM,
    messages: [{ role: 'user', content: prompt }],
  });
  if (response.stop_reason === 'refusal') throw new Error('The AI would not write this one.');
  const text = response.content
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('')
    .trim();
  if (!text) throw new Error('The AI sent back nothing. Try again.');
  return text;
}
