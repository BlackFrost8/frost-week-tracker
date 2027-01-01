import type { Day, DayId, Note, Settled, Task, Week } from '../types';
import type { StandingNote, StandingTask } from './prefs';

export const DAY_IDS: DayId[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export const DAY_LABELS: Record<DayId, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

export const DAY_SHORT: Record<DayId, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
};

/* The old hardcoded starter list now lives in `lib/prefs.ts` as the one-time
   seed for a new user's standing tasks. `createWeek` takes whatever the user
   has set instead, so a new week arrives already filled with their routine. */

export function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

/* ── Date helpers ──────────────────────────────────────────────────────────
   All dates are handled as local-time calendar dates and serialised as
   YYYY-MM-DD. We deliberately avoid `new Date(isoString)` parsing, which
   treats a bare date as UTC and can shift the day across timezones. */

export function toISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function fromISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

/** ISO date of the Monday on or before `d`. */
export function mondayOf(d: Date = new Date()): string {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  // getDay(): 0=Sun … 6=Sat. Shift so Monday is the week's first day.
  const offset = (copy.getDay() + 6) % 7;
  copy.setDate(copy.getDate() - offset);
  return toISODate(copy);
}

export function addDays(iso: string, days: number): string {
  const d = fromISODate(iso);
  d.setDate(d.getDate() + days);
  return toISODate(d);
}

export function currentWeekStart(): string {
  return mondayOf(new Date());
}

export function todayISO(): string {
  return toISODate(new Date());
}

/** "2025-05-18" -> "18.5.25", matching the source spreadsheet's day headers. */
export function formatShortDate(iso: string): string {
  const d = fromISODate(iso);
  return `${d.getDate()}.${d.getMonth() + 1}.${String(d.getFullYear()).slice(2)}`;
}

/** "2025-05-18" -> "18.5.25". Compact form used in day list rows. */
export const shortDayDate = formatShortDate;

/** "2025-05-18" -> "18.5". Compact enough for a week-strip cell. */
export function cellDate(iso: string): string {
  const d = fromISODate(iso);
  return `${d.getDate()}.${d.getMonth() + 1}`;
}

/** "2025-05-18" -> "18 May". Used in today's card header. */
export function longDayDate(iso: string): string {
  const d = fromISODate(iso);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
}

