const DAY = 86_400_000;
const WEEK = 7;
/** The server counts the days of the last 12 weeks. */
const WEEKS = 12;

const dateFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });

/** Counts by day (YYYY-MM-DD, UTC). */
export type Days = Record<string, number>;

/** Notes on each of the last `length` days, today last. */
export function lastDays(days: Days, length: number, now = Date.now()): { at: number; count: number }[] {
  const today = Math.floor(now / DAY) * DAY;
  return Array.from({ length }, (_, i) => {
    const at = today - (length - 1 - i) * DAY;
    return { at, count: days[new Date(at).toISOString().slice(0, 10)] ?? 0 };
  });
}

const total = (days: { count: number }[]) => days.reduce((sum, d) => sum + d.count, 0);

/** How many notes of the last 7 days there are. */
export const newThisWeek = (days: Days): number => total(lastDays(days, WEEK));

/** The counts of several repositories as one. */
export function addDays(all: Days[]): Days {
  const out: Days = {};
  for (const days of all) for (const [day, n] of Object.entries(days)) out[day] = (out[day] ?? 0) + n;
  return out;
}

const count = (n: number) => `${n} ${n === 1 ? 'note' : 'notes'}`;
/** 0 for a day without a note, else 1 to 4. One busy day does not make all the others look empty. */
const level = (n: number, max: number) => (n === 0 ? 0 : Math.max(1, Math.ceil(Math.sqrt(n / max) * 4)));

/** A square for each day of the last 12 weeks: a column is a week, today is in the last one. */
export function Activity({ days, now = Date.now() }: { days: Days; now?: number }) {
  const weekday = new Date(now).getUTCDay();
  const cells = lastDays(days, (WEEKS - 1) * WEEK + weekday + 1, now);
  const max = Math.max(1, ...cells.map((c) => c.count));
  const busiest = cells.reduce((best, c) => (c.count > best.count ? c : best));
  const starts = cells.filter((_, i) => i % WEEK === 0);
  const isNewMonth = (i: number) => i === 0 || new Date(starts[i]!.at).getUTCMonth() !== new Date(starts[i - 1]!.at).getUTCMonth();
  return (
    <figure className="activity">
      <div className="activity-months" aria-hidden="true">
        {starts.map((s, i) => (
          <span key={s.at}>{isNewMonth(i) && (i > 0 || !isNewMonth(1)) && monthFmt.format(s.at)}</span>
        ))}
      </div>
      <div className="activity-days" aria-hidden="true">
        {cells.map((c) => (
          <i key={c.at} data-level={level(c.count, max)} title={`${dateFmt.format(c.at)}: ${c.count === 0 ? 'no notes' : count(c.count)}`} />
        ))}
      </div>
      <figcaption>
        <span>{count(total(cells))} in 12 weeks</span>
        <span className="activity-scale" aria-hidden="true">
          Less
          {[0, 1, 2, 3, 4].map((n) => (
            <i key={n} data-level={n} />
          ))}
          More
        </span>
        {busiest.count > 0 && (
          <span className="sr-only">
            The most on {dateFmt.format(busiest.at)}: {count(busiest.count)}.
          </span>
        )}
      </figcaption>
    </figure>
  );
}
