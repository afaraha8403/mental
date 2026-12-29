const DAY = 86_400_000;
const DAYS = 7;

const nameFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });
const dateFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });

/** Notes on each of the last 7 days, today last. `days` has counts by day (YYYY-MM-DD, UTC). */
export function lastWeek(days: Record<string, number>, now = Date.now()): { at: number; count: number }[] {
  const today = Math.floor(now / DAY) * DAY;
  return Array.from({ length: DAYS }, (_, i) => {
    const at = today - (DAYS - 1 - i) * DAY;
    return { at, count: days[new Date(at).toISOString().slice(0, 10)] ?? 0 };
  });
}

/** How many notes of the last 7 days there are. */
export const newThisWeek = (days: Record<string, number>): number => lastWeek(days).reduce((sum, d) => sum + d.count, 0);

/** One column for each of the last 7 days, with its number above and its name below. */
export function Week({ days }: { days: Record<string, number> }) {
  const week = lastWeek(days);
  const max = Math.max(1, ...week.map((d) => d.count));
  return (
    <ol className="week" aria-label="Notes on each of the last 7 days">
      {week.map((d, i) => (
        <li key={d.at} title={dateFmt.format(d.at)} data-empty={d.count === 0}>
          <span className="week-count">{d.count}</span>
          <svg viewBox="0 0 10 40" preserveAspectRatio="none" aria-hidden="true">
            <rect x="0" width="10" y={d.count === 0 ? 38.5 : 40 - Math.max(4, (d.count / max) * 40)} height="44" rx="1.2" />
          </svg>
          <span className="week-day">{i === DAYS - 1 ? 'Today' : nameFmt.format(d.at)}</span>
        </li>
      ))}
    </ol>
  );
}
