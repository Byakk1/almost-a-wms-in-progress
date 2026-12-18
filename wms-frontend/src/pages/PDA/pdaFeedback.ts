// P0-4: Zero-dependency Web Audio API + Haptic feedback for industrial RF handheld scanning.

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => undefined);
  }
  return sharedAudioCtx;
}

function playTone(
  freq: number,
  durationMs: number,
  type: OscillatorType = 'sine',
  gainPeak = 0.2,
  delaySec = 0,
): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durationMs / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationMs / 1000 + 0.02);
  } catch {
    // Non-fatal in headless or audio-restricted devices
  }
}

function vibrate(pattern: number | number[]): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(pattern);
    } catch {
      // Ignore unsupported devices
    }
  }
}

/** Crisp high-pitch double-ding for valid bin/SKU scan. */
export function playSuccessBeep(soundEnabled = true): void {
  vibrate(45);
  if (!soundEnabled) return;
  playTone(1046.5, 75, 'sine', 0.22, 0);
  playTone(1396.9, 100, 'sine', 0.22, 0.08);
}

/** Low-pitch harsh buzz + long vibration for mismatched bin/SKU scan. */
export function playErrorBuzz(soundEnabled = true): void {
  vibrate([220, 70, 260]);
  if (!soundEnabled) return;
  playTone(190, 220, 'square', 0.24, 0);
  playTone(150, 260, 'sawtooth', 0.24, 0.24);
}

/** Pleasant 3-note chime when an entire wave finishes picking. */
export function playWaveDoneChime(soundEnabled = true): void {
  vibrate([60, 40, 60, 40, 120]);
  if (!soundEnabled) return;
  playTone(784, 90, 'sine', 0.2, 0);
  playTone(987.8, 90, 'sine', 0.2, 0.1);
  playTone(1318.5, 180, 'sine', 0.22, 0.2);
}
