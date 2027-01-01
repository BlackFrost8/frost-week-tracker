import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DayId } from './types';
import type { IconId } from './lib/icons';
import {
  MAX_GROUPS,
  makeGroup,
  type Interval,
  type LongTermGoal,
  type StandingNote,
  type StandingTask,
  type TaskGroup,
} from './lib/prefs';
import { useAuth, signOut } from './hooks/useAuth';
import { useClickRipple } from './hooks/useClickRipple';
import { usePrivacyBlur } from './hooks/usePrivacyBlur';
import { usePrefs } from './hooks/usePrefs';
import { useTheme } from './hooks/useTheme';
import { useStandingRefile, useWeek } from './hooks/useWeek';
import { useUpcomingWeeks } from './hooks/useUpcomingWeeks';
import { confirmOwner, deleteAccountAndData, downloadJson } from './lib/account';
import {
  cloudStore,
  clearAccountCache,
  flushPending,
  forgetAccountOnDevice,
  localStore,
  migrateLocalToCloud,
} from './lib/storage';
import { clearLocalPrefs, flushPrefs } from './lib/prefs';
import { DAY_IDS, completionPct, groupTotals, leftCount, weekOverallPct } from './lib/week';
import { chimeEnabled, playChime } from './lib/chime';
import { MORNING_HOUR, openingOf, type HandoverPlan } from './lib/handover';
import { useToday } from './hooks/useToday';
import { paintFavicon } from './lib/favicon';
import { AmbientBackground } from './components/AmbientBackground';
import { Header } from './components/Header';
import { IntentPanel } from './components/IntentPanel';
import { HeroPanel } from './components/HeroPanel';
import { PaceCurve } from './components/PaceCurve';
import { WeekStrip } from './components/WeekStrip';
import { DayCard } from './components/DayCard';
import { GoalPanel } from './components/GoalPanel';
import { GroupPanel } from './components/GroupPanel';
import { AccountDialog } from './components/AccountDialog';
import { GroupDialog } from './components/GroupDialog';
import { HandoverDialog } from './components/HandoverDialog';
import { IntervalDialog } from './components/IntervalDialog';
import { InfoDialog } from './components/InfoDialog';
import { PrivacyCurtain } from './components/PrivacyCurtain';
import { SettingsButton } from './components/SettingsButton';
import { ThemeDialog } from './components/ThemeDialog';
import { Tour, type TourStage } from './components/Tour';
import { markTourSeenOnDevice, tourSeenOnDevice } from './lib/tour';

