/**
 * PRD-403: Pluggable Silent Thermal Print Transport
 * Supports:
 *   1. Cherry Local Print Agent (http://127.0.0.1:19100 -> TCP :9100 LAN or OS raw spooler)
 *   2. QZ Tray WebSocket (wss://localhost:8181 / ws://localhost:8182)
 *   3. Sandboxed Browser Fallback (<iframe sandbox="allow-modals allow-same-origin"> + ZPL copy/download)
 */

export type PrintTransportMode = 'AUTO' | 'LOCAL_AGENT' | 'QZ_TRAY' | 'BROWSER';

export interface WorkstationPrintConfig {
  mode: PrintTransportMode;
  agentUrl: string;
  agentToken: string;
  qzWsUrl: string;
  defaultPrinterName: string;
  defaultEndpoint: string;
}

export interface PrintJobRequest {
  format: 'ZPL' | 'HTML' | 'PDF' | string;
  payload: string;
  docName: string;
  printerName?: string | null;
  endpoint?: string | null;
}

export interface PrintDispatchResult {
  ok: boolean;
  transport: 'LOCAL_AGENT' | 'QZ_TRAY' | 'BROWSER';
  silent: boolean;
  detail: string;
  zplPayload?: string;
}

const STORAGE_KEY = 'cherry_print_transport_v1';

export const DEFAULT_PRINT_CONFIG: WorkstationPrintConfig = {
  mode: 'AUTO',
  agentUrl: 'http://127.0.0.1:19100',
  agentToken: '',
  qzWsUrl: 'wss://localhost:8181',
  defaultPrinterName: '',
  defaultEndpoint: '',
};

export function loadWorkstationPrintConfig(): WorkstationPrintConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PRINT_CONFIG };
    const parsed = JSON.parse(raw);
    return {
      mode: ['AUTO', 'LOCAL_AGENT', 'QZ_TRAY', 'BROWSER'].includes(parsed?.mode)
        ? parsed.mode
        : DEFAULT_PRINT_CONFIG.mode,
      agentUrl: typeof parsed?.agentUrl === 'string' && parsed.agentUrl.trim()
        ? parsed.agentUrl.trim().replace(/\/+$/, '')
        : DEFAULT_PRINT_CONFIG.agentUrl,
      agentToken: typeof parsed?.agentToken === 'string' ? parsed.agentToken : '',
      qzWsUrl: typeof parsed?.qzWsUrl === 'string' && parsed.qzWsUrl.trim()
        ? parsed.qzWsUrl.trim()
        : DEFAULT_PRINT_CONFIG.qzWsUrl,
      defaultPrinterName: typeof parsed?.defaultPrinterName === 'string' ? parsed.defaultPrinterName.trim() : '',
      defaultEndpoint: typeof parsed?.defaultEndpoint === 'string' ? parsed.defaultEndpoint.trim() : '',
    };
  } catch {
    return { ...DEFAULT_PRINT_CONFIG };
  }
}

export function saveWorkstationPrintConfig(cfg: Partial<WorkstationPrintConfig>): WorkstationPrintConfig {
  const merged = { ...loadWorkstationPrintConfig(), ...cfg };
  merged.agentUrl = merged.agentUrl.trim().replace(/\/+$/, '') || DEFAULT_PRINT_CONFIG.agentUrl;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // ignore storage quota errors
  }
  return merged;
}

export async function probeLocalPrintAgent(
  agentUrl = loadWorkstationPrintConfig().agentUrl,
  timeoutMs = 1200,
): Promise<{ reachable: boolean; version?: string; error?: string }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${agentUrl.replace(/\/+$/, '')}/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!resp.ok) return { reachable: false, error: `HTTP ${resp.status}` };
    const json = await resp.json();
    return { reachable: Boolean(json?.ok), version: json?.version };
  } catch (err) {
    return { reachable: false, error: err instanceof Error ? err.message : 'Unreachable' };
  } finally {
    window.clearTimeout(timer);
  }
}

function openQzSocket(url: string, timeoutMs = 1500): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      reject(err);
      return;
    }
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error(`QZ Tray WebSocket timeout (${url})`));
    }, timeoutMs);

    ws.onopen = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(ws);
    };
    ws.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(new Error(`QZ Tray unavailable at ${url}`));
    };
  });
}

