import * as fs from 'node:fs';
import type PDFKit from 'pdfkit';

export interface ResolvedPdfFont {
  path: string;
  family?: string;
}

const CANDIDATE_FONTS: ResolvedPdfFont[] = [
  // Alpine Linux (`apk add font-noto-cjk`)
  { path: '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc', family: 'NotoSansCJKsc-Regular' },
  { path: '/usr/share/fonts/noto/NotoSansCJK-Regular.ttc', family: 'NotoSansCJKsc-Regular' },
  // Debian/Ubuntu (`fonts-noto-cjk`)
  { path: '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', family: 'NotoSansCJKsc-Regular' },
  { path: '/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf' },
  { path: '/usr/share/fonts/noto/NotoSansSC-Regular.ttf' },
  { path: '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', family: 'WenQuanYiZenHei' },
  // Windows system CJK fonts (prefer single-face TTF first, fallback to TTC)
  { path: 'C:\\Windows\\Fonts\\simhei.ttf' },
  { path: 'C:\\Windows\\Fonts\\Deng.ttf' },
  { path: 'C:\\Windows\\Fonts\\msyh.ttc', family: 'MicrosoftYaHei' },
  { path: 'C:\\Windows\\Fonts\\simsun.ttc', family: 'SimSun' },
  // macOS system CJK fonts
  { path: '/System/Library/Fonts/STHeiti Medium.ttc', family: 'STHeitiTC-Medium' },
  { path: '/System/Library/Fonts/PingFang.ttc', family: 'PingFangSC-Regular' },
];

/**
 * Resolve a CJK-capable font at runtime without bundling large binaries in git.
 * Priority: `PDF_FONT_PATH` env var -> Alpine/Linux Noto CJK -> Windows/macOS system CJK.
 */
export function resolveCjkPdfFont(): ResolvedPdfFont | null {
  const envPath = process.env.PDF_FONT_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    const envFamily = process.env.PDF_FONT_FAMILY?.trim() || undefined;
    return { path: envPath, family: envFamily };
  }

  for (const candidate of CANDIDATE_FONTS) {
    if (fs.existsSync(candidate.path)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Register and activate a CJK font on a PDFKit document.
 * Falls back cleanly if a TTC family name differs across OS versions.
 */
export function applyCjkFont(doc: PDFKit.PDFDocument): string {
  const resolved = resolveCjkPdfFont();
  if (!resolved) {
    throw new Error(
      '未找到可用的中文字体（请设置 PDF_FONT_PATH 或安装 font-noto-cjk）',
    );
  }

  if (resolved.family) {
    try {
      doc.registerFont('CJK', resolved.path, resolved.family);
      doc.font('CJK');
      return 'CJK';
    } catch {
      // Fall back to opening the TTC without an explicit PostScript family name if fontkit rejects it.
    }
  }

  doc.registerFont('CJK', resolved.path);
  doc.font('CJK');
  return 'CJK';
}
