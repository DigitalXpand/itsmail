import {
  Archive,
  ArrowBendDoubleUpLeft,
  ArrowBendUpLeft,
  ArrowBendUpRight,
  DownloadSimple,
  EnvelopeSimple,
  FileText,
  Star,
  Trash,
  Tray,
  WarningOctagon,
  type Icon,
} from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { api, type Folder, type Message, type Thread } from './api';
import { initials, longDate, shortDate, size, tone, who } from './format';

export default function Reader({
  id,
  folder,
  starred,
  onBack,
  act,
  onDelete,
  onReply,
  backIcon: Back,
}: {
  id: string;
  folder: Folder;
  starred: boolean;
  onBack: () => void;
  act: (change: { folder?: string; unread?: boolean; starred?: boolean }, label?: string) => Promise<void>;
  onDelete: () => void;
  onReply: (m: Message, mode: 'reply' | 'all' | 'forward') => void;
  backIcon: Icon;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());

  useEffect(() => {
    api.thread(id).then(
      (t) => {
        setThread(t);
        // Open the newest message, and any unread ones.
        setOpen(new Set([t.messages.at(-1)!.id, ...t.messages.filter((m) => m.unread).map((m) => m.id)]));
      },
      (err: Error) => setError(err.message),
    );
  }, [id]);

  const last = thread?.messages.at(-1);
  const inTrash = folder === 'trash' || folder === 'spam';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-3">
        <button className="btn btn-ghost btn-icon md:hidden" onClick={onBack} aria-label="Back">
          <Back size="1.1em" />
        </button>
        {!inTrash && folder !== 'archive' && <Tool icon={Archive} label="Archive (e)" onClick={() => act({ folder: 'archive' }, 'Archived')} />}
        {folder === 'archive' && <Tool icon={Tray} label="Move to Inbox" onClick={() => act({ folder: 'inbox' }, 'Moved to Inbox')} />}
        {inTrash ? (
          <>
            <button className="btn btn-ghost h-9 text-[0.85rem]" onClick={() => act({ folder: 'restore' }, 'Restored')}>
              {folder === 'spam' ? 'Not spam' : 'Restore'}
            </button>
            <button className="btn btn-bad h-9 text-[0.85rem]" onClick={onDelete}>
              Delete forever
            </button>
          </>
        ) : (
          <>
            <Tool icon={Trash} label="Delete (#)" onClick={() => act({ folder: 'trash' }, 'Moved to Trash')} />
            <Tool icon={WarningOctagon} label="Spam" onClick={() => act({ folder: 'spam' }, 'Marked as spam')} />
          </>
        )}
        <Tool icon={EnvelopeSimple} label="Mark unread" onClick={() => act({ unread: true }).then(onBack)} />
        <Tool icon={Star} label={starred ? 'Unstar (s)' : 'Star (s)'} filled={starred} onClick={() => act({ starred: !starred })} />
        <div className="ml-auto flex gap-1">
          {last && (
            <>
              <button className="btn btn-line h-9 text-[0.85rem]" onClick={() => onReply(last, 'reply')}>
                <ArrowBendUpLeft size="1.05em" /> <span className="hidden sm:inline">Reply</span>
              </button>
              <button className="btn btn-ghost btn-icon" onClick={() => onReply(last, 'forward')} title="Forward" aria-label="Forward">
                <ArrowBendUpRight size="1.05em" />
              </button>
            </>
          )}
        </div>
      </header>

      <div className="scroll-thin flex-1 overflow-y-auto">
        {error && <p className="p-6 text-bad">{error}</p>}
        {!thread && !error && <p className="p-6 text-faint">Opening…</p>}
        {thread && (
          <article className="mx-auto max-w-[52rem] px-4 pt-6 pb-16 sm:px-8">
            <h1 className="text-[1.35rem] leading-snug font-semibold tracking-tight">{thread.subject || '(no subject)'}</h1>
            <div className="mt-6 space-y-3">
              {thread.messages.map((m) => (
                <MessageCard
                  key={m.id}
                  m={m}
                  open={open.has(m.id)}
                  onToggle={() => {
                    const s = new Set(open);
                    if (s.has(m.id)) s.delete(m.id);
                    else s.add(m.id);
                    setOpen(s);
                  }}
                  onReply={(mode) => onReply(m, mode)}
                />
              ))}
            </div>
          </article>
        )}
      </div>
    </div>
  );
}

