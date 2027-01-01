import type { Week } from '../types';
import { DAY_SHORT, weekCumulative, weekDrift, weekDue } from '../lib/week';

const W = 300;
const H = 104;
const PAD_X = 2;
const PAD_Y = 8;

/**
 * Cumulative tasks completed across the week against what has come due.
 * The only thing in the app that answers "am I on track" rather than "how much
 * is done" — every other number is a snapshot.
 *
 * Line only: no area fill, no gradient, no glow. A filled area would read as a
 * decorative slab and would eat the chroma budget the checkboxes need, and the
 * glow budget is fully spent on the hero.
 */
export function PaceCurve({ week, today }: { week: Week; today: string }) {
  const asked = weekDue(week);
  const total = asked[asked.length - 1];
  const cumulative = weekCumulative(week);

  if (total === 0) return null;

  const x = (i: number) => PAD_X + (i / 6) * (W - PAD_X * 2);
  const y = (v: number) => H - PAD_Y - (v / total) * (H - PAD_Y * 2);

  /* What each day asks for, added up as the days end. It used to be a straight
     line, a seventh of the week per day, which no real week is: twelve things
     planned for Friday lifted the line on Tuesday too, so planning ahead read
     as falling behind. Now Friday's work lifts the line on Friday. */
  const due = asked.map((v, i) => `${x(i)},${y(v)}`).join(' ');

  const reached = cumulative[cumulative.length - 1];

  /* Which day you are actually on. -1 for any week that isn't this one, which
     is why the marker falls back to the end: a finished week stopped at Sunday
     and a future week has nothing done, so it draws no marker at all. */
  const todayIndex = week.days.findIndex((d) => d.date === today);
  const markIndex = todayIndex >= 0 ? todayIndex : 6;

  /* The line stops at today, at everything done so far, including anything
     ticked early on a later day. Carried on flat to Sunday it drew the rest of
     the week as though it had already been missed. */
  const actual = cumulative
    .slice(0, markIndex + 1)
    .map((v, i) => `${x(i)},${y(i === markIndex ? reached : v)}`)
    .join(' ');

  const drift = todayIndex >= 0 ? weekDrift(week, today) : null;

  const standing =
    drift === null ? 'pace' : drift > 0 ? `${drift} ahead` : drift < 0 ? `${-drift} behind` : 'on track';

  return (
    <figure className="flex flex-col gap-2">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-[104px] w-full"
        preserveAspectRatio="none"
        role="img"
        aria-label={
          drift === null
            ? `${reached} of ${total} tasks done across the week`
            : `${reached} of ${total} tasks done across the week, ${standing} for today`
        }
      >
        <polyline
          points={due}
          fill="none"
          stroke="var(--color-frost-cyan-700)"
          strokeWidth="1"
          strokeDasharray="3 4"
          vectorEffect="non-scaling-stroke"
        />
        <polyline
          points={actual}
          fill="none"
          stroke="var(--color-frost-cyan-300)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        {reached > 0 && (
          <circle
            cx={x(markIndex)}
            cy={y(reached)}
            r="2.5"
            fill="var(--color-frost-cyan-200)"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>

      <figcaption className="flex justify-between font-mono text-xs text-frost-text-faint">
        <span>{DAY_SHORT.mon}</span>
        {/* Deliberately the same quiet tier whether you are ahead or behind.
            Colouring "behind" as an alert would make the one element that
            answers "am I on track" into the one element that tells you off. */}
        <span className="text-frost-text-dim">{standing}</span>
        <span>{DAY_SHORT.sun}</span>
      </figcaption>
    </figure>
  );
}
