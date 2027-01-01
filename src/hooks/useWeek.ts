import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DayId, Note, SyncState, Task, Week } from '../types';
import type { StandingNote, StandingTask } from '../lib/prefs';
import { flushPending, type WeekStore } from '../lib/storage';
import {
  addDays,
  addStandingNotes,
  createWeek,
  currentWeekStart,
  fromISODate,
  makeTask,
  mondayOf,
  standingFor,
  uid,
} from '../lib/week';
import { answersByLabel, applyHandover, settle, type HandoverPlan } from '../lib/handover';
import { useToday } from './useToday';

const SAVE_DEBOUNCE_MS = 300;

/** Lower-cased label -> group id, for the standing tasks that name a group. */
function standingGroups(standing: StandingTask[]): Map<string, string> {
  const byLabel = new Map<string, string>();
  for (const t of standing) {
    const key = t.label.trim().toLowerCase();
    if (key && t.groupId) byLabel.set(key, t.groupId);
  }
  return byLabel;
}

/**
 * The task, filed under its standing task's group — or the very same object
 * back when there is nothing to change.
 *
 * Returning the identical reference is load-bearing: it is what lets the
 * callers above tell a real reconcile from a pass that found nothing, and so
 * what keeps an idempotent sweep from scheduling a write.
 */
function fileFromStanding(task: Task, wanted: Map<string, string>): Task {
  if (task.groupId) return task;
  const groupId = wanted.get(task.label.trim().toLowerCase());
  return groupId ? { ...task, groupId } : task;
}

/**
 * One standing task's group as it was, and as it now is.
 *
 * The *pair* is what makes taking a group off a standing task work. Knowing
 * only the new value, a reconcile can either overwrite every matching task —
 * which would undo an instance you deliberately filed elsewhere this week — or
 * touch only the ones carrying no group at all, which is what it used to do,
 * and which made clearing a standing task's group change nothing whatsoever on
 * the week in front of you.
 */
export type StandingGroupChange = {
  /** Trimmed and lower-cased: tasks are matched on their text, not on an id. */
  label: string;
  from: string | null;
  to: string | null;
};

/** Which pointer on a standing item a refile follows: its group, or its interval. */
export type StandingField = 'groupId' | 'intervalId';

/**
 * The task as the edited standing task now says it should be filed, or the
 * very same object back.
 *
 * A task follows its standing task when it is either unfiled or still sitting
 * in exactly the group that standing task used to name. Anything else is
 * somewhere you put it by hand this week, and it stays there — which is the
 * one rule that lets this both file and un-file without ever overruling you.
 *
 * Identical-reference-on-no-change, for the same reason as above.
 */
function refileFromStanding<T extends Partial<Record<StandingField, string | null>>>(
  item: T,
  text: string,
  changes: Map<string, StandingGroupChange>,
  field: StandingField = 'groupId',
): T {
  const change = changes.get(text.trim().toLowerCase());
  const current = item[field] ?? null;
  if (!change || change.to === current) return item;
  if (current !== null && current !== change.from) return item;
  return { ...item, [field]: change.to };
}

function changesByLabel(edits: StandingGroupChange[]): Map<string, StandingGroupChange> {
  const changes = new Map<string, StandingGroupChange>();
  for (const edit of edits) {
    const label = edit.label.trim().toLowerCase();
    if (label) changes.set(label, { ...edit, label });
  }
  return changes;
}

/**
 * Changing a standing task's or note's group re-files what is already on the
 * board.
 *
 * Standing items are seeded only when a week is *created*, so before this the
 * mark you had just chosen reached next week and nothing you could see. The
 * reconcile itself lives in `useWeek`; what lives here is *which* standing
 * items changed, and what they changed from.
 *
 * Only the entries whose group actually moved in this edit are passed on.
 * Handing over the whole list instead would make every edit re-file every
 * match — so taking one out of a group by hand held until you next touched an
 * unrelated standing item, and then silently undid itself. Diffing means a
 * change to "water" cannot disturb "strength training".
 *
 * Both directions travel. Clearing a standing item's group used to be dropped
 * here on the grounds that a sweep must never overrule you, which meant
 * choosing "no group" left every instance on the week still wearing the old
 * mark and nothing to remove it with but seven visits to seven days. The
 * previous group goes along with the new one instead, so the reconcile can
 * leave alone anything you had moved elsewhere yourself.
 *
 * The first map seen is recorded without being applied. Prefs arrive
 * asynchronously, so every load starts as `[]` and then becomes the real list
 * — reading that as an edit would re-file on every single refresh.
 */
