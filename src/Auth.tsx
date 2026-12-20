import { EnvelopeSimple } from '@phosphor-icons/react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api } from './api';

function Frame({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <main className="grid min-h-full place-items-center px-5 py-16">
      <div className="w-full max-w-[22rem]">
        <div className="grid h-10 w-10 place-items-center rounded-[10px] bg-ink text-canvas">
          <EnvelopeSimple size="1.35em" weight="bold" />
        </div>
        <h1 className="mt-7 text-[1.6rem] font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-mute">{lead}</p>
        {children}
      </div>
    </main>
  );
}

function Label({ children, text }: { children: ReactNode; text: string }) {
  return (
    <label className="mt-4 block">
      <span className="mb-1.5 block text-[0.85rem] font-medium">{text}</span>
      {children}
    </label>
  );
}

export function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.login(email, password);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Frame title="Sign in" lead="to your ItsMail inbox.">
      <form onSubmit={submit} className="mt-6">
        <Label text="Email">
          <input className="field" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </Label>
        <Label text="Password">
          <input className="field" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Label>
        {error && <p role="alert" className="mt-4 text-[0.9rem] text-bad">{error}</p>}
        <button type="submit" className="btn btn-solid mt-6 h-11 w-full" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </Frame>
  );
}

export function Setup({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ token: '', name: '', email: '', password: '', addresses: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.setup({ ...f, addresses: f.addresses.split(/[\s,]+/).filter(Boolean) });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Frame title="Set up ItsMail" lead="Create the admin account. You can add people and addresses after.">
      <form onSubmit={submit} className="mt-6">
        <Label text="Setup token (the SETUP_TOKEN secret)">
          <input className="field" type="password" required value={f.token} onChange={set('token')} autoFocus />
        </Label>
        <Label text="Your name">
          <input className="field" required value={f.name} onChange={set('name')} autoComplete="name" />
        </Label>
        <Label text="Your sign-in email">
          <input className="field" type="email" required value={f.email} onChange={set('email')} autoComplete="username" />
        </Label>
        <Label text="Password (10+ characters)">
          <input className="field" type="password" required minLength={10} value={f.password} onChange={set('password')} autoComplete="new-password" />
        </Label>
        <Label text="Addresses to receive (comma separated)">
          <input className="field" placeholder="hello@example.com, *@example.com" value={f.addresses} onChange={set('addresses')} />
        </Label>
        {error && <p role="alert" className="mt-4 text-[0.9rem] text-bad">{error}</p>}
        <button type="submit" className="btn btn-solid mt-6 h-11 w-full" disabled={busy}>
          {busy ? 'Setting up…' : 'Create admin account'}
        </button>
      </form>
    </Frame>
  );
}
