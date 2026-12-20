import { X } from '@phosphor-icons/react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, type Me } from './api';

type Tab = 'profile' | 'addresses' | 'people' | 'connect';

export default function Settings({ me, onClose, onChanged }: { me: Me; onClose: () => void; onChanged: () => Promise<void> }) {
  const admin = me.user.role === 'admin';
  const [tab, setTab] = useState<Tab>('profile');
  const tabs: [Tab, string][] = [['profile', 'Profile'], ...(admin ? ([['addresses', 'Addresses'], ['people', 'People'], ['connect', 'Connect your domain']] as [Tab, string][]) : [])];

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-0 sm:p-6" onClick={onClose}>
      <div role="dialog" aria-label="Settings" className="flex h-full w-full max-w-[46rem] flex-col bg-canvas shadow-2xl sm:h-[min(40rem,100%)]" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <header className="flex h-14 shrink-0 items-center border-b border-line px-5">
          <h2 className="text-[1.05rem] font-semibold">Settings</h2>
          <button className="btn btn-ghost btn-icon ml-auto" onClick={onClose} aria-label="Close">
            <X size="1.1em" />
          </button>
        </header>
        <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-line px-3" aria-label="Settings sections">
          {tabs.map(([id, label]) => (
            <button key={id} onClick={() => setTab(id)} className={`h-11 shrink-0 border-b-2 px-3 text-[0.9rem] ${tab === id ? 'border-ink font-semibold' : 'border-transparent text-mute hover:text-ink'}`}>
              {label}
            </button>
          ))}
        </nav>
        <div className="scroll-thin flex-1 overflow-y-auto p-5">
          {tab === 'profile' && <Profile me={me} onChanged={onChanged} />}
          {tab === 'addresses' && <Addresses onChanged={onChanged} />}
          {tab === 'people' && <People me={me} />}
          {tab === 'connect' && <Connect me={me} />}
        </div>
      </div>
    </div>
  );
}

function useSave() {
  const [state, setState] = useState<{ busy: boolean; note: string; error: string }>({ busy: false, note: '', error: '' });
  const run = async (fn: () => Promise<unknown>, note: string) => {
    setState({ busy: true, note: '', error: '' });
    try {
      await fn();
      setState({ busy: false, note, error: '' });
      return true;
    } catch (err) {
      setState({ busy: false, note: '', error: (err as Error).message });
      return false;
    }
  };
  const status = (state.note || state.error) && <p role="status" className={`mt-3 text-[0.88rem] ${state.error ? 'text-bad' : 'text-mute'}`}>{state.error || state.note}</p>;
  return { ...state, run, status };
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="mb-4 block">
      <span className="mb-1.5 block text-[0.85rem] font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[0.8rem] text-faint">{hint}</span>}
    </label>
  );
}

function Profile({ me, onChanged }: { me: Me; onChanged: () => Promise<void> }) {
  const [name, setName] = useState(me.user.name);
  const [signature, setSignature] = useState(me.user.signature);
  const [pw, setPw] = useState({ current: '', next: '' });
  const profile = useSave();
  const password = useSave();

  return (
    <>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void profile.run(async () => {
            await api.updateMe({ name, signature });
            await onChanged();
          }, 'Saved.');
        }}
      >
        <Field label="Your name" hint="Shown to people you write to.">
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Signature" hint="Added to the end of every new message and reply.">
          <textarea className="field" rows={4} value={signature} onChange={(e) => setSignature(e.target.value)} />
        </Field>
        <button className="btn btn-solid" disabled={profile.busy}>
          Save
        </button>
        {profile.status}
      </form>

      <form
        className="mt-10 border-t border-line pt-6"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void password.run(() => api.updateMe({ password: pw.next, currentPassword: pw.current }), 'Password changed. Your other devices are signed out.').then((ok) => ok && setPw({ current: '', next: '' }));
        }}
      >
        <h3 className="mb-4 font-semibold">Change password</h3>
        <Field label="Current password">
          <input className="field" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
        </Field>
        <Field label="New password" hint="10 characters or more.">
          <input className="field" type="password" autoComplete="new-password" minLength={10} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
        </Field>
        <button className="btn btn-line" disabled={password.busy || !pw.current || pw.next.length < 10}>
          Change password
        </button>
        {password.status}
      </form>
    </>
  );
}

