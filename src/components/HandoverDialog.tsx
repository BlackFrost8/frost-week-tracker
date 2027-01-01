import { useRef, useState } from 'react';
import type { Day, DayId, Week } from '../types';
import { useDialog } from '../hooks/useDialog';
import {
  MAX_PICKS,
  lastPlannedDay,
  leftovers,
  type HandoverPlan,
  type Leftover,
} from '../lib/handover';
import {
  DAY_LABELS,
  DAY_SHORT,
  addDays,
  completedCount,
  labelKey,
  longDayDate,
  realTasks,
  totalCount,
  uid,
} from '../lib/week';

type Props = {
  open: boolean;
  /** Left without answering. Counts as the day's handover all the same. */
  onClose: () => void;
  onStart: (plan: HandoverPlan) => void;
  week: Week;
  previousWeek: Week | null;
  /** Today, as an ISO date. The week must contain it. */
  today: string;
};

/** What was decided about one leftover. Missing means not decided. */
type Answer = { to: DayId | null };

/**
 * One line about the last day that had anything on it, in plain numbers.
 *
 * Never a verdict. Somebody opening this after a bad day is one sentence away
 * from closing it, and the count already says everything a scolding would.
 */
function resultLine(day: Day, today: string): string {
  const name = day.date === addDays(today, -1) ? 'Yesterday' : DAY_LABELS[day.id];
  const done = completedCount(day);
  const total = totalCount(day);
  if (done === total) return total === 1 ? `${name}: done.` : `${name}: all ${total} done.`;
  return `${name}: ${done} of ${total} done.`;
}

/**
 * One answer, as a word. The chosen one is underlined and the rest stay quiet,
 * the way fields are drawn everywhere else here: a row of three filled buttons
 * per task turned a short list into a control panel.
 *
 * Still 40px tall. It is pressed by a thumb, before school.
 */
function Choice({
  active,
  onClick,
  label,
  children,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      onClick={onClick}
      className={`min-h-10 text-sm transition-colors duration-150 ${
        active ? 'text-frost-text' : 'text-frost-text-faint hover:text-frost-cyan-300'
      }`}
    >
      <span
        className="pb-0.5"
        style={{
          borderBottom: `1px solid ${active ? 'var(--color-frost-cyan-300)' : 'transparent'}`,
        }}
      >
        {children}
      </span>
    </button>
  );
}

