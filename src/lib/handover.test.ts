import { describe, expect, it } from 'vitest';
import type { DayId, Task, Week } from '../types';
import {
  MAX_PICKS,
  applyHandover,
  lastPlannedDay,
  leftovers,
  openingOf,
  settle,
  type HandoverPlan,
} from './handover';
import { createWeek, makeTask, mergeWeeks, totalCount, weekDrift, weekTotals } from './week';

const WEEK = '2026-12-07'; // A Monday.
const TUE = '2026-12-08';
const WED = '2026-12-09';

const t = (label: string, extra: Partial<Task> = {}): Task => ({
  ...makeTask(label, null, null, label),
  ...extra,
});

function weekOf(start: string, tasks: Partial<Record<DayId, Task[]>>): Week {
  const week = createWeek(start);
  return { ...week, days: week.days.map((d) => ({ ...d, tasks: tasks[d.id] ?? [] })) };
}

const plan = (extra: Partial<HandoverPlan>): HandoverPlan => ({
  date: WED,
  answers: [],
  added: [],
  picks: [],
  ...extra,
});

const day = (week: Week, id: DayId) => week.days.find((d) => d.id === id)!;
const labels = (week: Week, id: DayId) => day(week, id).tasks.map((x) => x.label);

describe('leftovers', () => {
  it('asks about what was not done, and nothing that was', () => {
    const week = weekOf(WEEK, { tue: [t('gym', { done: true }), t('essay')] });
    expect(leftovers(week, null, WED).map((l) => l.task.label)).toEqual(['essay']);
  });

  it('does not offer back a routine that is already on today', () => {
    const week = weekOf(WEEK, { tue: [t('Water')], wed: [t('water ', { id: 'w2' })] });
    expect(leftovers(week, null, WED)).toEqual([]);
  });

  it('asks once about a thing missed twice, and not at all if it was done since', () => {
    const week = weekOf(WEEK, {
      mon: [t('essay', { id: 'e1' }), t('call', { id: 'c1' })],
      tue: [t('essay', { id: 'e2' }), t('call', { id: 'c2', done: true })],
    });
    expect(leftovers(week, null, WED).map((l) => l.task.id)).toEqual(['e2']);
  });

  it('reaches back across Monday, but no further than a week', () => {
    const last = weekOf('2026-11-30', { mon: [t('old')], fri: [t('report')] });
    const week = weekOf(WEEK, {});
    expect(leftovers(week, last, WEEK).map((l) => l.task.label)).toEqual(['report', 'old']);
    expect(leftovers(week, last, TUE).map((l) => l.task.label)).toEqual(['report']);
    expect(lastPlannedDay(week, last, WEEK)?.id).toBe('fri');
  });

  it('never asks again about something already settled', () => {
    const week = weekOf(WEEK, { tue: [t('essay', { settled: 'let-go' })] });
    expect(leftovers(week, null, WED)).toEqual([]);
  });
});

describe('applyHandover', () => {
  const week = weekOf(WEEK, {
    tue: [t('gym', { done: true }), t('essay', { groupId: 'school' }), t('emails'), t('desk')],
  });

  it('carries, postpones and lets go', () => {
    const next = applyHandover(
      week,
      null,
      plan({
        answers: [
          { taskId: 'essay', label: 'essay', to: 'wed' },
          { taskId: 'emails', label: 'emails', to: 'fri' },
          { taskId: 'desk', label: 'desk', to: null },
        ],
      }),
    );
    expect(labels(next, 'wed')).toEqual(['essay']);
    expect(day(next, 'wed').tasks[0].groupId).toBe('school');
    expect(labels(next, 'fri')).toEqual(['emails']);
    expect(day(next, 'tue').tasks.map((x) => x.settled)).toEqual([
      null,
      'carried',
      'carried',
      'let-go',
    ]);
    expect(leftovers(next, null, WED)).toEqual([]);
  });

  it("keeps yesterday's score, and counts a carried task once in the week", () => {
    const next = applyHandover(
      week,
      null,
      plan({ answers: [{ taskId: 'essay', label: 'essay', to: 'wed' }] }),
    );
    expect(totalCount(day(next, 'tue'))).toBe(4);
    expect(weekTotals(week)).toEqual({ done: 1, total: 4 });
    expect(weekTotals(next)).toEqual({ done: 1, total: 4 });
  });

  it('does not let a week be made perfect by letting the rest of it go', () => {
    const answers = ['essay', 'emails', 'desk'].map((x) => ({ taskId: x, label: x, to: null }));
    expect(weekTotals(applyHandover(week, null, plan({ answers })))).toEqual({ done: 1, total: 4 });
  });

  it('marks picks by where the task ended up, brings them first, and stops at three', () => {
    const next = applyHandover(
      weekOf(WEEK, { tue: [t('essay')], wed: [t('a'), t('b'), t('c')] }),
      null,
      plan({
        answers: [{ taskId: 'essay', label: 'essay', to: 'wed' }],
        added: [{ id: 'new', label: ' call mum ' }],
        picks: ['essay', 'new', 'c', 'a'],
      }),
    );
    expect(labels(next, 'wed')).toEqual(['essay', 'call mum', 'c', 'a', 'b']);
    expect(day(next, 'wed').tasks.filter((x) => x.top)).toHaveLength(3);
  });

  it('leaves a dragged pick where it was put when the picks have not changed', () => {
    const dragged = weekOf(WEEK, { wed: [t('a'), t('b', { top: true })] });
    expect(applyHandover(dragged, null, plan({ picks: ['b'] }))).toBe(dragged);
  });

  it('does not double a task the chosen day already holds', () => {
    const next = applyHandover(
      weekOf(WEEK, { tue: [t('gym', { id: 'g1' })], thu: [t('Gym', { id: 'g2' })] }),
      null,
      plan({ answers: [{ taskId: 'g1', label: 'gym', to: 'thu' }] }),
    );
    expect(labels(next, 'thu')).toEqual(['Gym']);
    expect(day(next, 'tue').tasks[0].settled).toBe('carried');
  });

  it("brings a task over from last week without touching last week's document", () => {
    const last = weekOf('2026-11-30', { fri: [t('report')] });
    const answers = [{ taskId: 'report', label: 'report', to: 'mon' as DayId }];
    const next = applyHandover(weekOf(WEEK, {}), last, plan({ date: WEEK, answers }));
    expect(labels(next, 'mon')).toEqual(['report']);
    expect(day(last, 'fri').tasks[0].settled).toBeNull();
    const settled = settle(last, new Map([['report', 'carried' as const]]), WEEK);
    expect(leftovers(next, settled, WEEK)).toEqual([]);
  });

  it('leaves an unanswered task owed, to be asked about again', () => {
    const answers = [{ taskId: 'desk', label: 'desk', to: null }];
    const next = applyHandover(week, null, plan({ answers }));
    expect(leftovers(next, null, WED).map((l) => l.task.label)).toEqual(['essay', 'emails']);
  });

  it('returns the same week when nothing was answered, so nothing is written', () => {
    expect(applyHandover(week, null, plan({}))).toBe(week);
  });
});