type AddressRow = { address: string; name: string; members: string[] };
type UserRow = { id: string; email: string; name: string; role: string };

function useAdminData() {
  const [addresses, setAddresses] = useState<AddressRow[] | null>(null);
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const reload = useCallback(async () => {
    const [a, u] = await Promise.all([api.addresses(), api.users()]);
    setAddresses(a.addresses);
    setUsers(u.users);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { addresses, users, reload };
}

function Addresses({ onChanged }: { onChanged: () => Promise<void> }) {
  const { addresses, users, reload } = useAdminData();
  const [form, setForm] = useState({ address: '', name: '' });
  const save = useSave();

  if (!addresses || !users) return <p className="text-faint">Loading…</p>;

  const toggle = (a: AddressRow, userId: string) => {
    const members = a.members.includes(userId) ? a.members.filter((m) => m !== userId) : [...a.members, userId];
    void save.run(async () => {
      await api.updateAddress(a.address, { members });
      await reload();
    }, 'Saved.');
  };

  return (
    <>
      <p className="mb-5 text-[0.9rem] text-mute">
        Each address here receives mail. Use <code className="rounded-[2px] bg-surface px-1">*@yourdomain.com</code> to catch everything else at a domain. Admins see every address; others see the ones they are ticked for.
      </p>
      <ul className="divide-y divide-line border-y border-line">
        {addresses.map((a) => (
          <li key={a.address} className="py-3">
            <div className="flex items-center gap-3">
              <p className="min-w-0 flex-1 truncate font-medium">{a.address.replace(/^\*@/, 'Everything else @')}</p>
              <input
                className="field h-8 w-40 text-[0.85rem]"
                placeholder="Sender name"
                defaultValue={a.name}
                onBlur={(e) => e.target.value !== a.name && void save.run(() => api.updateAddress(a.address, { name: e.target.value }), 'Saved.')}
                aria-label={`Name shown when sending from ${a.address}`}
              />
              <button
                className="btn btn-ghost h-8 text-[0.82rem]"
                onClick={() =>
                  void save.run(async () => {
                    await api.removeAddress(a.address);
                    await reload();
                    await onChanged();
                  }, 'Removed.')
                }
              >
                Remove
              </button>
            </div>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              {users.map((u) => (
                <label key={u.id} className="flex items-center gap-1.5 text-[0.84rem] text-mute">
                  <input type="checkbox" className="accent-[var(--ink)]" checked={u.role === 'admin' || a.members.includes(u.id)} disabled={u.role === 'admin'} onChange={() => toggle(a, u.id)} />
                  {u.name}
                </label>
              ))}
            </div>
          </li>
        ))}
      </ul>
      <form
        className="mt-6 flex flex-wrap items-end gap-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void save.run(async () => {
            await api.addAddress({ ...form, members: [] });
            setForm({ address: '', name: '' });
            await reload();
            await onChanged();
          }, 'Added. Route it to ItsMail in Cloudflare Email Routing (see Connect your domain).');
        }}
      >
        <Field label="New address">
          <input className="field w-64" placeholder="info@example.com" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
        </Field>
        <Field label="Sender name">
          <input className="field w-44" placeholder="Example Support" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <button className="btn btn-solid mb-4 h-10" disabled={save.busy || !form.address}>
          Add
        </button>
      </form>
      {save.status}
    </>
  );
}