function LeftoverRow({
  item,
  from,
  todayId,
  later,
  answer,
  onAnswer,
}: {
  item: Leftover;
  /** The day it came from, when that isn't the day named at the top. */
  from: string | null;
  todayId: DayId;
  later: Day[];
  answer: Answer | undefined;
  onAnswer: (answer: Answer | undefined) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const { label } = item.task;
  const laterDay = later.find((d) => d.id === answer?.to);
  const isToday = answer?.to === todayId;
  const letGo = answer?.to === null;

  // Pressing the chosen answer again takes it back.
  const toggle = (active: boolean, next: Answer) => {
    setChoosing(false);
    onAnswer(active ? undefined : next);
  };

  return (
    <li className="pt-3">
      <p
        className={`text-sm [overflow-wrap:anywhere] ${
          letGo ? 'text-frost-text-faint line-through' : 'text-frost-text'
        }`}
      >
        {label}
        {from && <span className="ml-2 font-mono text-xs text-frost-text-faint">{from}</span>}
      </p>
      <div className="flex flex-wrap gap-x-5">
        <Choice
          active={isToday}
          onClick={() => toggle(isToday, { to: todayId })}
          label={`Do ${label} today`}
        >
          today
        </Choice>
        {later.length > 0 && (
          <Choice
            active={!!laterDay}
            onClick={() => (laterDay ? toggle(true, { to: null }) : setChoosing((v) => !v))}
            label={laterDay ? `${label} moves to ${laterDay.label}` : `Do ${label} on another day`}
          >
            {laterDay ? laterDay.label : 'another day'}
          </Choice>
        )}
        <Choice active={letGo} onClick={() => toggle(letGo, { to: null })} label={`Let ${label} go`}>
          let go
        </Choice>
      </div>
      {choosing && (
        <div className="flex flex-wrap gap-x-5" role="group" aria-label={`Which day for ${label}`}>
          {later.map((day) => (
            <Choice
              key={day.id}
              active={false}
              onClick={() => toggle(false, { to: day.id })}
              label={`${label} on ${day.label}`}
            >
              {DAY_SHORT[day.id]}
            </Choice>
          ))}
        </div>
      )}
    </li>
  );
}

function PickRow({
  label,
  done,
  place,
  full,
  onToggle,
}: {
  label: string;
  done: boolean;
  /** 1 to 3 when picked, 0 when not. */
  place: number;
  full: boolean;
  onToggle: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={place > 0}
        aria-label={label}
        disabled={full && place === 0}
        onClick={onToggle}
        className={`flex min-h-10 w-full items-baseline gap-3 py-2 text-left text-sm transition-colors duration-150 ${
          place > 0
            ? 'text-frost-text'
            : 'text-frost-text-dim enabled:hover:text-frost-text disabled:text-frost-text-faint'
        }`}
      >
        {/* The number it will have on the list, or the same "+" that adds a
            task anywhere else. */}
        <span
          className="w-4 shrink-0 text-center font-mono text-xs"
          style={{
            color: place > 0 ? 'var(--color-frost-cyan-300)' : 'var(--color-frost-text-faint)',
          }}
          aria-hidden="true"
        >
          {place || (full ? '' : '+')}
        </span>
        <span className={`min-w-0 [overflow-wrap:anywhere] ${done ? 'line-through' : ''}`}>
          {label}
        </span>
      </button>
    </li>
  );
}

function Handover({
  onClose,
  onStart,
  onTouched,
  week,
  previousWeek,
  today,
}: Omit<Props, 'open'> & { onTouched: () => void }) {
  const todayDay = week.days.find((d) => d.date === today)!;
  const last = lastPlannedDay(week, previousWeek, today);
  const left = leftovers(week, previousWeek, today);
  const later = week.days.filter((d) => d.date > today);

  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [added, setAdded] = useState<{ id: string; label: string }[]>([]);
  const [draft, setDraft] = useState('');
  const [picks, setPicks] = useState<string[]>(() =>
    realTasks(todayDay)
      .filter((t) => t.top)
      .map((t) => t.id),
  );
  const draftRef = useRef<HTMLInputElement>(null);

  const isForToday = (id: string) => answers[id]?.to === todayDay.id;

  const answer = (id: string, next: Answer | undefined) => {
    onTouched();
    setAnswers((all) => {
      const { [id]: _, ...rest } = all;
      return next ? { ...rest, [id]: next } : rest;
    });
    // No longer coming today, so it cannot be one of today's three.
    if (next?.to !== todayDay.id) setPicks((p) => p.filter((x) => x !== id));
  };

  const unanswered = left.filter((l) => !answers[l.task.id]);

  /* Everything today could be about: what is already on it, what was just
     carried into it, and what was just written. */
  const candidates = [
    ...realTasks(todayDay).map((t) => ({ id: t.id, label: t.label, done: t.done })),
    ...left
      .filter((l) => isForToday(l.task.id))
      .map((l) => ({ id: l.task.id, label: l.task.label, done: false })),
    ...added.map((a) => ({ ...a, done: false })),
  ];
  // Counted from what is on screen, so a pick whose task another device
  // removed meanwhile cannot hold a place nobody can see.
  const live = picks.filter((id) => candidates.some((c) => c.id === id));
  const full = live.length >= MAX_PICKS;

  const togglePick = (id: string) => {
    onTouched();
    setPicks(live.includes(id) ? live.filter((x) => x !== id) : [...live, id]);
  };

  /** The draft as a task, unless it is blank or already on the list. */
  const draftTask = () => {
    const label = draft.trim();
    if (!label || candidates.some((c) => labelKey(c.label) === labelKey(label))) return null;
    return { id: uid(), label };
  };

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const task = draftTask();
    setDraft('');
    draftRef.current?.focus();
    if (!task) return;
    onTouched();
    setAdded((all) => [...all, task]);
    // Writing it here is choosing it, while there is still room.
    if (!full) setPicks([...live, task.id]);
  };

  const start = () => {
    // Text left in the field counts: pressing start must not lose typing.
    const typed = draftTask();
    onStart({
      date: today,
      answers: left.flatMap((l) => {
        const given = answers[l.task.id];
        return given ? [{ taskId: l.task.id, label: l.task.label, to: given.to }] : [];
      }),
      added: typed ? [...added, typed] : added,
      picks: typed && !full ? [...live, typed.id] : live,
    });
  };

  return (
    <>
      <header className="flex items-baseline justify-between gap-4">
        <h2 className="font-display text-2xl leading-none tracking-tight text-frost-text">
          {todayDay.label}
        </h2>
        <p className="font-mono text-sm text-frost-text-dim">{longDayDate(today)}</p>
      </header>

      {last && <p className="mt-3 text-sm text-frost-text-dim">{resultLine(last, today)}</p>}

      {left.length > 0 && (
        <section className="frost-divider mt-6 pt-5" aria-label="Left over">
          <div className="flex items-baseline justify-between gap-4">
            <h3 className="text-xs text-frost-cyan-500">left over</h3>
            {unanswered.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  onTouched();
                  setAnswers((all) => ({
                    ...all,
                    ...Object.fromEntries(unanswered.map((l) => [l.task.id, { to: null }])),
                  }));
                }}
                className="text-xs text-frost-text-faint transition-colors duration-150 hover:text-frost-cyan-300"
              >
                {unanswered.length === left.length ? 'let all of it go' : 'let the rest go'}
              </button>
            )}
          </div>
          <ul className="mt-1 flex flex-col">
            {left.map((item) => (
              <LeftoverRow
                key={item.task.id}
                item={item}
                from={item.day.date === last?.date ? null : DAY_SHORT[item.day.id]}
                todayId={todayDay.id}
                later={later}
                answer={answers[item.task.id]}
                onAnswer={(next) => answer(item.task.id, next)}
              />
            ))}
          </ul>
          <p className="mt-2 text-xs text-frost-text-faint">
            Anything you don’t answer is asked again tomorrow.
          </p>
        </section>
      )}

      <section className="frost-divider mt-6 pt-5" aria-label="What matters today">
        <div className="flex items-baseline justify-between gap-4">
          <h3 className="text-xs text-frost-cyan-500">what matters today</h3>
          <p className="font-mono text-xs text-frost-text-faint" aria-live="polite">
            {live.length} of {MAX_PICKS}
          </p>
        </div>

        {candidates.length > 0 && (
          <ul className="mt-2 flex flex-col">
            {candidates.map((c) => (
              <PickRow
                key={c.id}
                label={c.label}
                done={c.done}
                place={live.indexOf(c.id) + 1}
                full={full}
                onToggle={() => togglePick(c.id)}
              />
            ))}
          </ul>
        )}

        <form onSubmit={add} className="mt-3 flex items-center gap-3">
          <input
            ref={draftRef}
            value={draft}
            onChange={(e) => {
              onTouched();
              setDraft(e.target.value);
            }}
            placeholder={candidates.length === 0 ? 'one thing worth doing today' : 'something else'}
            aria-label="Add a task for today"
            enterKeyHint="done"
            className="frost-field min-w-0 flex-1 text-sm"
          />
          <button
            type="submit"
            disabled={draft.trim() === ''}
            className={`min-h-10 shrink-0 text-sm transition-colors duration-150 ${
              draft.trim() ? 'text-frost-text hover:text-frost-cyan-300' : 'text-frost-text-faint'
            }`}
          >
            add
          </button>
        </form>
      </section>

      <button
        type="button"
        onClick={start}
        className="mt-8 min-h-11 w-full rounded-lg px-5 py-2.5 text-sm text-frost-text transition-colors duration-150 hover:text-frost-cyan-200"
        style={{ backgroundColor: 'rgb(var(--frost-accent-rgb) / 0.1)' }}
      >
        start the day
      </button>
      <button
        type="button"
        onClick={onClose}
        className="mt-2 min-h-10 w-full text-sm text-frost-text-faint transition-colors duration-150 hover:text-frost-text-dim"
      >
        not now
      </button>
    </>
  );
}

/**
 * The first thing a new day shows, once, and then out of the way.
 *
 * One screen rather than steps: two questions with a button under them is a
 * thing you can finish before the kettle does, and a wizard is not. See
 * `lib/handover.ts` for what the answers do.
 */
export function HandoverDialog({ open, onClose, ...rest }: Props) {
  const panelRef = useDialog(open, onClose);
  /* A stray tap beside the panel closes an untouched one, like every other
     dialog here. Once something has been answered it does nothing: these are
     decisions, and there is no draft to come back to. */
  const touched = useRef(false);

  if (!open) {
    touched.current = false;
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto p-4 sm:p-5"
      style={{ backgroundColor: 'rgb(var(--frost-base-rgb) / 0.72)', backdropFilter: 'blur(6px)' }}
      onClick={() => {
        if (!touched.current) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Start the day"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="frost-rise my-auto w-full max-w-md rounded-2xl p-6 focus:outline-none sm:p-8"
        style={{ backgroundColor: 'var(--color-frost-surface)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mounted only while open, so every morning starts unanswered. */}
        <Handover
          {...rest}
          onClose={onClose}
          onTouched={() => {
            touched.current = true;
          }}
        />
      </div>
    </div>
  );
}