export function useStandingRefile(
  items: ({ label: string } & Partial<Record<StandingField, string | null>>)[],
  active: boolean,
  apply: (changes: StandingGroupChange[]) => void,
  /** The same diffing serves a standing task's interval as well as its group. */
  field: StandingField = 'groupId',
) {
  const groupMap = useMemo(() => {
    const byLabel: Record<string, string | null> = {};
    for (const item of items) {
      const key = item.label.trim().toLowerCase();
      if (key) byLabel[key] = item[field] ?? null;
    }
    return byLabel;
  }, [items, field]);

  const applied = useRef<Record<string, string | null> | null>(null);

  useEffect(() => {
    if (!active) {
      /* Forget the baseline rather than keep it. The next list to arrive
         belongs to a different session — signing in, signing out — and its
         groups are a different account's ids entirely, so diffing the two
         would file this week's items into groups that were never ours. A
         fresh sighting is the honest reading of it. */
      applied.current = null;
      return;
    }
    const previous = applied.current;
    applied.current = groupMap;
    if (previous === null) return;

    const changed: StandingGroupChange[] = [];
    for (const item of items) {
      const label = item.label.trim().toLowerCase();
      if (!label) continue;
      // A label that wasn't in the list before reads as "was in no group",
      // which is what a newly typed standing item in fact was.
      const from = previous[label] ?? null;
      const to = item[field] ?? null;
      if (from === to) continue;
      changed.push({ label, from, to });
    }
    if (changed.length > 0) apply(changed);
  }, [active, groupMap, apply, items, field]);
}

/**
 * Owns the current Week and every mutation to it.
 *
 * Writes are debounced (spec §7) but always keyed to the week they came from —
 * a pending save is flushed before switching weeks, so edits can never land on
 * the wrong week's row.
 */