function People({ me }: { me: Me }) {
  const { addresses, users, reload } = useAdminData();
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'member' });
  const save = useSave();
  if (!users || !addresses) return <p className="text-faint">Loading…</p>;

  return (
    <>
      <ul className="divide-y divide-line border-y border-line">
        {users.map((u) => (
          <li key={u.id} className="flex items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{u.name}</p>
              <p className="truncate text-[0.84rem] text-faint">{u.email}</p>
            </div>
            <select
              className="field h-8 w-28 text-[0.85rem]"
              value={u.role}
              disabled={u.id === me.user.id}
              onChange={(e) =>
                void save.run(async () => {
                  await api.updateUser(u.id, { role: e.target.value });
                  await reload();
                }, 'Saved.')
              }
              aria-label={`Role for ${u.name}`}
            >
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
            {u.id !== me.user.id && (
              <button
                className="btn btn-ghost h-8 text-[0.82rem]"
                onClick={() =>
                  void save.run(async () => {
                    await api.removeUser(u.id);
                    await reload();
                  }, `${u.name} removed.`)
                }
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      <form
        className="mt-6"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void save.run(async () => {
            await api.addUser({ ...form, addresses: [] });
            setForm({ name: '', email: '', password: '', role: 'member' });
            await reload();
          }, 'Added. Tick their addresses under Addresses, and give them their password.');
        }}
      >
        <h3 className="mb-4 font-semibold">Add a person</h3>
        <div className="grid gap-x-3 sm:grid-cols-2">
          <Field label="Name">
            <input className="field" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Sign-in email">
            <input className="field" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field label="First password" hint="10+ characters. They can change it in Profile.">
            <input className="field" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </Field>
          <Field label="Role">
            <select className="field" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="member">Member: sees the addresses you tick</option>
              <option value="admin">Admin: sees everything, manages settings</option>
            </select>
          </Field>
        </div>
        <button className="btn btn-solid" disabled={save.busy || !form.name || !form.email || form.password.length < 10}>
          Add person
        </button>
      </form>
      {save.status}
    </>
  );
}

function Connect({ me }: { me: Me }) {
  const domains = [...new Set(me.mailboxes.map((b) => b.address.split('@')[1]))];
  const host = location.host;
  return (
    <div className="space-y-6 text-[0.92rem] leading-relaxed">
      <section>
        <h3 className="font-semibold">1. Receive: Cloudflare Email Routing</h3>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-mute">
          <li>In Cloudflare, open your domain{domains.length ? ` (${domains.join(', ')})` : ''} → Email → Email Routing, and turn it on. Cloudflare adds its MX and SPF records.</li>
          <li>Under Routing rules, add each address and choose “Send to a Worker” → <b className="text-ink">itsmail</b>. Or set the Catch-all to the Worker, so every address arrives.</li>
          <li>Add the same addresses here under Addresses, and tick who should see them.</li>
        </ol>
      </section>
      <section>
        <h3 className="font-semibold">2. Send: {me.provider === 'resend' ? 'Resend' : me.provider}</h3>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-mute">
          <li>In Resend, add your domain and add the DNS records it shows (DKIM, and its SPF include).</li>
          <li>
            Create an API key that can send, and save it on the Worker: <code className="rounded-[2px] bg-surface px-1">npx wrangler secret put RESEND_API_KEY</code>.
          </li>
          <li>Keep one SPF record per domain that includes both Cloudflare and Resend.</li>
        </ol>
      </section>
      <section>
        <h3 className="font-semibold">3. Phone and other apps</h3>
        <p className="mt-2 text-mute">
          Open <b className="text-ink">{host}</b> on your phone and add it to the home screen. Apps can use the same API: sign in with <code className="rounded-[2px] bg-surface px-1">POST /api/auth/login</code> and{' '}
          <code className="rounded-[2px] bg-surface px-1">{'{"app": true}'}</code> to get a token for the <code className="rounded-[2px] bg-surface px-1">Authorization: Bearer</code> header.
        </p>
      </section>
    </div>
  );
}
