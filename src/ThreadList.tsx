import { Paperclip, Star } from '@phosphor-icons/react';
import type { Folder, ThreadSummary } from './api';
import { shortDate, who } from './format';

export default function ThreadList({
  threads,
  openId,
  selected,
  folder,
  showMailbox,
  onOpen,
  onToggle,
  onStar,
  more,
  onMore,
}: {
  threads: ThreadSummary[] | null;
  openId: string | null;
  selected: Set<string>;
  folder: Folder;
  showMailbox: boolean;
  onOpen: (t: ThreadSummary) => void;
  onToggle: (id: string) => void;
  onStar: (t: ThreadSummary) => void;
  more: boolean;
  onMore: () => void;
}) {
  if (!threads) {
    return (
      <div className="flex-1 space-y-px overflow-hidden" aria-busy="true">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="px-4 py-3.5">
            <div className="h-3 w-1/3 animate-pulse rounded-[2px] bg-raised" />
            <div className="mt-2.5 h-3 w-4/5 animate-pulse rounded-[2px] bg-raised" />
            <div className="mt-2 h-3 w-3/5 animate-pulse rounded-[2px] bg-surface" />
          </div>
        ))}
      </div>
    );
  }
  if (!threads.length) {
    return <p className="flex-1 px-6 py-16 text-center text-faint">{folder === 'inbox' ? 'All caught up. Nothing new here.' : 'Nothing here.'}</p>;
  }

  return (
    <ul className="scroll-thin flex-1 overflow-y-auto" role="list">
      {threads.map((t) => {
        const people = t.direction === 'out' && !t.senders.length ? `To: ${t.to.map(who).join(', ')}` : t.senders.join(', ') || who(t.from);
        const open = t.id === openId;
        const checked = selected.has(t.id);
        return (
          <li key={t.id} className="relative">
            <div
              role="button"
              tabIndex={0}
              onClick={() => onOpen(t)}
              onKeyDown={(e) => e.key === 'Enter' && onOpen(t)}
              className={`group flex cursor-pointer gap-3 border-b border-line px-4 py-3 transition-colors ${open ? 'bg-raised' : checked ? 'bg-surface' : 'hover:bg-surface'}`}
            >
              <div className="flex w-4 shrink-0 flex-col items-center pt-1.5">
                <input
                  type="checkbox"
                  checked={checked}
                  aria-label="Select"
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => onToggle(t.id)}
                  className={`h-3.5 w-3.5 accent-[var(--ink)] ${checked || selected.size ? '' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
                />
                {t.unread && !checked && !selected.size && <span className="mt-[-0.55rem] h-2 w-2 rounded-full bg-accent group-hover:opacity-0" aria-label="Unread" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <p className={`min-w-0 flex-1 truncate text-[0.92rem] ${t.unread ? 'font-semibold text-ink' : 'text-ink/85'}`}>
                    {people}
                    {t.count > 1 && <span className="ml-1.5 text-[0.78rem] font-normal text-faint">{t.count}</span>}
                  </p>
                  <time className={`shrink-0 text-[0.78rem] tabular-nums ${t.unread ? 'font-semibold text-ink' : 'text-faint'}`}>{shortDate(t.date)}</time>
                </div>
                <p className={`mt-0.5 truncate text-[0.88rem] ${t.unread ? 'font-medium text-ink' : 'text-ink/80'}`}>{t.subject || '(no subject)'}</p>
                <div className="mt-0.5 flex items-center gap-2">
                  <p className="min-w-0 flex-1 truncate text-[0.84rem] text-faint">{t.snippet}</p>
                  {t.attachments && <Paperclip size="0.95em" className="shrink-0 text-faint" aria-label="Has attachments" />}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onStar(t);
                    }}
                    aria-label={t.starred ? 'Unstar' : 'Star'}
                    className={`shrink-0 ${t.starred ? 'text-amber-500' : 'text-faint opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
                  >
                    <Star size="1em" weight={t.starred ? 'fill' : 'regular'} />
                  </button>
                </div>
                {showMailbox && <p className="mt-1 truncate text-[0.74rem] text-faint">{t.mailbox.replace(/^\*@/, '@')}</p>}
              </div>
            </div>
          </li>
        );
      })}
      {more && (
        <li className="p-4 text-center">
          <button className="btn btn-line" onClick={onMore}>
            Load older
          </button>
        </li>
      )}
    </ul>
  );
}
