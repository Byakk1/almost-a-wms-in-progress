/**
 * PRD-311: Zero-Client Browser WebSerial USB Scale Parser & Session Manager.
 * Supports Toledo / Mettler, Brecknell, CAS, Dymo, and generic ASCII RS-232/USB-serial scales
 * directly from Chrome/Edge without any Windows native bridge.
 */

export interface ScaleReading {
  weightKg: number;
  weightLb: number;
  weightOz: number;
  rawValue: number;
  unit: 'kg' | 'g' | 'lb' | 'oz';
  stable: boolean;
  rawLine: string;
  timestamp: number;
}

const KG_PER_LB = 0.45359237;
const OZ_PER_LB = 16;

const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Parse a single ASCII line emitted by a serial shipping scale.
 * Examples:
 *   "ST,GS,+  1.250 kg"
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
    rawLine: cleaned,
    timestamp: Date.now(),
  };
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable?: ReadableStream<Uint8Array> | null;
}

export class WebSerialScaleSession {
  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<string> | null = null;
  private running = false;

  async connect(
    baudRate: number,
    onReading: (reading: ScaleReading) => void,
    onDisconnect?: (err?: string) => void,
  ): Promise<void> {
    if (!isWebSerialSupported()) {
      throw new Error('WebSerial API is only supported in Chromium browsers (Chrome / Edge) over HTTPS or localhost.');
    }
    const serialApi = (navigator as unknown as { serial: { requestPort: () => Promise<SerialPortLike> } }).serial;
    const port = await serialApi.requestPort();
    await port.open({ baudRate });
    this.port = port;
    this.running = true;

    void this.readLoop(port, onReading, onDisconnect);
  }

  private async readLoop(
    port: SerialPortLike,
    onReading: (reading: ScaleReading) => void,
    onDisconnect?: (err?: string) => void,
  ): Promise<void> {
    let buffer = '';
    try {
      while (this.running && port.readable) {
        const decoder = new TextDecoderStream();
        const pipeDone = port.readable.pipeTo(decoder.writable as unknown as WritableStream<Uint8Array>).catch(() => undefined);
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
              if (reading && reading.weightKg > 0) {
                onReading(reading);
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
        onDisconnect?.(err instanceof Error ? err.message : String(err));
      }
    }
  }

  async disconnect(): Promise<void> {
    this.running = false;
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