export default function App() {
  useClickRipple();

  // Lifted out of ThemeDialog: the header's wordmark renders the theme's
  // name, so both need the same instance of that state.
  const theme = useTheme();

  /* Owned here rather than inside the curtain: the account dialog's button
     needs to raise it, and the app wrapper below needs to go inert. */
  const { blurred, toggle: toggleBlur, hide: hideScreen } = usePrivacyBlur();

  const { mode, profile, refresh: refreshAccount } = useAuth();
  const [accountOpen, setAccountOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [intervalsOpen, setIntervalsOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  /* One decision per visit. Without it, finishing the tour writes `tourDone`,
     which re-renders with a fresh answer to "should this be shown", and the
     effect below would be free to reach the opposite conclusion on the way
     back down. */
  const [tourAsked, setTourAsked] = useState(false);
  const [migratedUid, setMigratedUid] = useState<string | null>(null);

  /**
   * What the group dialog is currently for.
   *
   * `assignTo` is the whole reason this is a shape rather than a boolean: the
   * dialog is reachable from the picker on a task row, and a group made from
   * there has to end up holding that task. Without it, making a group mid-flow
   * meant creating it, closing the dialog, reopening the picker and choosing
   * the thing you had just made — three steps to finish one.
   */
  const [groupEdit, setGroupEdit] = useState<
    | {
        mode: 'new';
        assignTo: { dayId: DayId; taskId: string } | { dayId: DayId; noteId: string } | null;
      }
    | { mode: 'edit'; group: TaskGroup }
    | null
  >(null);

  const signedIn = mode === 'signed-in';
  const uid = profile?.uid ?? null;
  const store = useMemo(() => (signedIn ? cloudStore : localStore), [signedIn]);

  /**
   * Nothing loads until migration for this account has finished. Without the
   * gate, `useWeek`'s load effect (registered first, because the hook is
   * called above the migration effect) would read an empty account, build a
   * blank starter week, and the next click would upload it straight over the
   * weeks migration had just moved in.
   */
  const migrationDone = !signedIn || migratedUid === uid;
  const authSettled = mode !== 'loading' && migrationDone;

  // Standing tasks have to be known before a week is created, or a brand-new
  // week gets built empty and never picks them up.
  const { prefs, prefsReady, updatePrefs } = usePrefs(authSettled, uid);
  const ready = authSettled && prefsReady;

  const {
    week,
    previousWeek,
    previousReady,
    weekStart,
    knownWeeks,
    knownWeeksReady,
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
  } = useWeek(store, ready, prefs.defaultTasks, prefs.defaultNotes);


  /* Weeks built while signed out are pulled into the account on first sign-in.
     It is deliberately silent: being signed in is the whole promise that your
     work is kept, so announcing that it worked invites the reader to wonder
     when it doesn't. The only visible outcome is the weeks simply being there. */
  useEffect(() => {
    if (!signedIn || !uid || migratedUid === uid) return;
    let active = true;
    migrateLocalToCloud()
      .catch(() => {
        /* Offline, or the rules aren't published yet. The local copy is
           untouched and the flag is never set, so the next sign-in retries. */
      })
      .finally(() => {
        // Opens the gate either way: a failed migration must not wedge the app.
        if (active) setMigratedUid(uid);
      });
    return () => {
      active = false;
    };
  }, [signedIn, uid, migratedUid]);

  /* Stable identities: `StandingTasks` debounces on a 600ms timer, and a
     callback that changed on every render would re-arm the timer each time
     saving lifted state back up here. */
  const saveDefaultTasks = useCallback(
    (defaultTasks: StandingTask[]) => void updatePrefs({ defaultTasks }),
    [updatePrefs],
  );
  const saveDefaultNotes = useCallback(
    (defaultNotes: StandingNote[]) => void updatePrefs({ defaultNotes }),
    [updatePrefs],
  );
  const saveAvatar = useCallback(
    (avatar: string | null) => void updatePrefs({ avatar }),
    [updatePrefs],
  );
  const saveGroups = useCallback(
    (groups: TaskGroup[]) => void updatePrefs({ groups }),
    [updatePrefs],
  );
  const saveIntervals = useCallback(
    (intervals: Interval[]) => void updatePrefs({ intervals }),
    [updatePrefs],
  );
  const toggleIntervals = useCallback(
    (intervalsOn: boolean) => void updatePrefs({ intervalsOn }),
    [updatePrefs],
  );
  const saveGoals = useCallback(
    (goals: LongTermGoal[]) => void updatePrefs({ goals }),
    [updatePrefs],
  );

  /* Stable, because the dialogs manage focus and a changing handler identity
     is a reason to re-run that. `useDialog` no longer depends on these, so
     this is belt-and-braces rather than the fix — but an inline arrow here is
     precisely what made the theme-name box unusable, and there is no reason
     to leave the trap armed for the next effect that needs one of these. */
  const closeAccount = useCallback(() => setAccountOpen(false), []);
  /* Settings closes as the interval list opens: two dialogs stacked would each
     try to hold focus and each restore it on close. */
  const editIntervals = useCallback(() => {
    setThemeOpen(false);
    setIntervalsOpen(true);
  }, []);
  const closeIntervals = useCallback(() => setIntervalsOpen(false), []);
  const openTheme = useCallback(() => setThemeOpen(true), []);
  const closeTheme = useCallback(() => setThemeOpen(false), []);
  const closeGroupEdit = useCallback(() => setGroupEdit(null), []);

  const openEditGroup = useCallback(
    (group: TaskGroup) => setGroupEdit({ mode: 'edit', group }),
    [],
  );

  /**
   * The tour is offered exactly once, to somebody who has not had it.
   *
   * Both records are consulted and either one settles it: the account knows
   * across devices, the device knows before there is an account. Asked only
   * once `ready` is true, because until prefs have loaded `tourDone` is
   * `false` by default rather than by fact, and starting on that would run the
   * tour over the top of every returning user's week.
   */
  useEffect(() => {
    if (!ready || tourAsked) return;
    setTourAsked(true);
    if (!prefs.tourDone && !tourSeenOnDevice()) setTourOpen(true);
  }, [ready, tourAsked, prefs.tourDone]);

  /* Exit and finish are the same event. Somebody who leaves at step one has
     decided about the tour just as much as somebody who read it through, and
     asking them again next Tuesday would be ignoring the answer they gave. */
  const closeTour = useCallback(() => {
    setTourOpen(false);
    markTourSeenOnDevice();
    void updatePrefs({ tourDone: true });
  }, [updatePrefs]);

  const replayTour = useCallback(() => setTourOpen(true), []);

  /**
   * The two screens the tour walks into, opened and closed by whichever step
   * is showing.
   *
   * Exclusive by construction: every dialog is set on every call, so moving
   * off a staged step closes what that step opened without the step having to
   * know what came before it. `null` is the end of the tour, and closes all of
   * them. Nothing else can be open at the time, since the tour is what the
   * user has been clicking.
   */
  const stageTour = useCallback((stage: TourStage | null) => {
    setGroupEdit(stage === 'group' ? { mode: 'new', assignTo: null } : null);
    setThemeOpen(stage === 'theme');
  }, []);

  /* The cap is enforced here rather than by letting the save fall on the floor:
     `normalise` slices the stored list, so a thirteenth group would be built,
     briefly assigned to a task, and then silently vanish on the next load. */
  const canAddGroup = prefs.groups.length < MAX_GROUPS;

  /* Read only when some group actually reports across weeks, so an account
     that never turns the option on issues no extra reads at all. */
  const carriesAcross = prefs.groups.some((g) => g.carryAcross);
  const upcomingWeeks = useUpcomingWeeks(store, ready, knownWeeks, weekStart, carriesAcross);

  // Not `todayISO()` during render: that is right only until midnight, and a
  // tab left focused overnight never re-rendered to notice. See useToday.
  const today = useToday();
  const morning = useToday(MORNING_HOUR);
  const todayDay = week?.days.find((d) => d.date === today) ?? null;

  /**
   * The strip selects; the card shows. On a week that doesn't contain today
   * there is still always a focal card — Monday is simply what's selected.
   *
   * Seeded to the current weekday rather than to Monday. The first week shown
   * is always the current one, so starting on Monday meant rendering the wrong
   * card and correcting it in the effect below one frame later, which was
   * visible as a flash.
   */
  const [selected, setSelected] = useState<DayId>(() => DAY_IDS[(new Date().getDay() + 6) % 7]);

  /* Depend on the day's ID and a boolean, never on `week` or `todayDay`
     themselves.

     Every edit rebuilds the week — `mutate` returns a new object — and
     `todayDay` is a fresh `.find()` result on top of that, so both change
     identity on each keystroke while meaning exactly the same thing. Naming
     them here re-ran this effect after every edit and reset the selection,
     which is why adding a task to any day other than today threw you back to
     today mid-sentence. The ID is a string: it only changes when the day
     genuinely does, including over midnight. */
  const todayId = todayDay?.id ?? null;
  const weekLoaded = week !== null;

  useEffect(() => {
    // Not while the week is still loading. `todayId` is null until it lands,
    // so an unguarded run reads that as "this week has no today" and falls
    // back to Monday — overwriting the correct seed above, and then correcting
    // itself once the week arrives. The card in between is a real render.
    if (!weekLoaded) return;
    setSelected(todayId ?? 'mon');
  }, [weekLoaded, weekStart, todayId]);

  /* ── The morning handover ─────────────────────────────────────────────────
     Offered by itself once a day, and by hand from the day card after that. */
  const [handover, setHandover] = useState<'offered' | 'asked' | null>(null);
  const handoverSettledFor = useRef<string | null>(null);
  const hasToday = todayId !== null;
  const handedOverToday = prefs.handedOver === today;

  /**
   * Decided once per day rather than derived on every render.
   *
   * The answer depends on whether any earlier day had something on it, and a
   * first-day user can make that true at any moment by writing a task on
   * yesterday. Derived, this dialog would have opened over the top of them
   * mid-sentence. So the question is put once, as the day's data arrives, and
   * a day with nothing behind it is simply recorded as begun.
   */
  useEffect(() => {
    if (!ready) {
      // The next list belongs to another session: signing in, signing out.
      handoverSettledFor.current = null;
      setHandover(null);
      return;
    }
    if (!week || !hasToday || !previousReady || !tourAsked || tourOpen) return;
    // Before the morning it is still last night, whatever the date says.
    if (morning !== today || handoverSettledFor.current === today) return;
    const saved = knownWeeksReady ? knownWeeks : null;
    const opening = openingOf(week, previousWeek, today, prefs.handedOver, saved);
    if (opening === 'wait') return;
    handoverSettledFor.current = today;
    if (handedOverToday) return;

    if (opening === 'offer') setHandover('offered');
    else void updatePrefs({ handedOver: today });
  }, [
    ready,
    week,
    hasToday,
    previousReady,
    previousWeek,
    tourAsked,
    tourOpen,
    morning,
    today,
    handedOverToday,
    prefs.handedOver,
    knownWeeks,
    knownWeeksReady,
    updatePrefs,
  ]);

  /* Another device may have begun today already, and this tab only hears of it
     a moment after coming back into view. One opened by hand stays open. */
  useEffect(() => {
    if (handedOverToday) setHandover((h) => (h === 'offered' ? null : h));
  }, [handedOverToday]);

  /* Closing it unanswered is an answer, as it is for the tour. It comes back
     tomorrow, and the card keeps a way in until then. */
  const closeHandover = useCallback(() => {
    setHandover(null);
    void updatePrefs({ handedOver: today });
  }, [updatePrefs, today]);

  const startDay = (plan: HandoverPlan) => {
    handOver(plan);
    closeHandover();
    if (todayId) setSelected(todayId);
  };

  const planDay = useCallback(() => setHandover('asked'), []);

  // One dialog at a time; this one waits its turn rather than stacking.
  const handoverOpen =
    handover !== null &&
    hasToday &&
    !(accountOpen || themeOpen || intervalsOpen || tourOpen || blurred || groupEdit);

  /* ── The end of the day ───────────────────────────────────────────────────
     Raised by the tick that finishes today, not by watching the counts: those
     also reach zero when the last open task is deleted or moved away, and when
     a week finished on another device loads. */
  const [sealing, setSealing] = useState(false);
  const sealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (sealTimer.current) clearTimeout(sealTimer.current);
    },
    [],
  );
  const sealDay = () => {
    setSealing(true);
    if (sealTimer.current) clearTimeout(sealTimer.current);
    sealTimer.current = setTimeout(() => setSealing(false), 1600);
    if (chimeEnabled()) playChime();
  };

  useStandingRefile(prefs.defaultTasks, ready && weekLoaded, applyStandingGroups);
  useStandingRefile(
    prefs.defaultTasks,
    ready && weekLoaded,
    applyStandingIntervals,
    'intervalId',
  );
  useStandingRefile(prefs.defaultNotes, ready && weekLoaded, applyStandingNoteGroups);

  /* The tab carries the app's identity, and the app's identity is whatever the
     theme is called — including a name typed by hand in the advanced picker.
     A second, fixed title sitting in the tab was just a older name for the
     same thing. */
  const tabName = theme.name.trim();
  useEffect(() => {
    document.title = tabName || 'Week tracker';
  }, [tabName]);

  /* The ring in the tab is the same number as the ring on the page. Redrawn
     from the week rather than stored, so it cannot drift from the checkboxes,
     and in the theme's own accent so the tab matches the screen.

     Deliberately outside the `if (!week)` early return below — hooks cannot be
     called conditionally, and the loading state still wants a sane icon. */
  const ringPct = todayDay ? completionPct(todayDay) : week ? weekOverallPct(week) : 0;
  useEffect(() => {
    paintFavicon(ringPct, theme.spec.accent, theme.spec.primary);
  }, [ringPct, theme.spec.accent, theme.spec.primary]);

  /**
   * Everything this account left on this device goes with it.
   *
   * Nothing used to be removed at all, so the mirrored weeks, their focus and
   * reward and affirmation lines, the standing tasks and the profile photo all
   * stayed readable in devtools by whoever sat down next. On a shared school
   * Chromebook that is the realistic exposure, and the uid scoping never
   * addressed it — it keeps one account's data off the *screen*, which is not
   * the same as it being gone.
   *
   * Order is load-bearing. Every write path reads `auth.currentUser`, so all
   * three flushes have to happen while the session still exists; and each
   * clear is refused unless its flush confirmed the cloud has the work, since
   * the device copy is the only other copy. Work that could not be uploaded is
   * therefore deliberately left behind rather than destroyed to tidy up.
   */
  const handleSignOut = async () => {
    const leaving = uid;

    await flush();
    await flushPending().catch(() => 0);
    const prefsSaved = await flushPrefs().then(
      () => true,
      () => false,
    );

    await signOut();

    if (leaving) {
      clearAccountCache(leaving);
      if (prefsSaved) clearLocalPrefs(leaving);
    }
  };

  /**
   * Every week this account or device holds, plus its settings, as one JSON
   * file. Reads through the active store, so it works signed in or out.
   */
  const handleExport = async () => {
    await flush();
    const starts = await store.listWeekStarts();
    const weeks = (await Promise.all(starts.map((w) => store.loadWeek(w).catch(() => null))))
      .filter((w) => w !== null)
      .sort((a, b) => a.weekStart.localeCompare(b.weekStart));
    downloadJson(`frost-week-tracker-${today}.json`, {
      app: 'frost-week-tracker',
      exportedAt: new Date().toISOString(),
      account: profile ? { email: profile.email, name: profile.name } : null,
      prefs,
      weeks,
    });
  };

  /**
   * Deletes the account and everything in it, then forgets it on this device.
   *
   * `confirmOwner` is first, with nothing awaited before it, because a Google
   * account confirms through a popup and a popup that opens after an await is
   * blocked. Pending writes are flushed next so none of them lands after the
   * data is gone and quietly recreates a week in a deleted account.
   */
  const handleDeleteAccount = async (password: string | null) => {
    const leaving = uid;
    await confirmOwner(password);
    await flush();
    await flushPrefs().catch(() => {});
    await deleteAccountAndData();
    if (leaving) {
      forgetAccountOnDevice(leaving);
      clearLocalPrefs(leaving);
    }
  };

  /* A week that could not be fetched is not a week with nothing in it. Saying
     so plainly matters more here than anywhere else in the app: the blank
     week this used to render was the exact picture of the thing the user is
     most afraid of. The reassurance is also true — nothing is deleted on a
     failed read, and the week is still in the account. */
  if (!week && loadError) {
    return (
      <>
        <AmbientBackground />
        <div className="relative z-10 grid frost-min-screen place-items-center px-6">
          <div className="flex max-w-sm flex-col items-center gap-5 text-center" role="alert">
            <p className="text-lg text-frost-text">This week didn’t load.</p>
            <p className="text-sm text-frost-text-dim">
              Nothing has been lost — it’s still saved. This is usually the
              connection.
            </p>
            <button
              type="button"
              onClick={retry}
              className="min-h-11 rounded-lg px-5 py-2.5 text-sm transition-colors duration-150"
              style={{
                backgroundColor: 'var(--color-frost-cyan-200)',
                color: 'var(--frost-on-accent)',
              }}
            >
              try again
            </button>
            <p className="font-mono text-xs text-frost-text-dim">{loadError}</p>
          </div>
        </div>
      </>
    );
  }

  if (!week) {
    return (
      <>
        <AmbientBackground />
        <div className="relative z-10 grid frost-min-screen place-items-center">
          <div
            className="frost-spin h-6 w-6 rounded-full border border-transparent"
            style={{ borderTopColor: 'var(--color-frost-cyan-500)' }}
            role="status"
            aria-label="Loading"
          />
        </div>
      </>
    );
  }

  const selectedDay = week.days.find((d) => d.id === selected) ?? week.days[0];

  const handlers = {
    onToggle: (taskId: string) => {
      const task = selectedDay.tasks.find((t) => t.id === taskId);
      if (selectedDay.date === today && task && !task.done && leftCount(selectedDay) === 1)
        sealDay();
      toggleTask(selectedDay.id, taskId);
    },
    onLabelChange: (taskId: string, label: string) =>
      setTaskLabel(selectedDay.id, taskId, label),
    onDelete: (taskId: string) => removeTask(selectedDay.id, taskId),
    onAdd: (intervalId: string | null = null) => addTask(selectedDay.id, '', null, intervalId),
    intervals: prefs.intervals,
    intervalsOn: prefs.intervalsOn,
    onIntervalChange: (taskId: string, intervalId: string | null) =>
      placeTask(selectedDay.id, taskId, intervalId, null),
    onPlaceTask: (taskId: string, intervalId: string | null, beforeId: string | null) =>
      placeTask(selectedDay.id, taskId, intervalId, beforeId),
    groups: prefs.groups,
    onGroupChange: (taskId: string, groupId: string | null) =>
      setTaskGroup(selectedDay.id, taskId, groupId),
    // Undefined at the cap, which is how the picker knows to stop offering it.
    onRequestNewGroup: canAddGroup
      ? (taskId: string) =>
          setGroupEdit({ mode: 'new', assignTo: { dayId: selectedDay.id, taskId } })
      : undefined,
    days: week.days,
    /* The board does not follow the task. Sending Thursday's homework to
       Thursday is done in the middle of planning Monday, and jumping the
       selection there would end that sentence for you — the strip's bar
       moving is the confirmation, and it is on screen either way. */
    onMoveTask: (taskId: string, toDayId: DayId) =>
      moveTask(selectedDay.id, taskId, toDayId),
    onAddNote: () => addNote(selectedDay.id),
    onNoteChange: (noteId: string, text: string) => setNoteText(selectedDay.id, noteId, text),
    onDeleteNote: (noteId: string) => removeNote(selectedDay.id, noteId),
    onNoteGroupChange: (noteId: string, groupId: string | null) =>
      setNoteGroup(selectedDay.id, noteId, groupId),
    onRequestNewNoteGroup: canAddGroup
      ? (noteId: string) =>
          setGroupEdit({ mode: 'new', assignTo: { dayId: selectedDay.id, noteId } })
      : undefined,
  };

  const calendarDates = new Set(
    week.days
      .filter((d) => d.notes.some((n) => n.text.trim()))
      .map((d) => d.date),
  );

  const saveGroup = (name: string, icon: IconId, carryAcross: boolean) => {
    if (!groupEdit) return;
    if (groupEdit.mode === 'edit') {
      // Renaming or re-marking a group changes nothing about the tasks: they
      // hold its id, never its name, so every week it has ever touched follows.
      saveGroups(
        prefs.groups.map((g) =>
          g.id === groupEdit.group.id ? { ...g, name, icon, carryAcross } : g,
        ),
      );
      return;
    }
    if (!canAddGroup) return;
    const group = makeGroup(name, icon, carryAcross);
    saveGroups([...prefs.groups, group]);
    const target = groupEdit.assignTo;
    if (target && 'noteId' in target) setNoteGroup(target.dayId, target.noteId, group.id);
    else if (target) setTaskGroup(target.dayId, target.taskId, group.id);
  };

  /* Nothing cascades into the weeks. A task pointing at a group that is gone
     resolves to null on read (`groupById`), on every device, including the ones
     that were offline when it went — which is both cheaper and more correct
     than rewriting every stored week to strip an id. */
  const deleteGroup = () => {
    if (groupEdit?.mode !== 'edit') return;
    saveGroups(prefs.groups.filter((g) => g.id !== groupEdit.group.id));
  };

  return (
    <>
      {/* `inert` is the other half of the curtain: the overlay stops the
          pointer, but a caret left blinking in a task row would go on
          accepting keystrokes straight through the blur, and the one edit you
          cannot see is the one you make while the screen is hidden.
          Deliberately not a `filter` on this element — that would make it the
          containing block for every `position: fixed` child inside it. */}
      <div inert={blurred}>
        <AmbientBackground />

      {/* 1152px was capping the shell on every desktop, so a 1440p monitor spent
          55% of its width on empty black. The strip below is what earns the extra
          width — no text measure grows. */}
      <div className="frost-shell relative z-10 flex frost-min-screen flex-col gap-16 sm:gap-24">
        {/* Wrapped only to give the tour something to light: the header is a
            row of unrelated controls with no single element of its own. */}
        <div data-tour="chrome">
          <Header
            weekStart={weekStart}
            knownWeeks={knownWeeks}
            onGoToWeek={goToWeek}
            sync={sync}
            profile={profile}
            avatar={prefs.avatar}
            onOpenAccount={() => setAccountOpen(true)}
            onOpenTheme={openTheme}
            wordmark={theme.name}
          />
        </div>

        {error && (
          <p
            className="font-mono text-sm"
            style={{ color: 'var(--color-frost-alert)' }}
            role="alert"
          >
            {error}
          </p>
        )}

        {/* Chrome -> work is now the largest interval on the page (96px), and the
            strip groups with the work it orients rather than with the header. */}
        <div className="frost-week-block flex flex-col gap-12">
          <div data-tour="week">
            <WeekStrip
              days={week.days}
              selected={selected}
              today={today}
              onSelect={setSelected}
              marked={calendarDates}
            />
          </div>

          {/* `minmax(0,1fr)` below md as well: an implicit single column sizes
              to its content's min-content width, and a task row's label
              truncates rather than wraps — so one long task pushed the card,
              and the whole page, wider than a 360px phone. */}
          <main className="grid grid-cols-[minmax(0,1fr)] gap-12 md:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[300px_minmax(0,1fr)_300px] 2xl:grid-cols-[340px_minmax(0,1fr)_340px]">
            {/* THE DAY CARD IS FIRST, and that is a phone decision.
                Below `md` this grid is one column, so source order is what the
                reader gets — and the reader is usually standing between two
                lessons with thirty seconds. The card used to sit behind a
                260px ring, which put the first checkbox at y=752: fine in a
                notional 812px viewport, below the fold in the ~660px a real
                mobile browser leaves once its chrome is counted. The most
                frequent interaction in the app opened onto a screen with
                nothing tappable on it.

                Nothing moves on a larger screen. Every child here is placed
                explicitly from `md` upward, so the desktop layout is set by
                the col-start/row-start pairs and not by this order at all.

                Capped and centred rather than filling its column: extra width
                becomes symmetric gutter instead of a hole to the right of a
                490px text measure. */}
            <div className="mx-auto w-full max-w-[660px] md:col-start-1 md:row-start-1 md:row-span-2 xl:col-start-2 xl:row-start-1">
              <DayCard
                day={selectedDay}
                isToday={selectedDay.date === today}
                onPlanDay={planDay}
                sealing={sealing}
                reward={week.reward}
                {...handlers}
              />
            </div>

            {/* Read-only, so their placement can vary across breakpoints without
                ever disagreeing with keyboard order. The curve shares this cell
                with the ring rather than taking a grid row of its own: a row is
                only as short as the tallest thing in it, and the tallest thing
                beside it is the day card, so the curve used to be pushed to the
                bottom of a card's worth of height with nothing in between.
                Below `md` this is still one column, and the card is still
                first, so nothing about the phone order changes. */}
            <div className="flex flex-col gap-6 md:col-start-2 md:row-start-1 xl:col-start-1 xl:row-start-1">
              <HeroPanel week={week} today={today} previousWeek={previousWeek} />
              {/* 24px of gap plus 24px here — the block-to-block step, so the
                  curve reads as its own panel rather than as the ring's label. */}
              <div className="mt-6">
                <PaceCurve week={week} today={today} />
              </div>
            </div>

            {/* One column, three blocks, 48px apart — the block-to-block step
                from the spacing cadence (§6). The column widens in scope as it
                falls: the three lines say what this week is for, the groups say
                where its work went, and the goals say what none of it resets
                on Monday. */}
            <div className="frost-side-column flex flex-col gap-12 md:col-start-2 md:row-start-2 xl:col-start-3 xl:row-start-1">
              <div data-tour="intent">
                <IntentPanel week={week} onSave={setMeta} onClearChecks={clearChecks} />
              </div>

              {/* Groups and goals are lit together by the tour, and they are
                  one thought anyway: where this week's work went, and what none
                  of it resets on. It repeats the column's own 48px gap, and
                  carries the column's class so the 4K step-down reaches inside
                  it too, so the layout is unchanged either way. */}
              <div data-tour="groups" className="frost-side-column flex flex-col gap-12">
                <GroupPanel
                  week={week}
                  upcomingWeeks={upcomingWeeks}
                  groups={prefs.groups}
                  selected={selected}
                  onSelectDay={setSelected}
                  onNewGroup={
                    canAddGroup ? () => setGroupEdit({ mode: 'new', assignTo: null }) : undefined
                  }
                  onEditGroup={openEditGroup}
                />
                <GoalPanel goals={prefs.goals} onSave={saveGoals} />
              </div>
            </div>
          </main>
        </div>

        {/* Google requires the policy to be reachable from the homepage without signing in. */}
        <footer className="text-center">
          <a
            href="./privacy.html"
            className="text-xs text-frost-text-faint transition-colors duration-150 hover:text-frost-cyan-300"
          >
            privacy
          </a>
        </footer>
      </div>

      <AccountDialog
        open={accountOpen}
        onClose={closeAccount}
        profile={profile}
        onSignOut={handleSignOut}
        defaultTasks={prefs.defaultTasks}
        onSaveDefaultTasks={saveDefaultTasks}
        onApplyToWeek={(tasks) => applyStandingTasks(tasks, today)}
        defaultNotes={prefs.defaultNotes}
        onSaveDefaultNotes={saveDefaultNotes}
        onApplyNotesToWeek={(notes) => void applyStandingNotes(notes, today)}
        groups={prefs.groups}
        intervals={prefs.intervals}
        intervalsOn={prefs.intervalsOn}
        avatar={prefs.avatar}
        onSaveAvatar={saveAvatar}
        onAccountChanged={refreshAccount}
        onHideScreen={hideScreen}
        onExport={handleExport}
        onDeleteAccount={handleDeleteAccount}
      />

      <ThemeDialog
        open={themeOpen}
        onClose={closeTheme}
        theme={theme}
        intervalsOn={prefs.intervalsOn}
        intervalCount={prefs.intervals.length}
        onToggleIntervals={toggleIntervals}
        onEditIntervals={editIntervals}
      />

      <HandoverDialog
        open={handoverOpen}
        onClose={closeHandover}
        onStart={startDay}
        week={week}
        previousWeek={previousWeek}
        today={today}
      />

      <IntervalDialog
        open={intervalsOpen}
        onClose={closeIntervals}
        intervals={prefs.intervals}
        onSave={saveIntervals}
      />

      {/* One instance for making and for editing. It reads its subject from
          `groupEdit` on open, so the two flows cannot drift apart. */}
      <GroupDialog
        open={groupEdit !== null}
        group={groupEdit?.mode === 'edit' ? groupEdit.group : null}
        onClose={closeGroupEdit}
        onSave={saveGroup}
        onDelete={groupEdit?.mode === 'edit' ? deleteGroup : undefined}
        taskCount={
          groupEdit?.mode === 'edit' ? groupTotals(week, groupEdit.group.id).total : 0
        }
      />

      {/* Owns its own open state — nothing else in the app needs to know, and
          the button is part of the feature rather than a separate control.
          The tour is the exception it carries: the info dialog is where
          somebody goes looking after leaving one by accident. */}
      <InfoDialog onReplayTour={replayTour} />

      {/* The phone half of the settings control. Below `sm` the header stacks
          and centres, which is no place for a control reached for
          occasionally, so it moves to the corner opposite the info button. Its
          twin in the header hides at the same breakpoint this one appears, so
          only ever one is on screen. */}
      <SettingsButton variant="floating" onClick={openTheme} />
      </div>

      {blurred && <PrivacyCurtain onLift={toggleBlur} />}

      {/* Last, and only once there is a week to point at: every card but the
          first names something on the page, and the page is not there until
          the week has loaded. */}
      {tourOpen && <Tour onClose={closeTour} onStage={stageTour} />}
    </>
  );
}