/** "2025-05-18" -> "18 May 2025", used in the week selector. */
export function formatLongDate(iso: string): string {
  const d = fromISODate(iso);
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/* ── Week construction ─────────────────────────────────────────────────── */

/**
 * Days used to ship padded to a fixed 10 rows, so a fresh day carried 5 real
 * tasks and 5 permanently blank ones. Blanks render as live inputs with an
 * "Add a task" placeholder, which meant every expanded day showed six separate
 * ways to add a task. A day now contains only real tasks; the single `+ add
 * task` button appends the one blank row that is being typed into.
 */
function makeTasks(starter: StandingTask[]): Task[] {
  return starter.map((t) => makeTask(t.label, t.groupId, t.intervalId));
}

/** A fresh, unticked task. The one place a new task's shape is written down. */
export function makeTask(
  label: string,
  groupId: string | null = null,
  intervalId: string | null = null,
  id: string = uid(),
): Task {
  return { id, label, done: false, groupId, intervalId, top: false, settled: null };
}

function makeNotes(starter: StandingNote[]): Note[] {
  return starter.map((n) => ({ id: uid(), text: n.label.trim(), groupId: n.groupId }));
}

/**
 * The standing tasks or notes that belong to one day, in the order they were
 * listed.
 *
 * Returns the whole item, not just its label: a routine carries the group it
 * belongs to, and dropping that here would mean the tasks that make up most of
 * a week — the ones seeded automatically — were the only ones that could never
 * be grouped.
 */
export function standingFor<T extends { days: DayId[] }>(standing: T[], day: DayId): T[] {
  return standing.filter((t) => t.days.includes(day));
}

/**
 * `starter` and `starterNotes` are the user's standing tasks and notes, seeded
 * into the days each one is set for. Pass nothing for a bare week —
 * `normalizeWeek` does exactly that, since a week arriving from storage must be
 * reconstructed as it was saved and never re-seeded.
 */
export function createWeek(
  weekStart: string,
  starter: StandingTask[] = [],
  starterNotes: StandingNote[] = [],
): Week {
  return {
    weekStart,
    focus: '',
    reward: '',
    affirmation: '',
    days: DAY_IDS.map((id, i) => ({
      id,
      label: DAY_LABELS[id],
      date: addDays(weekStart, i),
      tasks: makeTasks(standingFor(starter, id)),
      notes: makeNotes(standingFor(starterNotes, id)),
    })),
  };
}

/**
 * `week` with each standing note added to the days it is set for, skipping any
 * a day already has. Returns `week` itself when there is nothing to add.
 */
export function addStandingNotes(week: Week, standing: StandingNote[]): Week {
  let changed = false;
  const days = week.days.map((day) => {
    const have = new Set(day.notes.map((n) => labelKey(n.text)));
    const missing = standingFor(standing, day.id).filter((n) => !have.has(labelKey(n.label)));
    if (!missing.length) return day;
    changed = true;
    return { ...day, notes: [...day.notes, ...makeNotes(missing)] };
  });
  return changed ? { ...week, days } : week;
}

/* ── Derived values (spec §3) ──────────────────────────────────────────────
   Never stored — always recomputed, so the counters cannot drift out of sync
   with the checkboxes. Blank placeholder rows are not tasks and are excluded
   from every count; otherwise a fresh week would read 0/10 with 5 phantom
   entries. */

export function realTasks(day: Day): Task[] {
  return day.tasks.filter((t) => t.label.trim() !== '');
}

export function completedCount(day: Day): number {
  return realTasks(day).filter((t) => t.done).length;
}

export function totalCount(day: Day): number {
  return realTasks(day).length;
}

export function leftCount(day: Day): number {
  return totalCount(day) - completedCount(day);
}

export function completionPct(day: Day): number {
  const total = totalCount(day);
  if (total === 0) return 0;
  return Math.round((completedCount(day) / total) * 100);
}

/**
 * Whether anything is still being asked of this task: not once it was let go,
 * nor once it was carried to a later day. Ticking it after all brings it back.
 */
export function isOwed(task: Task): boolean {
  return task.label.trim() !== '' && (task.done || !task.settled);
}

/** Total done / total tasks across the whole week — "it feels more earned". */
export function weekOverallPct(week: Week): number {
  const { done, total } = weekTotals(week);
  if (total === 0) return 0;
  return Math.round((done / total) * 100);
}

/**
 * Running total of completed tasks across the week, Monday first. Feeds the
 * pace curve, which is the only thing in the app that answers "am I on track"
 * rather than "how much is done".
 */
export function weekCumulative(week: Week): number[] {
  let running = 0;
  return week.days.map((day) => {
    running += completedCount(day);
    return running;
  });
}

/** Running total of what each day asks for, Monday first. `weekCumulative`'s other half. */
export function weekDue(week: Week): number[] {
  let running = 0;
  return week.days.map((day) => {
    running += day.tasks.filter(isOwed).length;
    return running;
  });
}

/**
 * How far ahead of the week you are, in whole tasks: negative is behind.
 *
 * Measured against what has actually come due. Only days already over can put
 * you behind, and only work beyond today's own list can put you ahead, so
 * today's tasks are neither until the day is out. This used to spread every
 * task in the week evenly across seven days, which meant writing twelve things
 * down for Friday made you "behind" on Tuesday: planning was punished.
 */
export function weekDrift(week: Week, today: string): number {
  const due = weekDue(week);
  const at = week.days.findIndex((d) => d.date === today);
  const { done } = weekTotals(week);
  const over = at > 0 ? due[at - 1] : 0;
  const byTonight = at >= 0 ? due[at] : due[due.length - 1];
  if (done < over) return done - over;
  if (done > byTonight) return done - byTonight;
  return 0;
}

export function weekTotals(week: Week): { done: number; total: number } {
  // A carried task is counted on the day it was carried to. Counting both
  // would leave a week that could never be finished.
  const counted = week.days.flatMap(realTasks).filter((t) => t.done || t.settled !== 'carried');
  return { done: counted.filter((t) => t.done).length, total: counted.length };
}

/** One task, plus the day it sits on — what the group panel actually shows. */
export type GroupedTask = { day: Day; task: Task };

/**
 * Every real task in this week that belongs to `groupId`, Monday first.
 *
 * Derived on read like every other stat in this file, rather than kept as an
 * index on the group. A group holding a list of task ids would need updating
 * from seven places and would go stale the moment a week was edited on another
 * device; a filter over the week that is already in memory cannot.
 */
export function groupTasks(week: Week, groupId: string): GroupedTask[] {
  const found: GroupedTask[] = [];
  for (const day of week.days) {
    for (const task of day.tasks) {
      if (task.groupId === groupId && isOwed(task)) found.push({ day, task });
    }
  }
  return found;
}

/** A task filed under a group, in some week other than the one on screen. */
export type UpcomingTask = {
  weekStart: string;
  day: Day;
  task: Task;
};

/**
 * What is filed under a group in the weeks after the one being shown, oldest
 * first.
 *
 * Later weeks only. A group that reported everything it had ever held would be
 * an archive, and the question this answers is the opposite one — what is
 * coming that I cannot see yet. Weeks are only written once they are edited,
 * so in practice this reads the handful somebody has planned ahead.
 */
export function upcomingGroupTasks(weeks: Week[], groupId: string): UpcomingTask[] {
  const found: UpcomingTask[] = [];
  for (const week of weeks) {
    for (const day of week.days) {
      for (const task of day.tasks) {
        if (task.groupId === groupId && task.label.trim() !== '')
          found.push({ weekStart: week.weekStart, day, task });
      }
    }
  }
  return found.sort((a, b) => a.day.date.localeCompare(b.day.date));
}

/** One note, plus the day it sits on. */
export type GroupedNote = { day: Day; note: Note };

/** Every note in this week filed under `groupId`, Monday first. */
export function groupNotes(week: Week, groupId: string): GroupedNote[] {
  const found: GroupedNote[] = [];
  for (const day of week.days) {
    for (const note of day.notes) {
      if (note.groupId === groupId && note.text.trim() !== '') found.push({ day, note });
    }
  }
  return found;
}

/** `upcomingGroupTasks` for notes: later weeks only, oldest first. */
export function upcomingGroupNotes(weeks: Week[], groupId: string): GroupedNote[] {
  return weeks
    .flatMap((week) => groupNotes(week, groupId))
    .sort((a, b) => a.day.date.localeCompare(b.day.date));
}

export function groupTotals(week: Week, groupId: string): { done: number; total: number } {
  const tasks = groupTasks(week, groupId);
  return { done: tasks.filter((t) => t.task.done).length, total: tasks.length };
}

/* ── Merging ───────────────────────────────────────────────────────────────
   Two copies of one week that were edited apart — an offline device and the
   account, or signed-out work and the account it is moving into. There is no
   common ancestor to diff against, so this cannot tell "deleted over there"
   from "added over here". It errs towards keeping work: a task deleted on one
   side may come back, but a task written on either side is never lost. */

/** How two tasks written at different times are recognised as the same one. */
export const labelKey = (label: string) => label.trim().toLowerCase();

/**
 * `primary`, plus anything only `secondary` has.
 *
 * A task is the same task when it shares an id or, failing that, a label.
 * The label match matters: two devices that each created this week seeded
 * their standing tasks under different ids, and matching on id alone would
 * double every routine. A task ticked on either side stays ticked — ticking is
 * by far the commonest edit, and un-ticking the rarest.
 *
 * Returns `primary` itself when `secondary` adds nothing, so a caller can tell
 * a merge that changed nothing from one that needs writing.
 */
export function mergeWeeks(primary: Week, secondary: Week): Week {
  let changed = false;

  const days = primary.days.map((day) => {
    const other = secondary.days.find((d) => d.id === day.id);
    if (!other) return day;

    const byId = new Map(other.tasks.map((t) => [t.id, t]));
    const byLabel = new Map(other.tasks.map((t) => [labelKey(t.label), t]));
    const matched = new Set<string>();
    const picked = day.tasks.some((t) => t.top);
    let dayChanged = false;

    const tasks = day.tasks.map((task) => {
      const twin = byId.get(task.id) ?? byLabel.get(labelKey(task.label));
      if (!twin) return task;
      matched.add(twin.id);
      const done = task.done || twin.done;
      // Settled on either side is settled: the handover was answered once.
      const settled = task.settled ?? twin.settled;
      // Picks are only borrowed by a side that made none. Two different sets
      // of three would otherwise add up to six.
      const top = picked ? task.top : twin.top;
      if (done === task.done && settled === task.settled && top === task.top) return task;
      dayChanged = true;
      return { ...task, done, settled, top };
    });

    const have = new Set(tasks.map((t) => labelKey(t.label)));
    for (const task of other.tasks) {
      if (matched.has(task.id) || have.has(labelKey(task.label))) continue;
      if (task.label.trim() === '') continue;
      have.add(labelKey(task.label));
      // The same rule as above: a day that has its own picks takes the task
      // and not its mark.
      tasks.push(picked && task.top ? { ...task, top: false } : task);
      dayChanged = true;
    }

    const noteIds = new Set(day.notes.map((n) => n.id));
    const noteTexts = new Set(day.notes.map((n) => n.text.trim()));
    const extraNotes = other.notes.filter(
      (n) => n.text.trim() !== '' && !noteIds.has(n.id) && !noteTexts.has(n.text.trim()),
    );

    if (!dayChanged && extraNotes.length === 0) return day;
    changed = true;
    return { ...day, tasks, notes: [...day.notes, ...extraNotes] };
  });

  const pick = (key: 'focus' | 'reward' | 'affirmation') => {
    if (primary[key].trim() !== '' || secondary[key].trim() === '') return primary[key];
    changed = true;
    return secondary[key];
  };
  const focus = pick('focus');
  const reward = pick('reward');
  const affirmation = pick('affirmation');

  return changed ? { ...primary, focus, reward, affirmation, days } : primary;
}

/* ── Validation ────────────────────────────────────────────────────────────
   Anything arriving from localStorage or the network is untrusted: it may be
   from an older schema, hand-edited, or truncated. Normalise it into a
   well-formed Week rather than letting a bad shape crash the render. */

const SETTLED: Settled[] = ['carried', 'let-go'];

export function normalizeWeek(raw: unknown, weekStart: string): Week {
  const base = createWeek(weekStart);
  if (typeof raw !== 'object' || raw === null) return base;
  const r = raw as Partial<Week>;

  const days = DAY_IDS.map((id, i) => {
    const incoming = Array.isArray(r.days) ? r.days.find((d) => d?.id === id) : undefined;
    // Blank rows are dropped on load, which also sweeps out the padding that
    // older saved weeks are carrying. This has to happen here as well as in
    // makeTasks: normalizeWeek runs on every load for both stores, so a fix
    // that only touched the seed would silently re-pad on the next refresh.
    // Safe to do at this point — normalizeWeek never runs mid-edit, so it
    // cannot delete a row someone is currently typing into.
    const tasks: Task[] = Array.isArray(incoming?.tasks)
      ? incoming.tasks
          .filter((t): t is Task => typeof t === 'object' && t !== null)
          .map((t) => ({
            id: typeof t.id === 'string' ? t.id : uid(),
            label: typeof t.label === 'string' ? t.label : '',
            done: t.done === true,
            /* Normalised to null, never left undefined. Every week is written
               back to Firestore verbatim and `setDoc` rejects undefined field
               values, so a task loaded from a document written before groups
               existed would otherwise fail the next save outright. */
            groupId: typeof t.groupId === 'string' && t.groupId ? t.groupId : null,
            // Tasks saved before intervals existed have no such field.
            intervalId: typeof t.intervalId === 'string' && t.intervalId ? t.intervalId : null,
            // Nor have tasks saved before the morning handover.
            top: t.top === true,
            settled: SETTLED.find((s) => s === t.settled) ?? null,
          }))
          .filter((t) => t.label.trim() !== '')
      : [];

    // Weeks saved before notes existed have no such field.
    const notes: Note[] = Array.isArray(incoming?.notes)
      ? incoming.notes
          .filter((n): n is Note => typeof n === 'object' && n !== null)
          .map((n) => ({
            id: typeof n.id === 'string' ? n.id : uid(),
            text: typeof n.text === 'string' ? n.text : '',
            // Notes saved before they could be grouped have no such field.
            groupId: typeof n.groupId === 'string' && n.groupId ? n.groupId : null,
          }))
          .filter((n) => n.text.trim() !== '')
      : [];

    return {
      id,
      label: DAY_LABELS[id],
      date: addDays(weekStart, i),
      tasks,
      notes,
    } satisfies Day;
  });

  return {
    weekStart,
    focus: typeof r.focus === 'string' ? r.focus : '',
    reward: typeof r.reward === 'string' ? r.reward : '',
    affirmation: typeof r.affirmation === 'string' ? r.affirmation : '',
    days,
  };
}
