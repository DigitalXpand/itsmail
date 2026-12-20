import { ArrowsInSimple, ArrowsOutSimple, CircleNotch, PaperPlaneTilt, Paperclip, Sparkle, Trash, X } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type Me, type Message, type OutgoingAttachment } from './api';
import { longDate, size, who } from './format';

export type Draft = { mode: 'new' } | { mode: 'reply' | 'all' | 'forward'; source: Message };

const DRAFT_KEY = 'itsmail.draft';
const TRACK_KEY = 'itsmail.track';

/** Where the body you write ends: before the signature, the quoted reply or the forwarded message. */
function bodyEnd(text: string): number {
  const marks = ['\n\n-- \n', '\n\n---------- Forwarded message', '\n\nOn '].map((m) => text.indexOf(m)).filter((i) => i >= 0);
  return marks.length ? Math.min(...marks) : text.length;
}
const split = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
const prefix = (p: string, subject: string) => (new RegExp(`^${p}:`, 'i').test(subject.trim()) ? subject : `${p}: ${subject}`);

function quoteOf(m: Message, forward: boolean): string {
  if (forward) {
    return `\n\n---------- Forwarded message ----------\nFrom: ${who(m.from)} <${m.from.address}>\nDate: ${longDate(m.date)}\nSubject: ${m.subject}\nTo: ${m.to.map((p) => p.address).join(', ')}\n\n${m.text}`;
  }
  return `\n\nOn ${longDate(m.date)}, ${who(m.from)} wrote:\n${m.text.split('\n').map((l) => `> ${l}`).join('\n')}`;
}

/** The address to reply from: the one the message came to, when the user may send as it. */
function replyFrom(me: Me, m: Message, sendable: string[]): string | undefined {
  const own = m.direction === 'out' ? m.from.address : m.recipient;
  if (sendable.includes(own)) return own;
  if (me.mailboxes.some((b) => b.address === `*@${own.split('@')[1]}`)) return own;
  return undefined;
}

