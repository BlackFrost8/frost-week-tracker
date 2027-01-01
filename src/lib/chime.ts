/**
 * The sound of a finished day.
 *
 * Off until asked for, and remembered on this device rather than on the
 * account: whether a page may make a noise is a fact about the room, and the
 * same person wants it at a desk and very much does not want it in a lesson.
 *
 * Synthesised rather than shipped as a file, so it works offline and costs the
 * bundle nothing.
 */
const KEY = 'frost-week-tracker:day-sound';

export function chimeEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function setChimeEnabled(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* Private mode. It stays as it was for the next visit. */
  }
}

let context: AudioContext | null = null;

/** An open fifth and the octave above it: resolved, so it reads as an ending. */
const NOTES = [392, 587.33, 783.99];

/** Must be called from inside a click: browsers refuse sound from anywhere else. */
export function playChime(): void {
  // Android only. iPhones have never let a web page vibrate.
  navigator.vibrate?.([30, 60, 30, 60, 90]);

  try {
    context ??= new AudioContext();
    void context.resume();
    const start = context.currentTime + 0.02;
    NOTES.forEach((frequency, i) => {
      const at = start + i * 0.13;
      const voice = context!.createOscillator();
      const level = context!.createGain();
      voice.type = 'sine';
      voice.frequency.value = frequency;
      level.gain.setValueAtTime(0, at);
      level.gain.linearRampToValueAtTime(0.11, at + 0.02);
      level.gain.exponentialRampToValueAtTime(0.0001, at + 1.3);
      voice.connect(level).connect(context!.destination);
      voice.start(at);
      voice.stop(at + 1.4);
    });
  } catch {
    /* No audio device, or a browser that refuses. The card still says it. */
  }
}
