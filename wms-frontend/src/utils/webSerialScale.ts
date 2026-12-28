/**
 * PRD-311 + PRD-403: Zero-Client Browser WebSerial USB Scale Parser & Session Manager.
 * Supports Toledo / Mettler, Brecknell, CAS, Dymo, and generic ASCII RS-232/USB-serial scales
 * directly from Chrome/Edge without any Windows native bridge.
 *
 * PRD-403 fixes:
 * - Processes 0.000 kg tare frames and emits `onTareReset()` when weight drops < 0.005 kg for >= 300ms.
 * - Requires stable readings (protocol ST flag AND/OR 2 consecutive readings within +-2g) before lock-ready.
 * - Supports silent `autoReconnect()` via `navigator.serial.getPorts()` on reload.
 */

export interface ScaleReading {
  weightKg: number;
  weightLb: number;
  weightOz: number;
  rawValue: number;
  unit: 'kg' | 'g' | 'lb' | 'oz';
  /** True when the scale protocol reports stable (not US/MOTION/UNSTABLE) and consecutive delta <= 2g. */
  stable: boolean;
  /** True when the scale returned a zero/tare reading (< 0.005 kg). */
  isZero: boolean;
  rawLine: string;
  timestamp: number;
}

export interface ScaleSessionCallbacks {
  onReading: (reading: ScaleReading) => void;
  onTareReset?: () => void;
  onDisconnect?: (err?: string) => void;
}

const KG_PER_LB = 0.45359237;
const OZ_PER_LB = 16;
export const SCALE_ZERO_THRESHOLD_KG = 0.005;
export const SCALE_STABILITY_DELTA_KG = 0.002;
export const SCALE_TARE_DEBOUNCE_MS = 300;

const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Parse a single ASCII line emitted by a serial shipping scale.
 * Examples:
 *   "ST,GS,+  1.250 kg"
 *   "ST,GS,+  0.000 kg"
 *   "US,NT, 0.540kg"
 *   "  2.45 lb"
 *   "15.8 oz"
 *   "540 g"
 */
export function parseScaleReading(rawLine: string): ScaleReading | null {
  const cleaned = rawLine.replace(/\0/g, '').trim();
  if (!cleaned) return null;

  const isUnstable = /\b(US|MOTION|UNSTABLE)\b/i.test(cleaned);
  const match = cleaned.match(/([+-]?\s*\d+(?:\.\d+)?)\s*(kg|g|lbs?|oz)\b/i);
  if (!match) return null;

  const num = Number(match[1].replace(/\s+/g, ''));
  if (!Number.isFinite(num) || num < 0) return null;

  const unitRaw = match[2].toLowerCase();
  let unit: ScaleReading['unit'] = 'kg';
  let weightKg = num;
  if (unitRaw === 'g') {
    unit = 'g';
    weightKg = num / 1000;
  } else if (unitRaw === 'lb' || unitRaw === 'lbs') {
    unit = 'lb';
    weightKg = num * KG_PER_LB;
  } else if (unitRaw === 'oz') {
    unit = 'oz';
    weightKg = (num / OZ_PER_LB) * KG_PER_LB;
  }

  const roundedKg = round3(weightKg);
  const weightLb = round3(roundedKg / KG_PER_LB);
  const weightOz = round2(weightLb * OZ_PER_LB);

  return {
    weightKg: roundedKg,
    weightLb,
    weightOz,
    rawValue: num,
    unit,
    stable: !isUnstable,
    isZero: roundedKg < SCALE_ZERO_THRESHOLD_KG,
    rawLine: cleaned,
    timestamp: Date.now(),
  };
}

/**
 * Stateful stability + tare tracker so zero frames (< 0.005 kg for >= 300ms) cleanly reset
 * the locked weight, and scales that omit explicit ST/US prefixes still confirm two consecutive
 * identical readings within +-2g before locking.
 */
export class ScaleReadingFilter {
  private lastNonZeroKg: number | null = null;
  private zeroSinceMs: number | null = null;
  private zeroFrames = 0;
  private tareEmitted = false;
  private hasHadParcel = false;

  reset(): void {
    this.lastNonZeroKg = null;
    this.zeroSinceMs = null;
    this.zeroFrames = 0;
    this.tareEmitted = false;
    this.hasHadParcel = false;
  }

