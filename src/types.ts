export type Task = {
  id: string;
  label: string;
  done: boolean;
  /**
   * The group this task belongs to, or null. Points at a `TaskGroup.id` in the
   * account's prefs — groups outlive any one week, so they can't live in the
   * week document, and a task carrying the group's name or icon inline would
   * mean renaming "School" had to rewrite every week you ever wrote.
   *
   * `null` rather than optional on purpose: these objects are written straight
   * into a Firestore document, and `setDoc` rejects `undefined` outright. An
   * unassigned task must therefore carry an explicit null, not a missing key.
   * A pointer at a group that has since been deleted simply renders as
   * ungrouped — see `groupById` in `lib/prefs.ts`.
   */
  groupId: string | null;
  /**
   * The interval of the day this task sits in — morning, school, evening — or
   * null for the unsorted list at the top. Points at an `Interval.id` in the
   * account's prefs, by the same reasoning as `groupId`, and with the same
   * null-never-undefined contract. A pointer at an interval that has since
   * been deleted renders as unsorted.
   */
  intervalId: string | null;
  /** One of the few things picked in the morning as what this day is for. */
  top: boolean;
  /**
   * How a morning handover answered this task, or null if none has.
   *
   * The task stays on its own day, unticked, so that day's score goes on
   * saying what happened: carrying three tasks out of Tuesday must not turn
   * Tuesday's 3/6 into a perfect 3/3. It only stops being owed, so the pace
   * curve and later handovers pass over it.
   *
   * The two differ in the week's totals. A carried task is counted where it
   * went, and not here as well; one let go is still counted here, as a thing
   * that was planned and not done.
   */
  settled: Settled | null;
};

export type Settled = 'carried' | 'let-go';

/** Something to remember on a day. Not a task: it has no checkbox and no count. */
export type Note = {
  id: string;
  text: string;
  /** Same contract as `Task.groupId`: null when unfiled, never undefined. */
  groupId: string | null;
};

export type Day = {
  id: DayId;
  label: string;
  /** ISO date (YYYY-MM-DD) of this specific day. Display formatting is derived. */
  date: string;
  tasks: Task[];
  notes: Note[];
};

export type DayId = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export type Week = {
  /** ISO date (YYYY-MM-DD) of the Monday that starts this week. Primary key. */
  weekStart: string;
  focus: string;
  reward: string;
  affirmation: string;
  days: Day[];
};

/** Where the current session's data lives. */
export type StorageKind = 'local' | 'cloud';

export type SyncState = 'idle' | 'saving' | 'saved' | 'error';
