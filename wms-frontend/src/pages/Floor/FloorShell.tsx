import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { IconChevronLeft, V4StatusPill } from '../../components/v4';
import { useI18n } from '../../i18n';
import request from '../../utils/request';

export function playScanTone(kind: 'ok' | 'err') {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === 'ok' ? 'sine' : 'sawtooth';
    osc.frequency.value = kind === 'ok' ? 880 : 240;
    gain.gain.value = 0.06;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (kind === 'ok' ? 0.11 : 0.24));
  } catch {
    // Ignore audio context restrictions
  }
}

export interface FloorShellProps {
  stationCode: string;
  titleEn: string;
  titleZh: string;
  subtitleEn?: string;
  subtitleZh?: string;
  badge?: React.ReactNode;
  extra?: React.ReactNode;
  children: React.ReactNode;
}

export const FloorShell: React.FC<FloorShellProps> = ({
  stationCode,
  titleEn,
  titleZh,
  subtitleEn,
  subtitleZh,
  badge,
  extra,
  children,
}) => {
  const navigate = useNavigate();
  const { tr } = useI18n();
  const [defaultPrinter, setDefaultPrinter] = useState<string>('');

  useEffect(() => {
    request
      .get('/printing/printers')
      .then((res: any) => {
        const list = Array.isArray(res?.data) ? res.data : [];
        const def = list.find((p: any) => p.isDefault) ?? list[0];
        if (def?.name) setDefaultPrinter(`${def.name} (${def.printerType})`);
      })
      .catch(() => undefined);
  }, []);

  return (
    <div className="space-y-4">
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] px-4 py-3 border border-v4-border"
        style={{ backgroundColor: 'var(--bg-card)', boxShadow: 'var(--card-shadow)' }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => navigate('/floor')}
            className="v4-btn-ghost h-9 px-3 shrink-0"
          >
            <IconChevronLeft />
            <span>{tr('Stations', '切换工位')}</span>
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className="rounded-md px-2 py-0.5 font-mono text-[11px] font-bold"
                style={{ backgroundColor: 'var(--primary-tint)', color: 'var(--primary)' }}
              >
                {stationCode}
              </span>
              <h2 className="m-0 text-[18px] font-bold text-v4-heading truncate">
                {tr(titleEn, titleZh)}
              </h2>
              {badge}
            </div>
            {(subtitleEn || subtitleZh) && (
              <div className="text-[12px] text-v4-muted truncate mt-0.5">
                {tr(subtitleEn || '', subtitleZh || '')}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <V4StatusPill
            label={
              defaultPrinter
                ? `${tr('Printer', '打印机')}: ${defaultPrinter}`
                : tr('Browser PDF Ready', '浏览器打印就绪')
            }
            tone="green"
          />
          {extra}
        </div>
      </div>

      {children}
    </div>
  );
};

export default FloorShell;