describe('weekDrift', () => {
  const done = { done: true };

  it('is not moved by planning ahead', () => {
    const three = { tue: [t('a', done), t('b', done), t('c', done)] };
    const friday = Array.from({ length: 12 }, (_, i) => t(`f${i}`));
    expect(weekDrift(weekOf(WEEK, three), TUE)).toBe(0);
    expect(weekDrift(weekOf(WEEK, { ...three, fri: friday }), TUE)).toBe(0);
  });

  it("counts a day as missed only once it is over, and not once it's settled", () => {
    const open = weekOf(WEEK, { tue: [t('a', done), t('b'), t('c')] });
    expect(weekDrift(open, TUE)).toBe(0);
    expect(weekDrift(open, WED)).toBe(-2);
    const go = 'let-go' as const;
    expect(weekDrift(settle(open, new Map([['b', go], ['c', go]]), WED), WED)).toBe(0);
  });

  it('is ahead once work beyond today is done', () => {
    expect(weekDrift(weekOf(WEEK, { tue: [t('a', done)], fri: [t('b', done)] }), TUE)).toBe(1);
  });
});

describe('openingOf', () => {
  const empty = weekOf(WEEK, {});

  it('waits for the saved weeks before calling this a first day', () => {
    expect(openingOf(empty, null, WED, null, null)).toBe('wait');
    expect(openingOf(empty, null, WED, null, ['2026-11-09'])).toBe('offer');
    expect(openingOf(empty, null, WED, null, [])).toBe('begin');
    // This week's own document is not a past.
    expect(openingOf(empty, null, WED, null, [WEEK])).toBe('begin');
  });

  it('does not wait when the answer is already known', () => {
    expect(openingOf(empty, null, WED, TUE, null)).toBe('offer');
    expect(openingOf(weekOf(WEEK, { tue: [t('a')] }), null, WED, null, null)).toBe('offer');
  });
});

describe('merging two devices after a handover', () => {
  it('keeps what one settled, and borrows picks only when it has none', () => {
    const mine = weekOf(WEEK, { tue: [t('essay')], wed: [t('a'), t('b')] });
    const theirs = weekOf(WEEK, {
      tue: [t('essay', { settled: 'carried' })],
      wed: [t('a', { top: true }), t('b')],
    });
    const merged = mergeWeeks(mine, theirs);
    expect(day(merged, 'tue').tasks[0].settled).toBe('carried');
    expect(day(merged, 'wed').tasks.map((x) => x.top)).toEqual([true, false]);

    const picky = weekOf(WEEK, { wed: [t('a'), t('b', { top: true })] });
    expect(day(mergeWeeks(picky, theirs), 'wed').tasks.map((x) => x.top)).toEqual([false, true]);
  });

  it('never ends with more picks than one handover allows', () => {
    const top = { top: true };
    const mine = weekOf(WEEK, { wed: [t('a', top), t('b', top), t('c', top)] });
    const theirs = weekOf(WEEK, { wed: [t('d', top), t('e')] });
    const merged = day(mergeWeeks(mine, theirs), 'wed').tasks;
    // The other device's task is kept. Only its claim to matter most is not.
    expect(merged.map((x) => x.label)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(merged.filter((x) => x.top)).toHaveLength(MAX_PICKS);
  });
});