export default function Compose({ me, draft, defaultFrom, onClose, onSent }: { me: Me; draft: Draft; defaultFrom?: string; onClose: () => void; onSent: () => void }) {
  const sendable = useMemo(() => me.mailboxes.filter((b) => !b.address.startsWith('*@')).map((b) => b.address), [me.mailboxes]);
  const catchAll = me.mailboxes.filter((b) => b.address.startsWith('*@')).map((b) => b.address.slice(2));

  const initial = useMemo(() => {
    const sig = me.user.signature ? `\n\n-- \n${me.user.signature}` : '';
    if (draft.mode === 'new') {
      const saved = localStorage.getItem(DRAFT_KEY);
      if (saved) {
        try {
          return JSON.parse(saved) as { from: string; to: string; cc: string; bcc: string; subject: string; text: string };
        } catch {
          /* start fresh */
        }
      }
      return { from: defaultFrom ?? sendable[0] ?? '', to: '', cc: '', bcc: '', subject: '', text: sig };
    }
    const m = draft.source;
    const from = replyFrom(me, m, sendable) ?? defaultFrom ?? sendable[0] ?? '';
    if (draft.mode === 'forward') return { from, to: '', cc: '', bcc: '', subject: prefix('Fwd', m.subject), text: sig + quoteOf(m, true) };
    const back = m.direction === 'out' ? m.to.map((p) => p.address) : [m.replyTo ?? m.from.address];
    const others = draft.mode === 'all' ? [...m.to, ...m.cc].map((p) => p.address).filter((a) => a !== from && !back.includes(a)) : [];
    return { from, to: back.join(', '), cc: others.join(', '), bcc: '', subject: prefix('Re', m.subject), text: sig + quoteOf(m, false) };
  }, [draft, me, sendable, defaultFrom]);

  const [f, setF] = useState(initial);
  const [showCc, setShowCc] = useState(!!(initial.cc || initial.bcc));
  const [files, setFiles] = useState<(OutgoingAttachment & { size: number })[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [big, setBig] = useState(false);
  const [track, setTrack] = useState(() => localStorage.getItem(TRACK_KEY) !== 'off');
  const [ask, setAsk] = useState('');
  const [thinking, setThinking] = useState(false);
  const body = useRef<HTMLTextAreaElement>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  // New messages save as you type, so a closed tab loses nothing.
  useEffect(() => {
    if (draft.mode === 'new') localStorage.setItem(DRAFT_KEY, JSON.stringify(f));
  }, [f, draft.mode]);

  useEffect(() => {
    if (draft.mode !== 'new') {
      body.current?.focus();
      body.current?.setSelectionRange(0, 0);
    }
  }, [draft.mode]);

  const attach = async (list: FileList | null) => {
    const added = await Promise.all(
      [...(list ?? [])].map(
        (file) =>
          new Promise<OutgoingAttachment & { size: number }>((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve({ filename: file.name, contentType: file.type || 'application/octet-stream', data: String(r.result), size: file.size });
            r.onerror = () => reject(r.error);
            r.readAsDataURL(file);
          }),
      ),
    );
    setFiles((x) => [...x, ...added]);
  };

  const draftWithAi = async () => {
    setThinking(true);
    setError('');
    try {
      const end = bodyEnd(f.text);
      const { text } = await api.aiDraft({
        instruction: ask,
        current: f.text.slice(0, end),
        replyTo: draft.mode === 'new' ? undefined : draft.source.id,
        subject: f.subject,
      });
      setF((x) => ({ ...x, text: text + x.text.slice(bodyEnd(x.text)) }));
      setAsk('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setThinking(false);
    }
  };

  const discard = () => {
    if (draft.mode === 'new') localStorage.removeItem(DRAFT_KEY);
    onClose();
  };

  const send = async () => {
    setBusy(true);
    setError('');
    try {
      await api.send({
        from: f.from,
        to: split(f.to),
        cc: split(f.cc),
        bcc: split(f.bcc),
        subject: f.subject,
        text: f.text,
        replyTo: draft.mode === 'reply' || draft.mode === 'all' ? draft.source.id : undefined,
        forwardOf: draft.mode === 'forward' ? draft.source.id : undefined,
        track,
        attachments: files.map(({ size: _s, ...a }) => a),
      });
      if (draft.mode === 'new') localStorage.removeItem(DRAFT_KEY);
      onSent();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const total = files.reduce((n, x) => n + x.size, 0);
  const fromChoices = [...new Set([f.from, ...sendable].filter(Boolean))];

  return (
    <div
      role="dialog"
      aria-label="New message"
      className={`fixed z-40 flex flex-col border border-line bg-canvas shadow-2xl max-sm:inset-0 ${
        big ? 'sm:inset-8 lg:inset-x-[12%]' : 'sm:right-6 sm:bottom-0 sm:h-[min(38rem,calc(100dvh-3rem))] sm:w-[36rem]'
      }`}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void send();
        if (e.key === 'Escape') onClose();
      }}
    >
      <header className="flex h-11 shrink-0 items-center gap-1 bg-ink pr-1 pl-4 text-canvas">
        <h2 className="flex-1 truncate text-[0.9rem] font-semibold">{draft.mode === 'new' ? 'New message' : f.subject}</h2>
        <button className="hidden h-8 w-8 place-items-center opacity-80 hover:opacity-100 sm:grid" onClick={() => setBig(!big)} aria-label={big ? 'Smaller' : 'Larger'}>
          {big ? <ArrowsInSimple size="1em" /> : <ArrowsOutSimple size="1em" />}
        </button>
        <button className="grid h-8 w-8 place-items-center opacity-80 hover:opacity-100" onClick={onClose} aria-label="Close (keeps the draft)">
          <X size="1em" />
        </button>
      </header>

      <div className="border-b border-line px-4">
        <Row label="From">
          {catchAll.length ? (
            <>
              <input className="h-10 flex-1 bg-transparent outline-none" list="itsmail-from" value={f.from} onChange={set('from')} />
              <datalist id="itsmail-from">
                {fromChoices.map((a) => (
                  <option key={a} value={a} />
                ))}
              </datalist>
            </>
          ) : (
            <select className="h-10 flex-1 bg-transparent outline-none" value={f.from} onChange={set('from')}>
              {fromChoices.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          )}
        </Row>
        <Row label="To">
          <input className="h-10 flex-1 bg-transparent outline-none" value={f.to} onChange={set('to')} autoFocus={draft.mode === 'new' || draft.mode === 'forward'} type="text" inputMode="email" />
          {!showCc && (
            <button className="text-[0.82rem] text-mute hover:text-ink" onClick={() => setShowCc(true)}>
              Cc Bcc
            </button>
          )}
        </Row>
        {showCc && (
          <>
            <Row label="Cc">
              <input className="h-10 flex-1 bg-transparent outline-none" value={f.cc} onChange={set('cc')} inputMode="email" />
            </Row>
            <Row label="Bcc">
              <input className="h-10 flex-1 bg-transparent outline-none" value={f.bcc} onChange={set('bcc')} inputMode="email" />
            </Row>
          </>
        )}
        <Row label="Subject">
          <input className="h-10 flex-1 bg-transparent font-medium outline-none" value={f.subject} onChange={set('subject')} />
        </Row>
      </div>

      {me.ai && (
        <form
          className="flex items-center gap-2 border-b border-line px-3 py-2"
          onSubmit={(e) => {
            e.preventDefault();
            void draftWithAi();
          }}
        >
          <Sparkle size="1.05em" weight="fill" className="shrink-0 text-accent" aria-hidden />
          <input
            className="h-8 min-w-0 flex-1 bg-transparent text-[0.88rem] outline-none placeholder:text-faint"
            placeholder={bodyEnd(f.text) > 0 && f.text.slice(0, bodyEnd(f.text)).trim() ? 'Tell AI how to change your draft, or leave blank to polish it' : 'Tell AI what to say, e.g. “yes to Tuesday, ask for the brief”'}
            value={ask}
            onChange={(e) => setAsk(e.target.value)}
            aria-label="Instructions for AI"
          />
          <button className="btn btn-line h-8 shrink-0 text-[0.82rem]" disabled={thinking}>
            {thinking ? <CircleNotch size="1em" className="animate-spin" /> : null}
            {thinking ? 'Writing…' : 'Write'}
          </button>
        </form>
      )}

      <textarea ref={body} className="scroll-thin min-h-0 flex-1 resize-none bg-transparent px-4 py-3 text-[0.95rem] leading-relaxed outline-none" value={f.text} onChange={set('text')} aria-label="Message" />

      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2 px-4 pb-2">
          {files.map((x, i) => (
            <li key={i} className="flex items-center gap-2 rounded-[2px] bg-surface py-1 pr-1 pl-2.5 text-[0.82rem]">
              <span className="max-w-[12rem] truncate">{x.filename}</span>
              <span className="text-faint">{size(x.size)}</span>
              <button className="grid h-6 w-6 place-items-center text-faint hover:text-ink" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Remove ${x.filename}`}>
                <X size="0.85em" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {draft.mode === 'forward' && draft.source.attachments.length > 0 && (
        <p className="px-4 pb-2 text-[0.8rem] text-faint">The original’s {draft.source.attachments.length} attachment(s) go along with it.</p>
      )}
      {error && <p role="alert" className="px-4 pb-2 text-[0.85rem] text-bad">{error}</p>}

      <footer className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-2.5">
        <button className="btn btn-solid h-10 px-5" onClick={send} disabled={busy || !f.from} title="Send (Ctrl/Cmd + Enter)">
          <PaperPlaneTilt size="1.05em" weight="bold" /> {busy ? 'Sending…' : 'Send'}
        </button>
        <label className="btn btn-ghost btn-icon h-10 w-10 cursor-pointer" title="Attach files">
          <Paperclip size="1.15em" />
          <input type="file" multiple className="sr-only" onChange={(e) => void attach(e.target.files)} />
        </label>
        <label className="ml-1 flex cursor-pointer items-center gap-1.5 text-[0.82rem] text-mute" title="Count when this message is opened and its links are clicked">
          <input
            type="checkbox"
            className="accent-[var(--ink)]"
            checked={track}
            onChange={(e) => {
              setTrack(e.target.checked);
              localStorage.setItem(TRACK_KEY, e.target.checked ? 'on' : 'off');
            }}
          />
          Track opens
        </label>
        {total > 20 * 1048576 && <span className="text-[0.8rem] text-bad">Attachments are over 20 MB</span>}
        <button className="btn btn-ghost btn-icon ml-auto h-10 w-10" onClick={discard} title="Discard" aria-label="Discard">
          <Trash size="1.1em" />
        </button>
      </footer>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-center gap-3 border-b border-line text-[0.92rem] last:border-b-0">
      <span className="w-14 shrink-0 text-faint">{label}</span>
      {children}
    </label>
  );
}