function Tool({ icon: I, label, onClick, filled }: { icon: Icon; label: string; onClick: () => void; filled?: boolean }) {
  return (
    <button className="btn btn-ghost btn-icon" onClick={onClick} title={label} aria-label={label}>
      <I size="1.1em" weight={filled ? 'fill' : 'regular'} className={filled ? 'text-amber-500' : ''} />
    </button>
  );
}

function MessageCard({ m, open, onToggle, onReply }: { m: Message; open: boolean; onToggle: () => void; onReply: (mode: 'reply' | 'all' | 'forward') => void }) {
  const name = who(m.from);
  return (
    <div className="rounded-[2px] border border-line bg-canvas">
      <button onClick={onToggle} className="flex w-full items-start gap-3 px-4 py-3.5 text-left" aria-expanded={open}>
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[0.78rem] font-semibold text-white" style={{ background: tone(m.from.address) }} aria-hidden>
          {initials(name)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate font-semibold">{name}</span>
            {m.from.name && <span className="hidden truncate text-[0.82rem] text-faint sm:inline">{m.from.address}</span>}
            <time className="ml-auto shrink-0 text-[0.8rem] text-faint">{longDate(m.date)}</time>
          </span>
          <span className="mt-0.5 block truncate text-[0.84rem] text-mute">
            {open ? (
              <>
                to {[...m.to, ...m.cc].map(who).join(', ') || m.recipient}
                {m.direction === 'in' && m.recipient && <span className="text-faint"> · via {m.recipient}</span>}
              </>
            ) : (
              m.text.slice(0, 160)
            )}
          </span>
        </span>
      </button>
      {open && (
        <div className="px-4 pb-4 sm:pl-16">
          {m.tracking && (
            <p className="mb-3 inline-flex items-center gap-2 rounded-[2px] bg-surface px-2.5 py-1 text-[0.8rem] text-mute" title="Opens count when the mail app loads images. Apple Mail loads them for privacy, so an open there may not be a person reading.">
              <span className={`h-1.5 w-1.5 rounded-full ${m.tracking.opens ? 'bg-emerald-500' : 'bg-faint'}`} />
              {m.tracking.opens
                ? `Opened ${m.tracking.opens}× · last ${shortDate(m.tracking.lastOpen!)}`
                : 'Not opened yet'}
              {m.tracking.clicks > 0 && ` · ${m.tracking.clicks} link click${m.tracking.clicks > 1 ? 's' : ''}`}
            </p>
          )}
          {m.hasHtml ? <HtmlBody id={m.id} /> : <TextBody text={m.text} />}
          {m.attachments.length > 0 && (
            <ul className="mt-4 flex flex-wrap gap-2">
              {m.attachments.map((a) => (
                <li key={a.id}>
                  <a href={`/api/attachments/${a.id}`} className="btn btn-line h-auto max-w-[16rem] justify-start py-2 text-left" download={a.filename}>
                    <FileText size="1.3em" className="shrink-0" />
                    <span className="min-w-0">
                      <span className="block truncate text-[0.85rem]">{a.filename}</span>
                      <span className="block text-[0.75rem] opacity-70">{size(a.size)}</span>
                    </span>
                    <DownloadSimple size="1em" className="ml-1 shrink-0" />
                  </a>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            <button className="btn btn-line h-8 text-[0.82rem]" onClick={() => onReply('reply')}>
              <ArrowBendUpLeft size="1em" /> Reply
            </button>
            {m.to.length + m.cc.length > 1 && (
              <button className="btn btn-line h-8 text-[0.82rem]" onClick={() => onReply('all')}>
                <ArrowBendDoubleUpLeft size="1em" /> Reply all
              </button>
            )}
            <button className="btn btn-line h-8 text-[0.82rem]" onClick={() => onReply('forward')}>
              <ArrowBendUpRight size="1em" /> Forward
            </button>
            <a href={`/api/messages/${m.id}/raw`} className="btn btn-ghost h-8 text-[0.82rem]" title="Download the original (.eml)">
              Original
            </a>
          </div>
        </div>
      )}
    </div>
  );
}

const linkify = (text: string) =>
  text.split(/(https?:\/\/[^\s<>()]+)/g).map((part, i) =>
    i % 2 ? (
      <a key={i} href={part} target="_blank" rel="noreferrer noopener" className="text-accent underline underline-offset-2">
        {part}
      </a>
    ) : (
      part
    ),
  );

function TextBody({ text }: { text: string }) {
  // Quoted history ("> …" and "On … wrote:") folds away.
  const cut = text.search(/\n(On .{5,200} wrote:|-{2,} ?Original Message|>)/);
  const [full, setFull] = useState(false);
  const shown = full || cut < 0 ? text : text.slice(0, cut);
  return (
    <div className="text-[0.95rem] leading-relaxed break-words whitespace-pre-wrap">
      {linkify(shown.trimEnd())}
      {cut >= 0 && (
        <button className="mt-2 block rounded-[2px] bg-raised px-2 text-mute" onClick={() => setFull(!full)} title="Show quoted text">
          •••
        </button>
      )}
    </div>
  );
}

/**
 * Strips what could act on its own inside a message: scripts, forms, frames,
 * refresh and base tags, event handlers and script links. Parsing with
 * DOMParser runs nothing. The frame's sandbox and CSP are the second line.
 */
function clean(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, noscript, meta, base, link, iframe, frame, frameset, object, embed, applet, form, input, button, textarea, select, svg script').forEach((el) => el.remove());
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') el.removeAttribute(attr.name);
      else if (['href', 'src', 'action', 'xlink:href', 'background'].includes(name) && /^(javascript|vbscript|data:text)/.test(value)) el.removeAttribute(attr.name);
    }
  });
  doc.querySelectorAll('a[href]').forEach((a) => a.setAttribute('rel', 'noopener noreferrer'));
  return (doc.head.querySelectorAll('style').length ? [...doc.head.querySelectorAll('style')].map((s) => s.outerHTML).join('') : '') + doc.body.innerHTML;
}

/**
 * HTML mail in a sandboxed frame: no scripts, links open in a new tab, and
 * remote images (which tell the sender you opened it) wait until you ask.
 */
function HtmlBody({ id }: { id: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [remote, setRemote] = useState(false);
  const [height, setHeight] = useState(120);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    api.html(id).then(
      (r) => setHtml(r.html),
      () => setHtml('<p>This message could not be shown.</p>'),
    );
  }, [id]);

  const hasRemote = !!html && /<img[^>]+src=["']?https?:/i.test(html);
  const safe = html ? clean(html) : '';
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches && document.documentElement.dataset.theme !== 'light';
  const csp = `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data: ${location.origin}${remote ? ' https: http:' : ''};`;
  const doc = html
    ? `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>html,body{margin:0;padding:0;background:transparent;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;line-height:1.5;color:#111;word-wrap:break-word}img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:2px solid #ddd;color:#555}</style></head><body>${safe}</body></html>`
    : '';

  const measure = () => {
    const d = frame.current?.contentDocument;
    if (d?.documentElement) setHeight(Math.min(Math.max(d.documentElement.scrollHeight, 60), 40_000));
  };

  if (html === null) return <p className="text-faint">Loading…</p>;
  return (
    <div>
      {hasRemote && !remote && (
        <p className="mb-3 flex items-center justify-between gap-3 rounded-[2px] bg-surface px-3 py-2 text-[0.84rem] text-mute">
          Images from the web are hidden, so the sender cannot see you opened this.
          <button className="btn btn-line h-7 shrink-0 text-[0.8rem]" onClick={() => setRemote(true)}>
            Show images
          </button>
        </p>
      )}
      <div className={dark ? 'rounded-[2px] bg-white p-3' : ''}>
        <iframe
          ref={frame}
          title="Message"
          srcDoc={doc}
          sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          onLoad={() => {
            measure();
            const d = frame.current?.contentDocument;
            if (d?.body) new ResizeObserver(measure).observe(d.body);
            d?.querySelectorAll('img').forEach((img) => img.addEventListener('load', measure));
          }}
          style={{ height }}
          className="block w-full border-0"
        />
      </div>
    </div>
  );
}
