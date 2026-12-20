import { CaretLeft } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { api, type Analytics as Data } from './api';

const RANGES = [7, 30, 90];

const duration = (ms: number) => {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m} min`;
  const h = m / 60;
  return h < 48 ? `${h.toFixed(h < 10 ? 1 : 0)} h` : `${Math.round(h / 24)} days`;
};
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–');

export default function Analytics({ mailbox, onBack }: { mailbox: string | null; onBack: () => void }) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setData(null);
    api.analytics(days, mailbox).then(setData, (e: Error) => setError(e.message));
  }, [days, mailbox]);

  return (
    <div className="scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-4">
        <button className="btn btn-ghost btn-icon md:hidden" onClick={onBack} aria-label="Back">
          <CaretLeft size="1.1em" />
        </button>
        <h2 className="text-[1rem] font-semibold">Analytics</h2>
        {mailbox && <span className="truncate text-[0.85rem] text-faint">· {mailbox.replace(/^\*@/, '@')}</span>}
        <div className="ml-auto flex gap-1" role="group" aria-label="Period">
          {RANGES.map((d) => (
            <button key={d} className={`btn h-8 px-3 text-[0.82rem] ${d === days ? 'btn-solid' : 'btn-ghost'}`} onClick={() => setDays(d)} aria-pressed={d === days}>
              {d} days
            </button>
          ))}
        </div>
      </header>
      {error && <p className="p-6 text-bad">{error}</p>}
      {!data && !error && <p className="p-6 text-faint">Counting…</p>}
      {data && <Body data={data} />}
    </div>
  );
}

function Body({ data }: { data: Data }) {
  const series = useMemo(() => {
    const byDay = new Map<string, { in: number; out: number }>();
    const today = new Date();
    for (let i = data.days - 1; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 86400_000);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      byDay.set(key, { in: 0, out: 0 });
    }
    for (const row of data.daily) {
      const v = byDay.get(row.day);
      if (v) v[row.direction] = row.n;
    }
    return [...byDay.entries()].map(([day, v]) => ({ day, ...v }));
  }, [data]);

  const { tracked, opened, clicked } = data.tracking;
  const tiles = [
    { label: 'Received', value: data.totals.received.toLocaleString() },
    { label: 'Sent', value: data.totals.sent.toLocaleString() },
    { label: 'Usual reply time', value: data.response.median !== null ? duration(data.response.median) : '–', note: data.response.of ? `${pct(data.response.replied, data.response.of)} of incoming answered` : undefined },
    { label: 'Open rate', value: pct(opened, tracked), note: tracked ? `${opened} of ${tracked} tracked sent` : 'Turn on “Track opens” when sending' },
    { label: 'Click rate', value: pct(clicked, tracked), note: tracked ? `${clicked} with a link clicked` : undefined },
  ];

  return (
    <div className="mx-auto w-full max-w-[60rem] space-y-8 px-4 py-6 sm:px-8">
      <section className="grid grid-cols-2 gap-px overflow-hidden border border-line bg-line sm:grid-cols-5">
        {tiles.map((t) => (
          <div key={t.label} className="bg-canvas p-4">
            <p className="text-[0.78rem] text-mute">{t.label}</p>
            <p className="mt-1 text-[1.6rem] font-semibold tracking-tight tabular-nums">{t.value}</p>
            {t.note && <p className="mt-0.5 text-[0.74rem] text-faint">{t.note}</p>}
          </div>
        ))}
      </section>

      <section>
        <div className="mb-3 flex items-center gap-4">
          <h3 className="font-semibold">Mail per day</h3>
          <Legend swatch="bg-ink" label="Received" />
          <Legend swatch="bg-accent" label="Sent" />
        </div>
        <Bars series={series} />
      </section>

      <div className="grid gap-8 md:grid-cols-2">
        <section>
          <h3 className="mb-3 font-semibold">By address</h3>
          <Table
            head={['Address', 'In', 'Out', 'Unread']}
            rows={data.addresses.map((a) => [a.mailbox.replace(/^\*@/, 'Everything else @'), a.received, a.sent, a.unread])}
            empty="No mail in this period."
          />
        </section>
        <section>
          <h3 className="mb-3 font-semibold">Who writes most</h3>
          <Table head={['Sender', 'Messages']} rows={data.senders.map((s) => [s.name || s.address, s.n])} empty="No mail in this period." />
        </section>
      </div>
      <p className="text-[0.78rem] text-faint">Spam is left out. Opens count when a mail app loads images; Apple Mail loads them ahead of time, so open rates can read high.</p>
    </div>
  );
}

function Legend({ swatch, label }: { swatch: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5 text-[0.8rem] text-mute">
      <span className={`h-2.5 w-2.5 rounded-[2px] ${swatch}`} />
      {label}
    </span>
  );
}

/** Received and sent side by side for each day, with the busiest day as the top of the scale. */
function Bars({ series }: { series: { day: string; in: number; out: number }[] }) {
  const max = Math.max(1, ...series.flatMap((d) => [d.in, d.out]));
  const [hover, setHover] = useState<number | null>(null);
  const h = 160;
  const step = 100 / series.length;
  const label = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const shown = hover !== null ? series[hover] : null;
  return (
    <div className="relative">
      <div className="mb-1 h-5 text-[0.8rem] text-mute tabular-nums">{shown ? `${label(shown.day)}: ${shown.in} received, ${shown.out} sent` : `Busiest day: ${max} messages`}</div>
      <svg viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" className="block h-40 w-full" role="img" aria-label="Messages received and sent per day" onMouseLeave={() => setHover(null)}>
        {[0.5, 1].map((f) => (
          <line key={f} x1="0" x2="100" y1={h - f * (h - 4)} y2={h - f * (h - 4)} stroke="var(--line)" strokeWidth="0.6" vectorEffect="non-scaling-stroke" />
        ))}
        {series.map((d, i) => {
          const x = i * step;
          const w = Math.max(step * 0.36, 0.2);
          const hi = (d.in / max) * (h - 4);
          const ho = (d.out / max) * (h - 4);
          return (
            <g key={d.day} onMouseEnter={() => setHover(i)} opacity={hover === null || hover === i ? 1 : 0.45}>
              <rect x={x} y="0" width={step} height={h} fill="transparent" />
              <rect x={x + step * 0.12} y={h - hi} width={w} height={hi} fill="var(--ink)" />
              <rect x={x + step * 0.12 + w} y={h - ho} width={w} height={ho} fill="var(--accent)" />
            </g>
          );
        })}
      </svg>
      <div className="mt-1 flex justify-between text-[0.74rem] text-faint">
        <span>{label(series[0]!.day)}</span>
        <span>{label(series.at(-1)!.day)}</span>
      </div>
    </div>
  );
}

function Table({ head, rows, empty }: { head: string[]; rows: (string | number)[][]; empty: string }) {
  if (!rows.length) return <p className="text-[0.88rem] text-faint">{empty}</p>;
  return (
    <table className="w-full text-[0.88rem]">
      <thead>
        <tr className="border-b border-line text-left text-[0.78rem] text-mute">
          {head.map((h, i) => (
            <th key={h} className={`py-2 font-medium ${i ? 'text-right' : ''}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} className="border-b border-line">
            {r.map((cell, j) => (
              <td key={j} className={`py-2 ${j ? 'text-right tabular-nums' : 'max-w-0 truncate pr-3'}`}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