export function useWeek(
  store: WeekStore,
  ready: boolean,
  defaultTasks: StandingTask[] = [],
  defaultNotes: StandingNote[] = [],
) {
  const [weekStart, setWeekStartRaw] = useState<string>(currentWeekStart);
  const [week, setWeek] = useState<Week | null>(null);
  const [previousWeek, setPreviousWeek] = useState<Week | null>(null);
  /** The week `previousWeek` was last answered for: null and "not asked yet" differ. */
  const [previousFor, setPreviousFor] = useState<string | null>(null);
  const [knownWeeks, setKnownWeeks] = useState<string[]>([]);
  /** The store `knownWeeks` was last listed from: empty and "not asked yet" differ. */
  const [listedFrom, setListedFrom] = useState<WeekStore | null>(null);
  const [loading, setLoading] = useState(true);
  const [sync, setSync] = useState<SyncState>('idle');
  const [error, setError] = useState<string | null>(null);
  /**
   * Why there is no week to show, when there isn't one.
   *
   * Kept apart from `error`, which reports a failed *save* while a perfectly
   * good week is on screen. These are different sentences to the user and the
   * app renders them in different places, so one string could not carry both.
   */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Bumped to force a re-read — the only way a tab ever sees another device. */
  const [reloadToken, setReloadToken] = useState(0);

  /**
   * The calendar week that was current when `weekStart` was last set. It tells
   * "sitting on this week" apart from "navigated here deliberately", so a tab
   * left open across Sunday midnight rolls forward instead of quietly writing
   * every later edit into last week's document.
   */
  const anchorRef = useRef(currentWeekStart());

  const weekRef = useRef<Week | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<Week | null>(null);
  const storeRef = useRef(store);
  storeRef.current = store;

  /* Mutations are refused until the store and the account agree.
     `store` flips to the cloud the instant sign-in resolves, but the week on
     screen is still the one built while signed out, and the load that would
     replace it is gated behind migration. Ticking a box in that gap saved the
     signed-out week into the account, straight over the real one written from
     another device — and migration then skipped that week precisely because a
     document already existed for it. */
  const readyRef = useRef(ready);
  readyRef.current = ready;

  /* Bumped by every mutation. The load effect samples it before its await and
     again after, so a week fetched across an edit is discarded instead of
     rendered over the top of it. */
  const editSeq = useRef(0);

  const savedFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* Read through a ref so that editing the standing-task list doesn't re-run
     the load effect and swap the week out from under an edit in progress. The
     list only ever matters at the moment a week is created. */
  const defaultsRef = useRef(defaultTasks);
  defaultsRef.current = defaultTasks;
  const defaultNotesRef = useRef(defaultNotes);
  defaultNotesRef.current = defaultNotes;

  /* ── Saving ───────────────────────────────────────────────────────────── */

  const commit = useCallback(async (toSave: Week) => {
    setSync('saving');
    try {
      await storeRef.current.saveWeek(toSave);
      setError(null);
      setSync('saved');
      if (savedFlashTimer.current) clearTimeout(savedFlashTimer.current);
      savedFlashTimer.current = setTimeout(() => setSync('idle'), 1600);
      setKnownWeeks((prev) =>
        prev.includes(toSave.weekStart)
          ? prev
          : [...prev, toSave.weekStart].sort().reverse(),
      );
    } catch (e) {
      setSync('error');
      setError(e instanceof Error ? e.message : 'Could not save.');
    }
  }, []);

  const flush = useCallback(async () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending) await commit(pending);
  }, [commit]);

  const scheduleSave = useCallback(
    (next: Week) => {
      pendingRef.current = next;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        const pending = pendingRef.current;
        pendingRef.current = null;
        if (pending) void commit(pending);
      }, SAVE_DEBOUNCE_MS);
    },
    [commit],
  );

  /* ── Loading ──────────────────────────────────────────────────────────── */

  useEffect(() => {
    if (!ready) {
      /* Clear it rather than leaving the old store's week on screen. That week
         belongs to the session being left behind — signed-out data on the way
         in, the previous account's data on the way out — and `App` renders the
         spinner while this is null, which is what actually closes the window
         `readyRef` refuses to save into. */
      weekRef.current = null;
      setWeek(null);
      setLoadError(null);
      return;
    }

    let active = true;
    setLoading(true);
    setLoadError(null);

    (async () => {
      const seq = editSeq.current;
      try {
        const existing = await storeRef.current.loadWeek(weekStart);
        // A week fetched across an edit is stale by definition — the edit is
        // newer than anything this response can contain, so render nothing.
        if (!active || editSeq.current !== seq) return;
        // A week you've navigated to but never touched is created in memory and
        // only persisted once you actually edit it.
        const resolved =
          existing ?? createWeek(weekStart, defaultsRef.current, defaultNotesRef.current);
        weekRef.current = resolved;
        setWeek(resolved);
        setError(null);
      } catch (e) {
        if (!active || editSeq.current !== seq) return;
        /* Deliberately no fallback week.
           This used to install a blank one, so a week that merely failed to
           load rendered as 0%, 0 / 0 and "nothing planned yet" — for an app
           whose entire promise is that your week is kept, the failure mode was
           indistinguishable from having lost it. Worse, that blank week was
           live: ticking anything on it scheduled a save, and the save was a
           real one, so a transient read failure could end with an empty week
           written over the account's real one.
           Leaving it null keeps `mutate` shut (it returns early without a
           week) and lets App say what actually happened. */
        weekRef.current = null;
        setWeek(null);
        setLoadError(e instanceof Error ? e.message : 'Could not load this week.');
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [weekStart, ready, store, reloadToken]);

  /* Last week, loaded alongside this one for the hero's "last week" score.
     Failure is silent and non-blocking: no previous week simply means no
     score, which is exactly right for a first-ever week. */
  useEffect(() => {
    if (!ready) {
      setPreviousWeek(null);
      setPreviousFor(null);
      return;
    }
    let active = true;
    storeRef.current
      .loadWeek(addDays(weekStart, -7))
      .then((w) => {
        if (active) setPreviousWeek(w);
      })
      .catch(() => {
        if (active) setPreviousWeek(null);
      })
      .finally(() => {
        if (active) setPreviousFor(weekStart);
      });
    return () => {
      active = false;
    };
  }, [weekStart, ready, store, reloadToken]);

  useEffect(() => {
    if (!ready) {
      setListedFrom(null);
      return;
    }
    let active = true;
    store
      .listWeekStarts()
      .then((list) => {
        if (active) setKnownWeeks(list);
      })
      .catch(() => {
        /* Non-fatal: the selector just falls back to the current week. */
      })
      .finally(() => {
        if (active) setListedFrom(store);
      });
    return () => {
      active = false;
    };
  }, [ready, store]);

  /* ── Leaving and coming back ──────────────────────────────────────────────
     Hiding flushes pending work. Returning re-reads, which is the entire
     mechanism by which one device ever sees what another one wrote — there is
     no realtime subscription, and for two devices that are never used at the
     same moment there doesn't need to be. Without this, a tab shows whatever
     it loaded at mount forever, and the next click uploads that stale snapshot
     over the newer week. */
  useEffect(() => {
    const onHide = () => {
      const pending = pendingRef.current;
      // Clear both, or a tab frozen inside the 300ms debounce window wakes up
      // and re-uploads its pre-freeze snapshot over newer work.
      pendingRef.current = null;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (pending) void commit(pending);
    };

    const onShow = () => {
      // Never clobber an edit that hasn't been written yet.
      if (pendingRef.current || timerRef.current) return;

      const nowWeek = currentWeekStart();
      if (nowWeek !== anchorRef.current) {
        const wasSittingOnCurrent = weekStart === anchorRef.current;
        anchorRef.current = nowWeek;
        if (wasSittingOnCurrent) {
          setWeekStartRaw(nowWeek); // Re-reads via the load effect.
          return;
        }
      }

      void flushPending().finally(() => setReloadToken((n) => n + 1));
    };

    const onVisibility = () => (document.hidden ? onHide() : onShow());

    window.addEventListener('beforeunload', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onShow);
    return () => {
      window.removeEventListener('beforeunload', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onShow);
    };
  }, [commit, weekStart]);

  /* The same rollover `onShow` does, driven by the clock rather than by a
     focus event. `onShow` covers the tab you come back to; this covers the one
     you never leave. Sitting on Sunday's week at 23:59 with the window focused
     used to mean every edit after midnight was written into the week that had
     just ended. Its own `useToday` subscription keeps the hook self-contained
     — the timer is one `setTimeout`, and both copies agree by construction. */
  const clockToday = useToday();
  useEffect(() => {
    const nowWeek = currentWeekStart();
    if (nowWeek === anchorRef.current) return;
    const wasSittingOnCurrent = weekStart === anchorRef.current;
    anchorRef.current = nowWeek;
    // Only follow the calendar if you hadn't deliberately navigated away.
    if (wasSittingOnCurrent) setWeekStartRaw(nowWeek);
  }, [clockToday, weekStart]);

  /* ── Mutations ────────────────────────────────────────────────────────── */

  const mutate = useCallback(
    (fn: (w: Week) => Week) => {
      const current = weekRef.current;
      // `ready` matters as much as the week itself here: see readyRef above.
      if (!current || !readyRef.current) return;

      /* Computed before `editSeq` moves, so a mutation that turns out to be a
         no-op is free. Reconciling groups from the standing tasks runs on a
         schedule nobody asked for, and without this it would bump the edit
         sequence (discarding an in-flight load) and schedule a write on every
         pass. `fn` is pure, so running it early costs nothing. */
      const next = fn(current);
      if (next === current) return;

      editSeq.current += 1;
      weekRef.current = next;
      setWeek(next);
      scheduleSave(next);
    },
    [scheduleSave],
  );

  const mapDay = useCallback(
    (dayId: DayId, fn: (tasks: Task[]) => Task[]) =>
      mutate((w) => ({
        ...w,
        days: w.days.map((d) => (d.id === dayId ? { ...d, tasks: fn(d.tasks) } : d)),
      })),
    [mutate],
  );

  const toggleTask = useCallback(
    (dayId: DayId, taskId: string) =>
      mapDay(dayId, (tasks) =>
        tasks.map((t) =>
          t.id === taskId && t.label.trim() !== '' ? { ...t, done: !t.done } : t,
        ),
      ),
    [mapDay],
  );

  const setTaskLabel = useCallback(
    (dayId: DayId, taskId: string, label: string) =>
      mapDay(dayId, (tasks) =>
        tasks.map((t) =>
          // Clearing a label empties the row, so its checkmark must go too —
          // otherwise a blank row could carry a stale `done`.
          t.id === taskId ? { ...t, label, done: label.trim() === '' ? false : t.done } : t,
        ),
      ),
    [mapDay],
  );

  /** Returns the new row's id so the caller can focus it immediately. */
  const addTask = useCallback(
    (
      dayId: DayId,
      label = '',
      groupId: string | null = null,
      intervalId: string | null = null,
    ) => {
      const task = makeTask(label, groupId, intervalId);
      mapDay(dayId, (tasks) => [...tasks, task]);
      return task.id;
    },
    [mapDay],
  );

  const mapNotes = useCallback(
    (dayId: DayId, fn: (notes: Note[]) => Note[]) =>
      mutate((w) => ({
        ...w,
        days: w.days.map((d) => (d.id === dayId ? { ...d, notes: fn(d.notes) } : d)),
      })),
    [mutate],
  );

  /** Returns the new note's id so the caller can focus it. */
  const addNote = useCallback(
    (dayId: DayId) => {
      const id = uid();
      mapNotes(dayId, (notes) => [...notes, { id, text: '', groupId: null }]);
      return id;
    },
    [mapNotes],
  );

  const setNoteText = useCallback(
    (dayId: DayId, noteId: string, text: string) =>
      mapNotes(dayId, (notes) => notes.map((n) => (n.id === noteId ? { ...n, text } : n))),
    [mapNotes],
  );

  const setNoteGroup = useCallback(
    (dayId: DayId, noteId: string, groupId: string | null) =>
      mapNotes(dayId, (notes) => notes.map((n) => (n.id === noteId ? { ...n, groupId } : n))),
    [mapNotes],
  );

  const removeNote = useCallback(
    (dayId: DayId, noteId: string) =>
      mapNotes(dayId, (notes) => notes.filter((n) => n.id !== noteId)),
    [mapNotes],
  );

  /**
   * Moves one task into a group, or out of every group with `null`.
   *
   * The task keeps its id, so this is a genuine re-file rather than a
   * delete-and-recreate — a checked task stays checked, and it stays exactly
   * where it was in the day's order.
   */
  const setTaskGroup = useCallback(
    (dayId: DayId, taskId: string, groupId: string | null) =>
      mapDay(dayId, (tasks) => tasks.map((t) => (t.id === taskId ? { ...t, groupId } : t))),
    [mapDay],
  );

  /**
   * Files one task into an interval — or back to the unsorted list with
   * `null` — and puts it at a particular place there.
   *
   * This is what a drag lands as. `beforeId` is the task it was dropped above;
   * null drops it at the end of that interval. The day's array is one list and
   * the card sorts it by interval as it renders, so "the end of the interval"
   * is simply the end of the array: whatever order the interval's own tasks
   * are in, this one comes after them.
   *
   * One mutation, so a drag is one save. Dropping a task back exactly where it
   * was returns the week unchanged and writes nothing.
   */
  const placeTask = useCallback(
    (dayId: DayId, taskId: string, intervalId: string | null, beforeId: string | null) =>
      mapDay(dayId, (tasks) => {
        const from = tasks.findIndex((t) => t.id === taskId);
        if (from === -1 || beforeId === taskId) return tasks;
        const task = tasks[from];
        const rest = tasks.filter((t) => t.id !== taskId);
        const at = beforeId ? rest.findIndex((t) => t.id === beforeId) : -1;
        const placed = task.intervalId === intervalId ? task : { ...task, intervalId };
        const next =
          at === -1 ? [...rest, placed] : [...rest.slice(0, at), placed, ...rest.slice(at)];
        const same = next.every((t, i) => t === tasks[i]);
        return same ? tasks : next;
      }),
    [mapDay],
  );

  const removeTask = useCallback(
    (dayId: DayId, taskId: string) =>
      mapDay(dayId, (tasks) => tasks.filter((t) => t.id !== taskId)),
    [mapDay],
  );

  /**
   * Sends one task to another day of the same week.
   *
   * The row is moved, not copied and retyped: it keeps its id, its text, its
   * group and its checkmark, so a half-finished thing that turns out to belong
   * on Thursday arrives on Thursday still half finished. Deleting it and
   * writing it again was the only way to say this before, and that lost all
   * three.
   *
   * Both days are rewritten inside one `mutate`, which is what makes the move
   * a single save rather than a delete that lands and an add that might not.
   * A missing task, or a move onto the day it is already on, returns the week
   * unchanged so nothing is written at all.
   */
  const moveTask = useCallback(
    (fromDayId: DayId, taskId: string, toDayId: DayId) =>
      mutate((w) => {
        if (fromDayId === toDayId) return w;
        const task = w.days
          .find((d) => d.id === fromDayId)
          ?.tasks.find((t) => t.id === taskId);
        if (!task || task.label.trim() === '') return w;
        return {
          ...w,
          days: w.days.map((d) => {
            if (d.id === fromDayId) return { ...d, tasks: d.tasks.filter((t) => t.id !== taskId) };
            // Appended rather than inserted: the end of a day's list is where
            // everything else you add to it goes.
            // What it meant to the day it left stays behind with that day.
            if (d.id === toDayId)
              return { ...d, tasks: [...d.tasks, { ...task, top: false, settled: null }] };
            return d;
          }),
        };
      }),
    [mutate],
  );

  /**
   * Carries out a morning handover (`lib/handover.ts`) in one save.
   *
   * Last week's own document is touched only to mark what was answered as
   * settled, so its tasks are not asked about again. It is read afresh rather
   * than taken from `previousWeek`, which may be as old as the tab.
   */
  const handOver = useCallback(
    (plan: HandoverPlan) => {
      const last = previousWeek;
      mutate((w) => applyHandover(w, last, plan));

      const answers = answersByLabel(plan);
      if (!last || answers.size === 0) return;
      void (async () => {
        try {
          const fresh = (await storeRef.current.loadWeek(last.weekStart)) ?? last;
          const next = settle(fresh, answers, plan.date);
          if (next === fresh) return;
          setPreviousWeek(next);
          await storeRef.current.saveWeek(next);
        } catch {
          /* Offline. `saveWeek` has kept it locally and flagged it for retry. */
        }
      })();
    },
    [mutate, previousWeek],
  );

  const setMeta = useCallback(
    (patch: Partial<Pick<Week, 'focus' | 'reward' | 'affirmation'>>) =>
      mutate((w) => ({ ...w, ...patch })),
    [mutate],
  );

  /**
   * Adds the standing tasks to the days they are set for in the week currently
   * open, skipping any a day already has. Days a task excludes are left
   * untouched rather than having it removed: this only ever adds.
   *
   * `fromDate` skips earlier days, so a routine added on Wednesday doesn't
   * land on Monday as two days already missed.
   */
  const applyStandingTasks = useCallback(
    (standing: StandingTask[], fromDate?: string) =>
      mutate((w) => {
        // Built once, not once per task: it was being rebuilt inside the map
        // below, so a week of seventy rows rebuilt the same Map seventy times.
        const wanted = standingGroups(standing);
        let changed = false;
        const days = w.days.map((day) => {
          if (fromDate && day.date < fromDate) return day;
          /* Existing rows are filed before the missing ones are added. A
             task the week already holds is exactly the case "add these" used
             to skip entirely, so setting a group on a standing task did
             nothing for the routine already on the board. Filing a row is
             not adding one, so the "only ever adds" promise above is
             intact. */
          const existing = day.tasks.map((task) => fileFromStanding(task, wanted));
          const have = new Set(existing.map((t) => t.label.trim().toLowerCase()));
          const missing = standingFor(standing, day.id)
            .map((t) => ({ ...t, label: t.label.trim() }))
            .filter((t) => t.label && !have.has(t.label.toLowerCase()))
            .map((t) => makeTask(t.label, t.groupId, t.intervalId));
          if (!missing.length && existing.every((t, i) => t === day.tasks[i])) return day;
          changed = true;
          return { ...day, tasks: [...existing, ...missing] };
        });
        // Unchanged in, unchanged out, so `mutate` skips the write.
        return changed ? { ...w, days } : w;
      }),
    [mutate],
  );

  /**
   * Adds standing notes to every day they are set for, from the current week
   * on: the week on screen, and later weeks that are already saved.
   *
   * Earlier days of this week are included, unlike tasks: a note has no
   * checkbox, so it cannot read as missed. Saved later weeks are included
   * because seeding only reaches a week as it is created. Past weeks are left
   * as they were.
   */
  const applyStandingNotes = useCallback(
    async (standing: StandingNote[], today: string) => {
      const store = storeRef.current;
      const from = mondayOf(fromISODate(today));
      const fill = (w: Week) => (w.weekStart < from ? w : addStandingNotes(w, standing));

      mutate(fill);

      const saved = await store.listWeekStarts().catch(() => [] as string[]);
      for (const weekStart of saved) {
        if (weekStart < from) continue;
        // Through `mutate` when open, or its own debounced save would undo this.
        if (weekRef.current?.weekStart === weekStart) {
          mutate(fill);
          continue;
        }
        try {
          const week = await store.loadWeek(weekStart);
          const next = week && fill(week);
          if (next && next !== week) await store.saveWeek(next);
        } catch {
          /* Offline. `saveWeek` has kept it locally and flagged it for retry. */
        }
      }
    },
    [mutate],
  );

  /**
   * Re-files tasks that are already on the board to follow a standing task
   * whose group just changed — without adding, removing or renaming anything.
   *
   * Standing tasks are only ever seeded when a week is *created*, so a group
   * added to one afterwards reached nothing that already existed: you set the
   * mark, and the week you were looking at didn't change. That is what this
   * closes, in both directions — setting a group files the tasks already
   * there, and taking it off again clears them. Un-filing was previously left
   * out on the grounds that a sweep should never overrule you, but the sweep
   * is given the *previous* group now (see `StandingGroupChange`), so it can
   * tell "still where the routine put it" from "moved here by hand" and only
   * ever touches the first.
   *
   * Returns the week unchanged when there is nothing to do, which is what lets
   * `mutate` skip the write.
   */
  const applyStandingGroups = useCallback(
    (edits: StandingGroupChange[]) =>
      mutate((w) => {
        const changes = changesByLabel(edits);
        if (changes.size === 0) return w;

        let changed = false;
        const days = w.days.map((day) => {
          let dayChanged = false;
          const tasks = day.tasks.map((task) => {
            const filed = refileFromStanding(task, task.label, changes);
            if (filed !== task) dayChanged = true;
            return filed;
          });
          if (!dayChanged) return day;
          changed = true;
          return { ...day, tasks };
        });
        return changed ? { ...w, days } : w;
      }),
    [mutate],
  );

  /**
   * `applyStandingGroups` for intervals: a standing task moved to another
   * interval takes the tasks it seeded with it, and leaves alone any you had
   * dragged somewhere else yourself.
   */
  const applyStandingIntervals = useCallback(
    (edits: StandingGroupChange[]) =>
      mutate((w) => {
        const changes = changesByLabel(edits);
        if (changes.size === 0) return w;

        let changed = false;
        const days = w.days.map((day) => {
          const tasks = day.tasks.map((task) =>
            refileFromStanding(task, task.label, changes, 'intervalId'),
          );
          if (tasks.every((task, i) => task === day.tasks[i])) return day;
          changed = true;
          return { ...day, tasks };
        });
        return changed ? { ...w, days } : w;
      }),
    [mutate],
  );

  /** `applyStandingGroups` for calendar notes, matched on their text. */
  const applyStandingNoteGroups = useCallback(
    (edits: StandingGroupChange[]) =>
      mutate((w) => {
        const changes = changesByLabel(edits);
        if (changes.size === 0) return w;

        let changed = false;
        const days = w.days.map((day) => {
          const notes = day.notes.map((note) => refileFromStanding(note, note.text, changes));
          if (notes.every((note, i) => note === day.notes[i])) return day;
          changed = true;
          return { ...day, notes };
        });
        return changed ? { ...w, days } : w;
      }),
    [mutate],
  );

  /** Clears every checkmark for the week. Task text is preserved (spec §7). */
  const clearChecks = useCallback(
    () =>
      mutate((w) => ({
        ...w,
        days: w.days.map((d) => ({
          ...d,
          tasks: d.tasks.map((t) => ({ ...t, done: false })),
        })),
      })),
    [mutate],
  );

  /* ── Navigation ───────────────────────────────────────────────────────── */

  const goToWeek = useCallback(
    (next: string) => {
      if (next === weekStart) return;
      void flush();
      setWeekStartRaw(next);
    },
    [flush, weekStart],
  );

  /** Re-run the load. The one way out of `loadError` without a full reload. */
  const retry = useCallback(() => setReloadToken((n) => n + 1), []);

  return {
    week,
    previousWeek,
    /** False until last week has been looked for, found or not. */
    previousReady: previousFor === weekStart,
    weekStart,
    knownWeeks,
    /** False until the saved weeks have been listed, or listing them failed. */
    knownWeeksReady: listedFrom === store,
    loading,
    sync,
    error,
    loadError,
    retry,
    goToWeek,
    toggleTask,
    setTaskLabel,
    addTask,
    removeTask,
    moveTask,
    placeTask,
    setTaskGroup,
    setMeta,
    handOver,
    clearChecks,
    applyStandingTasks,
    applyStandingNotes,
    applyStandingGroups,
    applyStandingIntervals,
    applyStandingNoteGroups,
    addNote,
    setNoteText,
    setNoteGroup,
    removeNote,
    flush,
  };
}
