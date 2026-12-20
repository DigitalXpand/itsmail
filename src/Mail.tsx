import {
  Archive,
  ArrowClockwise,
  At,
  ChartBar,
  CaretLeft,
  EnvelopeSimpleOpen,
  GearSix,
  List,
  MagnifyingGlass,
  PaperPlaneTilt,
  PencilSimpleLine,
  SignOut,
  Star,
  Tray,
  Trash,
  WarningOctagon,
  X,
  type Icon,
} from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type Folder, type Me, type Message, type ThreadSummary } from './api';
import Analytics from './Analytics';
import Compose, { type Draft } from './Compose';
import Reader from './Reader';
import Settings from './Settings';
import ThreadList from './ThreadList';

const FOLDERS: { id: Folder; label: string; icon: Icon }[] = [
  { id: 'inbox', label: 'Inbox', icon: Tray },
  { id: 'starred', label: 'Starred', icon: Star },
  { id: 'sent', label: 'Sent', icon: PaperPlaneTilt },
  { id: 'archive', label: 'Archive', icon: Archive },
  { id: 'spam', label: 'Spam', icon: WarningOctagon },
  { id: 'trash', label: 'Trash', icon: Trash },
];

export default function Mail({ me, onSignedOut, reloadMe }: { me: Me; onSignedOut: () => void; reloadMe: () => Promise<void> }) {
  const [folder, setFolder] = useState<Folder>('inbox');
  const [mailbox, setMailbox] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [more, setMore] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [settings, setSettings] = useState(false);
  const [stats, setStats] = useState(false);
  const [menu, setMenu] = useState(false);
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const [error, setError] = useState('');
  const view = useRef({ folder, mailbox, search });
  view.current = { folder, mailbox, search };

  const load = useCallback(async (quiet = false) => {
    const v = view.current;
    if (!quiet) setThreads(null);
    try {
      const { threads: list } = await api.threads({ folder: v.folder, mailbox: v.mailbox, q: v.search });
      // Ignore an answer for a view the user has already left.
      if (view.current !== v && (view.current.folder !== v.folder || view.current.mailbox !== v.mailbox || view.current.search !== v.search)) return;
      setThreads(list);
      setMore(list.length === 50);
      setError('');
    } catch (err) {
      setError((err as Error).message);
      if (!quiet) setThreads([]);
    }
  }, []);

  useEffect(() => {
    setSelected(new Set());
    void load();
  }, [folder, mailbox, search, load]);

  // New mail: look every 20 seconds while the tab is open, and on coming back to it.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      void load(true);
      void reloadMe();
    };
    const timer = window.setInterval(tick, 20_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load, reloadMe]);

  const loadMore = async () => {
    const last = threads?.at(-1);
    if (!last) return;
    const { threads: next } = await api.threads({ folder, mailbox, q: search, before: last.date });
    setThreads([...(threads ?? []), ...next.filter((t) => !threads?.some((x) => x.id === t.id))]);
    setMore(next.length === 50);
  };

  const unread = useMemo(() => {
    const n: Record<string, number> = {};
    for (const c of me.counts) {
      if (mailbox && c.mailbox !== mailbox) continue;
      n[c.folder] = (n[c.folder] ?? 0) + c.unread;
    }
    return n;
  }, [me.counts, mailbox]);
  const unreadByBox = useMemo(() => {
    const n: Record<string, number> = {};
    for (const c of me.counts) if (c.folder === 'inbox') n[c.mailbox] = (n[c.mailbox] ?? 0) + c.unread;
    return n;
  }, [me.counts]);

  const flash = (text: string, undo?: () => void) => {
    setToast({ text, undo });
    window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 6000);
  };

  /** Applies a change to conversations, shows it at once, and offers to undo a move. */
  const act = useCallback(
    async (ids: string[], change: { folder?: string; unread?: boolean; starred?: boolean }, label?: string) => {
      if (!ids.length) return;
      const before = threads;
      if (change.folder) {
        setThreads((t) => t?.filter((x) => !ids.includes(x.id)) ?? t);
        if (openId && ids.includes(openId)) setOpenId(null);
      } else {
        setThreads((t) => t?.map((x) => (ids.includes(x.id) ? { ...x, ...(change.unread !== undefined && { unread: change.unread }), ...(change.starred !== undefined && { starred: change.starred }) } : x)) ?? t);
      }
      setSelected(new Set());
      try {
        await api.update(ids, change);
        if (label) {
          const back = folder === 'starred' ? 'restore' : folder === 'sent' ? 'restore' : folder;
          flash(label, change.folder ? async () => {
            await api.update(ids, { folder: back });
            void load(true);
          } : undefined);
        }
        void reloadMe();
      } catch (err) {
        setThreads(before);
        flash((err as Error).message);
      }
    },
    [threads, openId, folder, load, reloadMe],
  );

  const deleteForever = async (ids: string[]) => {
    await api.destroy(ids);
    setThreads((t) => t?.filter((x) => !ids.includes(x.id)) ?? t);
    setOpenId(null);
    setSelected(new Set());
    flash(ids.length > 1 ? `${ids.length} conversations deleted` : 'Conversation deleted');
    void reloadMe();
  };

  const startReply = (m: Message, mode: 'reply' | 'all' | 'forward') => setDraft({ mode, source: m });

  // Keyboard: c compose, / search, j/k move, e archive, # delete, u back, s star.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
      const list = threads ?? [];
      const i = list.findIndex((x) => x.id === openId);
      if (e.key === 'c') setDraft({ mode: 'new' });
      else if (e.key === '/') {
        e.preventDefault();
        document.getElementById('search')?.focus();
      } else if (e.key === 'j' && list.length) setOpenId(list[Math.min(i + 1, list.length - 1)]!.id);
      else if (e.key === 'k' && list.length) setOpenId(list[Math.max(i - 1, 0)]!.id);
      else if (e.key === 'e' && openId && folder !== 'archive') void act([openId], { folder: 'archive' }, 'Archived');
      else if (e.key === '#' && openId && folder !== 'trash') void act([openId], { folder: 'trash' }, 'Moved to Trash');
      else if (e.key === 'u' || e.key === 'Escape') setOpenId(null);
      else if (e.key === 's' && openId) {
        const th = list.find((x) => x.id === openId);
        if (th) void act([openId], { starred: !th.starred });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [threads, openId, folder, act]);

  const go = (f: Folder, box: string | null = mailbox) => {
    setFolder(f);
    setMailbox(box);
    setSearch('');
    setQuery('');
    setOpenId(null);
    setMenu(false);
    setStats(false);
  };

  const signOut = async () => {
    await api.logout().catch(() => undefined);
    onSignedOut();
  };

  const title = search ? `Results for “${search}”` : FOLDERS.find((f) => f.id === folder)!.label;
  const current = threads?.find((t) => t.id === openId);

  return (
    <div className="flex h-full overflow-hidden">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-30 flex w-[16rem] shrink-0 flex-col border-r border-line bg-surface transition-transform duration-300 lg:static lg:translate-x-0 ${menu ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div className="flex h-14 items-center gap-2.5 px-4">
          <img src="/icon.svg" alt="" className="h-7 w-7" />
          <span className="text-[1.05rem] font-semibold tracking-tight">ItsMail</span>
          <button className="btn btn-ghost btn-icon ml-auto lg:hidden" onClick={() => setMenu(false)} aria-label="Close menu">
            <X size="1.1em" />
          </button>
        </div>
        <div className="px-3">
          <button className="btn btn-solid h-10 w-full" onClick={() => setDraft({ mode: 'new' })}>
            <PencilSimpleLine size="1.1em" weight="bold" /> Compose
          </button>
        </div>
        <nav className="scroll-thin mt-4 flex-1 overflow-y-auto px-2 pb-4" aria-label="Folders">
          {FOLDERS.map((f) => (
            <NavItem key={f.id} icon={f.icon} label={f.label} active={!stats && !search && folder === f.id} count={['inbox', 'spam'].includes(f.id) ? unread[f.id] : undefined} onClick={() => go(f.id)} />
          ))}
          <NavItem
            icon={ChartBar}
            label="Analytics"
            active={stats}
            onClick={() => {
              setStats(true);
              setMenu(false);
            }}
          />
          {me.mailboxes.length > 1 && (
            <>
              <p className="mt-6 mb-1.5 px-3 text-[0.72rem] font-semibold uppercase tracking-[0.08em] text-faint">Addresses</p>
              <NavItem icon={At} label="All addresses" active={mailbox === null} onClick={() => (stats ? setMailbox(null) : go(folder, null))} />
              {me.mailboxes.map((b) => (
                <NavItem key={b.address} icon={At} label={b.address.replace(/^\*@/, 'Everything else @')} active={mailbox === b.address} count={unreadByBox[b.address]} onClick={() => (stats ? setMailbox(b.address) : go(folder, b.address))} />
              ))}
            </>
          )}
        </nav>
        <div className="flex items-center gap-1 border-t border-line p-2">
          <div className="min-w-0 flex-1 px-2">
            <p className="truncate text-[0.88rem] font-medium">{me.user.name}</p>
            <p className="truncate text-[0.78rem] text-faint">{me.user.email}</p>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={() => setSettings(true)} aria-label="Settings" title="Settings">
            <GearSix size="1.15em" />
          </button>
          <button className="btn btn-ghost btn-icon" onClick={signOut} aria-label="Sign out" title="Sign out">
            <SignOut size="1.15em" />
          </button>
        </div>
      </aside>
      {menu && <div className="fixed inset-0 z-20 bg-black/30 lg:hidden" onClick={() => setMenu(false)} />}

      {stats && (
        <section className="flex min-w-0 flex-1 flex-col">
          <Analytics mailbox={mailbox} onBack={() => setStats(false)} />
        </section>
      )}

      {/* Conversation list */}
      <section className={`${stats ? '!hidden' : ''} flex min-w-0 flex-col border-r border-line md:w-[24rem] md:shrink-0 xl:w-[27rem] ${openId ? 'hidden md:flex' : 'flex flex-1 md:flex-none'}`}>
        <header className="flex h-14 shrink-0 items-center gap-2 px-3">
          <button className="btn btn-ghost btn-icon lg:hidden" onClick={() => setMenu(true)} aria-label="Menu">
            <List size="1.15em" />
          </button>
          <form
            className="relative flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              setSearch(query.trim());
              setOpenId(null);
            }}
          >
            <MagnifyingGlass size="1em" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
            <input id="search" className="field h-9 pl-9" placeholder="Search mail" value={query} onChange={(e) => setQuery(e.target.value)} />
            {search && (
              <button type="button" className="absolute top-1/2 right-2 -translate-y-1/2 text-faint hover:text-ink" aria-label="Clear search" onClick={() => { setQuery(''); setSearch(''); }}>
                <X size="0.95em" />
              </button>
            )}
          </form>
          <button className="btn btn-ghost btn-icon" onClick={() => void load()} aria-label="Check for new mail" title="Check for new mail">
            <ArrowClockwise size="1.05em" />
          </button>
        </header>
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line px-3">
          {selected.size ? (
            <>
              <span className="mr-auto text-[0.85rem] text-mute">{selected.size} selected</span>
              <BulkActions folder={folder} ids={[...selected]} act={act} remove={deleteForever} />
              <button className="btn btn-ghost btn-icon h-8 w-8" onClick={() => setSelected(new Set())} aria-label="Clear selection">
                <X size="1em" />
              </button>
            </>
          ) : (
            <>
              <h2 className="truncate text-[0.95rem] font-semibold">{title}</h2>
              {mailbox && <span className="truncate text-[0.82rem] text-faint">· {mailbox.replace(/^\*@/, '@')}</span>}
            </>
          )}
        </div>
        {error && <p className="border-b border-line bg-bad/10 px-4 py-2 text-[0.85rem] text-bad">{error}</p>}
        <ThreadList
          threads={threads}
          openId={openId}
          selected={selected}
          folder={folder}
          showMailbox={!mailbox && me.mailboxes.length > 1}
          onOpen={(t) => {
            setOpenId(t.id);
            if (t.unread) void act([t.id], { unread: false });
          }}
          onToggle={(id) => {
            const s = new Set(selected);
            if (s.has(id)) s.delete(id);
            else s.add(id);
            setSelected(s);
          }}
          onStar={(t) => void act([t.id], { starred: !t.starred })}
          more={more}
          onMore={loadMore}
        />
      </section>

      {/* Reader */}
      <section className={`${stats ? '!hidden' : ''} min-w-0 flex-1 flex-col ${openId ? 'flex' : 'hidden md:flex'}`}>
        {openId ? (
          <Reader
            key={openId}
            id={openId}
            folder={folder}
            starred={current?.starred ?? false}
            onBack={() => setOpenId(null)}
            act={(change, label) => act([openId], change, label)}
            onDelete={() => deleteForever([openId])}
            onReply={startReply}
            backIcon={CaretLeft}
          />
        ) : (
          <div className="grid flex-1 place-items-center text-center text-faint">
            <div>
              <EnvelopeSimpleOpen size="2.6em" weight="thin" className="mx-auto" />
              <p className="mt-3">Pick a conversation to read it.</p>
              <p className="mt-1 text-[0.82rem]">Press c to write, / to search, j and k to move.</p>
            </div>
          </div>
        )}
      </section>

      {!draft && !openId && (
        <button className="btn btn-solid fixed right-5 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-20 h-14 w-14 shadow-lg lg:hidden" onClick={() => setDraft({ mode: 'new' })} aria-label="Compose">
          <PencilSimpleLine size="1.3em" weight="bold" />
        </button>
      )}
      {draft && (
        <Compose
          me={me}
          draft={draft}
          defaultFrom={mailbox && !mailbox.startsWith('*@') ? mailbox : undefined}
          onClose={() => setDraft(null)}
          onSent={() => {
            setDraft(null);
            flash('Sent');
            void load(true);
          }}
        />
      )}
      {settings && <Settings me={me} onClose={() => setSettings(false)} onChanged={reloadMe} />}

      {toast && (
        <div role="status" className="fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-4 rounded-[2px] bg-ink px-4 py-3 text-[0.9rem] text-canvas shadow-lg">
          {toast.text}
          {toast.undo && (
            <button
              className="font-semibold underline underline-offset-4"
              onClick={() => {
                toast.undo?.();
                setToast(null);
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function NavItem({ icon: I, label, active, count, onClick }: { icon: Icon; label: string; active: boolean; count?: number; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-current={active || undefined}
      className={`flex h-9 w-full items-center gap-3 rounded-[2px] px-3 text-left text-[0.9rem] transition-colors ${active ? 'bg-raised font-semibold text-ink' : 'text-mute hover:bg-raised/60 hover:text-ink'}`}
    >
      <I size="1.1em" weight={active ? 'fill' : 'regular'} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {!!count && <span className="text-[0.78rem] font-semibold text-ink tabular-nums">{count}</span>}
    </button>
  );
}

function BulkActions({ folder, ids, act, remove }: { folder: Folder; ids: string[]; act: (ids: string[], c: { folder?: string; unread?: boolean }, label?: string) => Promise<void>; remove: (ids: string[]) => Promise<void> }) {
  const n = ids.length;
  const label = (what: string) => `${n} ${n > 1 ? 'conversations' : 'conversation'} ${what}`;
  return (
    <>
      {folder !== 'archive' && folder !== 'trash' && (
        <button className="btn btn-ghost btn-icon h-8 w-8" title="Archive" aria-label="Archive" onClick={() => act(ids, { folder: 'archive' }, label('archived'))}>
          <Archive size="1.05em" />
        </button>
      )}
      {folder === 'trash' || folder === 'spam' ? (
        <>
          <button className="btn btn-ghost h-8 text-[0.82rem]" onClick={() => act(ids, { folder: 'restore' }, label('restored'))}>
            Restore
          </button>
          <button className="btn btn-bad h-8 text-[0.82rem]" onClick={() => remove(ids)}>
            Delete forever
          </button>
        </>
      ) : (
        <button className="btn btn-ghost btn-icon h-8 w-8" title="Delete" aria-label="Delete" onClick={() => act(ids, { folder: 'trash' }, label('moved to Trash'))}>
          <Trash size="1.05em" />
        </button>
      )}
      <button className="btn btn-ghost btn-icon h-8 w-8" title="Mark read" aria-label="Mark read" onClick={() => act(ids, { unread: false })}>
        <EnvelopeSimpleOpen size="1.05em" />
      </button>
    </>
  );
}
