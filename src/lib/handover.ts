import type { Day, DayId, Settled, Task, Week } from '../types';
import { addDays, labelKey, makeTask, totalCount } from './week';

/**
 * The morning handover: what yesterday left behind, and what today is for.
 *
 * A new day used to open on "nothing planned yet" with the three things you
 * did not finish sitting one tap to the left, unmentioned. Nothing was lost
 * and nothing was said, so every morning started from zero.
 *
 * It asks; it never carries anything forward by itself. Automatic rollover is
 * the feature people most often ask planners for and then complain about,
 * because a list that grows on its own says you are behind before you have
 * sat down.
 */

/** More than this is a list again, and the list is already on the page. */
export const MAX_PICKS = 3;

/** How far back a leftover is still worth asking about. */
const LOOKBACK_DAYS = 7;

/** The first hour that counts as morning. Before it, it is still last night. */
export const MORNING_HOUR = 4;

export type Leftover = { task: Task; day: Day };

export type HandoverPlan = {
  /** Today, as an ISO date. */
  date: string;
  /** One per leftover that was answered. `to: null` lets it go. */
  answers: { taskId: string; label: string; to: DayId | null }[];
  /** Tasks written in the handover itself. Ids are made there, so they can be picked. */
  added: { id: string; label: string }[];
  /** Ids of today's tasks, added tasks, or leftovers sent to today. */
  picks: string[];
};

/** The days just gone, newest first, across the week boundary. */
function recentDays(week: Week, previousWeek: Week | null, today: string): Day[] {
  const from = addDays(today, -LOOKBACK_DAYS);
  return [...(previousWeek?.days ?? []), ...week.days]
    .filter((d) => d.date < today && d.date >= from)
    .reverse();
}

/** The most recent day, before today, that had anything on it. */
export function lastPlannedDay(
  week: Week,
  previousWeek: Week | null,
  today: string,
): Day | null {
  return recentDays(week, previousWeek, today).find((d) => totalCount(d) > 0) ?? null;
}

/**
 * Whether today's handover opens by itself: 'offer' it, 'begin' the day
 * without one because there is nothing behind it, or 'wait'.
 *
 * `savedWeeks` is null until the list of them has arrived. Only someone with
 * no handover on record and nothing planned lately has to wait for it. For
 * them it is the difference between a first day and a return after weeks away,
 * and answering early would greet the second as though it were the first.
 */
export function openingOf(
  week: Week,
  previousWeek: Week | null,
  today: string,
  handedOver: string | null,
  savedWeeks: string[] | null,
): 'offer' | 'begin' | 'wait' {
  if (handedOver !== null || lastPlannedDay(week, previousWeek, today) !== null) return 'offer';
  if (savedWeeks === null) return 'wait';
  return savedWeeks.some((start) => start < week.weekStart) ? 'offer' : 'begin';
}

/**
 * Everything from the last week still waiting for an answer, newest first.
 *
 * One entry per task, however many days it was missed on, and its newest copy
 * decides: a thing missed on Monday and done on Tuesday is done. Anything
 * already on today's list is left out, which is what keeps a daily routine
 * from being offered back to you every single morning.
 */
export function leftovers(week: Week, previousWeek: Week | null, today: string): Leftover[] {
  const todayDay = week.days.find((d) => d.date === today);
  const seen = new Set((todayDay?.tasks ?? []).map((t) => labelKey(t.label)));
  seen.add('');

  const found: Leftover[] = [];
  for (const day of recentDays(week, previousWeek, today)) {
    for (const task of day.tasks) {
      const key = labelKey(task.label);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!task.done && !task.settled) found.push({ task, day });
    }
  }
  return found;
}

/** Task text -> how it was answered. */
export function answersByLabel(plan: HandoverPlan): Map<string, Settled> {
  return new Map(plan.answers.map((a) => [labelKey(a.label), a.to ? 'carried' : 'let-go']));
}

/**
 * `week` with every unticked task named in `answers`, on a day before
 * `before`, marked with its answer. Matched on text rather than id so the
 * older copies of a thing missed three days running are answered along with
 * the newest.
 *
 * Returns `week` itself when there is nothing to mark.
 */
export function settle(week: Week, answers: Map<string, Settled>, before: string): Week {
  let changed = false;
  const days = week.days.map((day) => {
    if (day.date >= before) return day;
    let dayChanged = false;
    const tasks = day.tasks.map((task) => {
      const answer = answers.get(labelKey(task.label));
      if (task.done || task.settled || !answer) return task;
      dayChanged = true;
      return { ...task, settled: answer };
    });
    if (!dayChanged) return day;
    changed = true;
    return { ...day, tasks };
  });
  return changed ? { ...week, days } : week;
}

/**
 * This week, with the handover carried out.
 *
 * A leftover sent to another day is copied there and settled where it was, so
 * yesterday keeps its honest score (see `Task.settled`). If the day it is sent
 * to already holds the same task, that one stands in for it.
 *
 * Last week is only read: what came from it is settled separately, in its own
 * document. Returns `week` itself when the plan changes nothing.
 */
export function applyHandover(
  week: Week,
  previousWeek: Week | null,
  plan: HandoverPlan,
): Week {
  const today = week.days.find((d) => d.date === plan.date);
  if (!today) return week;

  const sources = new Map<string, Task>();
  for (const day of [...(previousWeek?.days ?? []), ...week.days]) {
    for (const task of day.tasks) sources.set(task.id, task);
  }

  const arriving = new Map<DayId, Task[]>();
  /** What a picked id is called once its task is actually on today's list. */
  const became = new Map<string, string>();

  const place = (task: Task, day: Day, from: string) => {
    const already = arriving.get(day.id) ?? [];
    const key = labelKey(task.label);
    const twin = [...day.tasks, ...already].find((t) => labelKey(t.label) === key);
    if (!twin) arriving.set(day.id, [...already, task]);
    became.set(from, (twin ?? task).id);
  };

  for (const { taskId, to } of plan.answers) {
    const source = sources.get(taskId);
    const day = week.days.find((d) => d.id === to);
    if (!source || !day || day.date < plan.date) continue;
    place(makeTask(source.label, source.groupId, source.intervalId), day, taskId);
  }
  for (const { id, label } of plan.added) {
    const text = label.trim();
    if (text) place(makeTask(text, null, null, id), today, id);
  }

  const picks = plan.picks.slice(0, MAX_PICKS).map((id) => became.get(id) ?? id);

  const settled = settle(week, answersByLabel(plan), plan.date);
  let changed = settled !== week;
  const days = settled.days.map((day) => {
    const extra = arriving.get(day.id) ?? [];
    let tasks = extra.length ? [...day.tasks, ...extra] : day.tasks;

    if (day.id === today.id) {
      const chosen = picks.flatMap((id) => tasks.find((t) => t.id === id) ?? []);
      const before = tasks.filter((t) => t.top);
      // Brought to the top, in the order they were chosen, and only when that
      // choice changed: dragging one further down is not undone by reopening
      // the handover and leaving the picks as they were.
      if (chosen.length !== before.length || chosen.some((t, i) => t !== before[i])) {
        const rest = tasks.filter((t) => !chosen.includes(t));
        tasks = [
          ...chosen.map((t) => (t.top ? t : { ...t, top: true })),
          ...rest.map((t) => (t.top ? { ...t, top: false } : t)),
        ];
      }
    }

    if (tasks === day.tasks) return day;
    changed = true;
    return { ...day, tasks };
  });
  return changed ? { ...settled, days } : week;
}
