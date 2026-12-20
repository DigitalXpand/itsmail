import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Me } from './api';
import { Login, Setup } from './Auth';
import Mail from './Mail';

type Screen = { kind: 'loading' } | { kind: 'setup' } | { kind: 'login' } | { kind: 'mail'; me: Me } | { kind: 'error'; message: string };

export default function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'loading' });

  const load = useCallback(async () => {
    try {
      setScreen({ kind: 'mail', me: await api.me() });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        const { needed } = await api.setupNeeded().catch(() => ({ needed: false }));
        setScreen({ kind: needed ? 'setup' : 'login' });
      } else setScreen({ kind: 'error', message: (err as Error).message });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  switch (screen.kind) {
    case 'loading':
      return <div className="grid h-full place-items-center text-mute">Loading…</div>;
    case 'setup':
      return <Setup onDone={load} />;
    case 'login':
      return <Login onDone={load} />;
    case 'error':
      return (
        <div className="grid h-full place-items-center p-6 text-center">
          <div>
            <p className="text-mute">{screen.message}</p>
            <button className="btn btn-line mt-4" onClick={load}>
              Try again
            </button>
          </div>
        </div>
      );
    case 'mail':
      return <Mail me={screen.me} onSignedOut={() => setScreen({ kind: 'login' })} reloadMe={load} />;
  }
}