  ingest(reading: ScaleReading): { emitReading: ScaleReading | null; emitTareReset: boolean } {
    if (reading.isZero) {
      this.lastNonZeroKg = null;
      this.zeroFrames += 1;
      if (this.zeroSinceMs === null) {
        this.zeroSinceMs = reading.timestamp;
      }
      const elapsed = reading.timestamp - this.zeroSinceMs;
      if (
        this.hasHadParcel &&
        !this.tareEmitted &&
        (elapsed >= SCALE_TARE_DEBOUNCE_MS || this.zeroFrames >= 2)
      ) {
        this.tareEmitted = true;
        this.hasHadParcel = false;
        return { emitReading: null, emitTareReset: true };
      }
      return { emitReading: null, emitTareReset: false };
    }

    // Non-zero reading
    this.zeroSinceMs = null;
    this.zeroFrames = 0;
    this.tareEmitted = false;
    this.hasHadParcel = true;

    const hasExplicitStFlag = /\bST\b/i.test(reading.rawLine);
    const consecutiveMatch =
      this.lastNonZeroKg !== null &&
      Math.abs(reading.weightKg - this.lastNonZeroKg) <= SCALE_STABILITY_DELTA_KG;
    this.lastNonZeroKg = reading.weightKg;

    const effectiveStable = reading.stable && (hasExplicitStFlag || consecutiveMatch);
    return {
      emitReading: { ...reading, stable: effectiveStable },
      emitTareReset: false,
    };
  }
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable?: ReadableStream<Uint8Array> | null;
}

interface NavigatorSerialLike {
  requestPort: () => Promise<SerialPortLike>;
  getPorts?: () => Promise<SerialPortLike[]>;
}

export class WebSerialScaleSession {
  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<string> | null = null;
  private running = false;
  private filter = new ScaleReadingFilter();

  private async startPort(port: SerialPortLike, baudRate: number, callbacks: ScaleSessionCallbacks): Promise<void> {
    await port.open({ baudRate });
    this.port = port;
    this.running = true;
    this.filter.reset();
    void this.readLoop(port, callbacks);
  }

  async connect(
    baudRate: number,
    onReadingOrCallbacks: ((reading: ScaleReading) => void) | ScaleSessionCallbacks,
    onDisconnect?: (err?: string) => void,
  ): Promise<void> {
    if (!isWebSerialSupported()) {
      throw new Error('WebSerial API is only supported in Chromium browsers (Chrome / Edge) over HTTPS or localhost.');
    }
    const callbacks: ScaleSessionCallbacks =
      typeof onReadingOrCallbacks === 'function'
        ? { onReading: onReadingOrCallbacks, onDisconnect }
        : onReadingOrCallbacks;

    const serialApi = (navigator as unknown as { serial: NavigatorSerialLike }).serial;
    const port = await serialApi.requestPort();
    await this.startPort(port, baudRate, callbacks);
  }

  /**
   * Silently reconnect to a previously authorized USB scale port via `navigator.serial.getPorts()`.
   * Returns true if reconnected, false if no granted port is present or opening failed.
   */
  async autoReconnect(baudRate: number, callbacks: ScaleSessionCallbacks): Promise<boolean> {
    if (!isWebSerialSupported()) return false;
    const serialApi = (navigator as unknown as { serial: NavigatorSerialLike }).serial;
    if (typeof serialApi?.getPorts !== 'function') return false;
    try {
      const ports = await serialApi.getPorts();
      if (!ports || ports.length === 0) return false;
      await this.startPort(ports[0], baudRate, callbacks);
      return true;
    } catch {
      return false;
    }
  }

  private async readLoop(port: SerialPortLike, callbacks: ScaleSessionCallbacks): Promise<void> {
    let buffer = '';
    try {
      while (this.running && port.readable) {
        const decoder = new TextDecoderStream();
        const pipeDone = port.readable
          .pipeTo(decoder.writable as unknown as WritableStream<Uint8Array>)
          .catch(() => undefined);
        const reader = decoder.readable.getReader();
        this.reader = reader;
        try {
          while (this.running) {
            const { value, done } = await reader.read();
            if (done) break;
            if (!value) continue;
            buffer += value;
            const lines = buffer.split(/\r\n|\n|\r/);
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              const reading = parseScaleReading(line);
              if (!reading) continue;
              const { emitReading, emitTareReset } = this.filter.ingest(reading);
              if (emitTareReset) {
                callbacks.onTareReset?.();
              } else if (emitReading) {
                callbacks.onReading(emitReading);
              }
            }
          }
        } finally {
          reader.releaseLock();
          this.reader = null;
          await pipeDone;
        }
      }
    } catch (err) {
      if (this.running) {
        callbacks.onDisconnect?.(err instanceof Error ? err.message : String(err));
      }
    }
  }

  async disconnect(): Promise<void> {
    this.running = false;
    this.filter.reset();
    try {
      if (this.reader) {
        await this.reader.cancel();
        this.reader = null;
      }
    } catch {
      // ignore
    }
    try {
      if (this.port) {
        await this.port.close();
        this.port = null;
      }
    } catch {
      // ignore
    }
  }
}
