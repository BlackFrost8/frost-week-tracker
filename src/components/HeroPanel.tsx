import { useEffect, useRef, useState } from 'react';
import type { Week } from '../types';
import { completedCount, completionPct, totalCount, weekOverallPct, weekTotals } from '../lib/week';
import { ProgressRing } from './ProgressRing';

/**
 * The signature element (§2.4). Everything else on the screen is deliberately
 * quieter than this: it owns the only glow, the only looping animation, and the
 * only type above 32px.
 *
 * The stroke used to be 2px on a 244px ring — a 0.8% stroke ratio, so 97% of
 * the "focal point" was empty black, and the 26px day rings were carrying a
 * proportionally 9x heavier stroke than it. The hierarchy was inverted. 12px
 * makes the same element roughly 15x more present without adding a single new
 * bordered or glowing node.
 *
 * Diameter came back down from 244 to 176 afterwards. It still owns the only
 * glow, but on an Operate surface it was winning the squint test against the
 * checkboxes — the visitor's actual job — from the far side of the screen.
 * Signature and dominant are separable; this is the signature.
 *
 * It measures today. It used to measure the week, which made it a number that
 * fell every time you wrote something down: finish three of three, plan twelve
 * for Friday, and 100% became 20%. Today can actually be finished today. The
 * week sits underneath as a plain count, and a week without today in it still
 * gets the whole ring, since there the week is the only question.
 */
export function HeroPanel({
  week,
  today,
  previousWeek,
}: {
  week: Week;
  /** Today, as an ISO date. */
  today: string;
  previousWeek: Week | null;
}) {
  const day = week.days.find((d) => d.date === today) ?? null;
  const totals = weekTotals(week);
  const pct = day ? completionPct(day) : weekOverallPct(week);
  const done = day ? completedCount(day) : totals.done;
  const total = day ? totalCount(day) : totals.total;
  // An empty day is not a failed one, so it gets a dash and not a 0%.
  const unplanned = day !== null && total === 0;

  // Counts, like the line above them, and nothing at all when there is no
  // previous week or nobody planned one: a bare "0 of 0" would report a week
  // that never happened as a week that was failed.
  const last = previousWeek ? weekTotals(previousWeek) : null;

  // A one-shot reaction when the number actually climbs, so finishing a task
  // registers somewhere other than the checkbox you just clicked.
  const [ticking, setTicking] = useState(false);
  const prevPct = useRef(pct);
  useEffect(() => {
    if (pct > prevPct.current) {
      setTicking(true);
      const t = setTimeout(() => setTicking(false), 340);
      prevPct.current = pct;
      return () => clearTimeout(t);
    }
    prevPct.current = pct;
  }, [pct]);

  return (
    <section
      className="flex flex-col items-center"
      aria-label={
        unplanned
          ? 'Nothing planned today'
          : `${day ? 'Today' : 'Week'} progress: ${pct}% complete`
      }
    >
      <div className="relative grid place-items-center">
        <ProgressRing percent={pct} size={176} strokeWidth={10} variant="hero" />

        <div className={`absolute flex flex-col items-center ${ticking ? 'frost-hero-tick' : ''}`}>
          <span className="frost-hero-text font-display text-5xl leading-none tracking-tight text-frost-cyan-200">
            {unplanned ? (
              '–'
            ) : (
              <>
                {pct}
                <span className="ml-0.5 align-top text-lg text-frost-cyan-300">%</span>
              </>
            )}
          </span>
          {!unplanned && (
            <span className="mt-3 font-mono text-sm tabular-nums text-frost-text-dim">
              {done} / {total}
            </span>
          )}
        </div>
      </div>

      <p className="mt-5 text-sm text-frost-text-dim">
        {!day ? 'tasks done this week' : unplanned ? 'nothing planned today' : 'done today'}
      </p>

      {day && totals.total > 0 && (
        <p className="mt-2 font-mono text-sm tabular-nums text-frost-text-dim">
          this week {totals.done} of {totals.total}
        </p>
      )}
      {last && last.total > 0 && (
        <p className="mt-1 font-mono text-xs tabular-nums text-frost-text-faint">
          {day ? 'last week' : 'the week before'} {last.done} of {last.total}
        </p>
      )}
    </section>
  );
}
