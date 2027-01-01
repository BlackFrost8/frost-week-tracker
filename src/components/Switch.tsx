/** A labelled on/off row, as the settings dialog uses them. */
export function Switch({
  on,
  onToggle,
  children,
}: {
  on: boolean;
  onToggle: (on: boolean) => void;
  children: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onToggle(!on)}
      className="flex items-center justify-between gap-4 text-left"
    >
      <span className="text-sm text-frost-text-dim">{children}</span>
      <span
        className="relative h-5 w-9 shrink-0 rounded-full transition-colors duration-150"
        style={{
          backgroundColor: on
            ? 'var(--color-frost-cyan-200)'
            : 'rgb(var(--frost-accent-rgb) / 0.14)',
        }}
        aria-hidden="true"
      >
        <span
          className="absolute top-0.5 h-4 w-4 rounded-full transition-[left] duration-150"
          style={{
            left: on ? 'calc(100% - 1.125rem)' : '0.125rem',
            backgroundColor: on ? 'var(--frost-on-accent)' : 'var(--color-frost-text-dim)',
          }}
        />
      </span>
    </button>
  );
}