function sendQzRpc(ws: WebSocket, call: string, params: Record<string, unknown>, timeoutMs = 4000): Promise<any> {
  return new Promise((resolve, reject) => {
    const uid = `cherry-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const timer = window.setTimeout(() => {
      ws.removeEventListener('message', onMsg);
      reject(new Error(`QZ Tray RPC timeout (${call})`));
    }, timeoutMs);

    const onMsg = (ev: MessageEvent) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.uid !== uid) return;
        window.clearTimeout(timer);
        ws.removeEventListener('message', onMsg);
        if (msg.error) reject(new Error(String(msg.error)));
        else resolve(msg.result);
      } catch {
        // ignore unrelated frames
      }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ call, promise: {}, params, timestamp: Date.now(), uid }));
  });
}

export async function probeQzTray(
  qzWsUrl = loadWorkstationPrintConfig().qzWsUrl,
): Promise<{ reachable: boolean; version?: string; error?: string }> {
  const candidates = Array.from(new Set([qzWsUrl, 'wss://localhost:8181', 'ws://localhost:8182']));
  for (const url of candidates) {
    try {
      const ws = await openQzSocket(url, 1200);
      try {
        const ver = await sendQzRpc(ws, 'getVersion', {}, 1500).catch(() => 'connected');
        return { reachable: true, version: String(ver || 'connected') };
      } finally {
        ws.close();
      }
    } catch {
      // try next candidate
    }
  }
  return { reachable: false, error: 'QZ Tray not running on localhost:8181/8182' };
}

export const WINDOWS_PDF_NOT_SUPPORTED_CODE = 'WINDOWS_PDF_NOT_SUPPORTED';

class PrintAgentError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(message: string, options?: { code?: string; status?: number }) {
    super(message);
    this.name = 'PrintAgentError';
    this.code = options?.code;
    this.status = options?.status;
  }
}

async function printViaLocalAgent(
  job: PrintJobRequest,
  cfg: WorkstationPrintConfig,
): Promise<PrintDispatchResult> {
  const fmt = String(job.format || 'ZPL').toUpperCase();
  if (fmt === 'HTML') {
    throw new Error('Local print agent handles raw ZPL/PDF; use browser sandbox for HTML');
  }
  const endpoint = job.endpoint?.trim() || cfg.defaultEndpoint || undefined;
  const printerName = job.printerName?.trim() || cfg.defaultPrinterName || undefined;
  if (!endpoint && !printerName) {
    throw new Error('No LAN endpoint or OS printer name configured for Local Print Agent');
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(`${cfg.agentUrl}/print`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.agentToken ? { 'X-Print-Agent-Token': cfg.agentToken } : {}),
      },
      body: JSON.stringify({
        format: fmt,
        encoding: fmt === 'PDF' ? 'base64' : 'utf8',
        payload: job.payload,
        endpoint,
        printerName,
      }),
      signal: controller.signal,
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || !json?.ok) {
      throw new PrintAgentError(json?.error || `Local Print Agent HTTP ${resp.status}`, {
        code: typeof json?.code === 'string' ? json.code : undefined,
        status: resp.status,
      });
    }
    return {
      ok: true,
      transport: 'LOCAL_AGENT',
      silent: true,
      detail: `Silent printed via Cherry Agent (${json.target || endpoint || printerName})`,
      ...(fmt === 'ZPL' ? { zplPayload: job.payload } : {}),
    };
  } finally {
    window.clearTimeout(timer);
  }
}

async function printViaQzTray(
  job: PrintJobRequest,
  cfg: WorkstationPrintConfig,
): Promise<PrintDispatchResult> {
  const fmt = String(job.format || 'ZPL').toUpperCase();
  const candidates = Array.from(new Set([cfg.qzWsUrl, 'wss://localhost:8181', 'ws://localhost:8182']));
  let ws: WebSocket | null = null;
  let lastErr: unknown = null;
  for (const url of candidates) {
    try {
      ws = await openQzSocket(url, 1500);
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!ws) {
    throw lastErr instanceof Error ? lastErr : new Error('QZ Tray unreachable');
  }

  try {
    const requestedPrinter = job.printerName?.trim() || cfg.defaultPrinterName || '';
    const resolvedPrinter = requestedPrinter
      ? await sendQzRpc(ws, 'printers.find', { query: requestedPrinter })
      : await sendQzRpc(ws, 'printers.getDefault', {});

    const data =
      fmt === 'ZPL'
        ? [{ type: 'raw', format: 'plain', data: job.payload }]
        : fmt === 'PDF'
          ? [{ type: 'pixel', format: 'pdf', flavor: 'base64', data: job.payload }]
          : [{ type: 'pixel', format: 'html', flavor: 'plain', data: job.payload }];

    await sendQzRpc(ws, 'print', {
      printer: { name: resolvedPrinter },
      options: {},
      data,
    });

    return {
      ok: true,
      transport: 'QZ_TRAY',
      silent: true,
      detail: `Silent printed via QZ Tray (${String(resolvedPrinter)})`,
      ...(fmt === 'ZPL' ? { zplPayload: job.payload } : {}),
    };
  } finally {
    ws.close();
  }
}

export function downloadZplFile(zplPayload: string, docName: string): void {
  const safeName = (docName || 'label').replace(/[^a-zA-Z0-9._-]/g, '_');
  const blob = new Blob([zplPayload], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}.zpl`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Sandboxed Browser Fallback:
 * - HTML renders inside `<iframe sandbox="allow-modals allow-same-origin">` (blocks scripts/XSS).
 * - PDF opens safely in a sandboxed iframe print trigger or new tab with download fallback.
 * - ZPL returns payload for 1-click Copy / Download .zpl with setup prompt.
 */
export function printViaSandboxedBrowser(job: PrintJobRequest): PrintDispatchResult {
  const fmt = String(job.format || 'HTML').toUpperCase();

  if (fmt === 'PDF' && job.payload) {
    const cleanedBase64 = job.payload
      .trim()
      .replace(/^data:[^;,]+(?:;[^,]*)?;base64,/i, '')
      .replace(/\s+/g, '');
    let binary: string;
    try {
      binary = atob(cleanedBase64);
    } catch {
      return {
        ok: false,
        transport: 'BROWSER',
        silent: false,
        detail: 'Invalid base64 PDF payload',
      };
    }
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (!win) {
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(job.docName || 'label').replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
      a.click();
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return {
      ok: true,
      transport: 'BROWSER',
      silent: false,
      detail: 'PDF label opened in browser print/download',
    };
  }

  if (fmt === 'HTML' && job.payload) {
    const iframe = document.createElement('iframe');
    // Strictly omit allow-scripts so server/carrier HTML can never execute JS inside our origin.
    iframe.setAttribute('sandbox', 'allow-modals allow-same-origin');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.srcdoc = job.payload;
    iframe.onload = () => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } finally {
        window.setTimeout(() => iframe.remove(), 5000);
      }
    };
    document.body.appendChild(iframe);
    return {
      ok: true,
      transport: 'BROWSER',
      silent: false,
      detail: 'Label sent to sandboxed browser print dialog',
    };
  }

  if (fmt === 'ZPL' && job.payload) {
    return {
      ok: false,
      transport: 'BROWSER',
      silent: false,
      detail: 'ZPL ready (start Cherry Print Agent or QZ Tray for silent thermal print)',
      zplPayload: job.payload,
    };
  }

  return {
    ok: true,
    transport: 'BROWSER',
    silent: false,
    detail: 'Print log recorded',
  };
}

export async function dispatchPrintJob(
  job: PrintJobRequest,
  overrideConfig?: Partial<WorkstationPrintConfig>,
): Promise<PrintDispatchResult> {
  const cfg = { ...loadWorkstationPrintConfig(), ...overrideConfig };
  const fmt = String(job.format || 'HTML').toUpperCase();

  if (cfg.mode === 'LOCAL_AGENT') {
    try {
      return await printViaLocalAgent(job, cfg);
    } catch (err) {
      const fallback = printViaSandboxedBrowser(job);
      if (
        err instanceof PrintAgentError &&
        err.code === WINDOWS_PDF_NOT_SUPPORTED_CODE &&
        fallback.ok
      ) {
        return {
          ...fallback,
          detail: 'Windows raw spooler does not support PDF; opened in browser print fallback',
        };
      }
      return fallback;
    }
  }

  if (cfg.mode === 'QZ_TRAY') {
    try {
      return await printViaQzTray(job, cfg);
    } catch {
      return printViaSandboxedBrowser(job);
    }
  }

  if (cfg.mode === 'AUTO') {
    if (fmt === 'ZPL' || fmt === 'PDF') {
      try {
        return await printViaLocalAgent(job, cfg);
      } catch (err) {
        if (err instanceof PrintAgentError && err.code === WINDOWS_PDF_NOT_SUPPORTED_CODE) {
          const fallback = printViaSandboxedBrowser(job);
          return {
            ...fallback,
            detail: fallback.ok
              ? 'Windows raw spooler does not support PDF; opened in browser print fallback'
              : fallback.detail,
          };
        }
        // fall through to QZ Tray
      }
    }
    try {
      return await printViaQzTray(job, cfg);
    } catch {
      // fall through to sandboxed browser
    }
  }

  return printViaSandboxedBrowser(job);
}
