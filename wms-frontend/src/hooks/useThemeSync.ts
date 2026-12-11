import { useEffect } from 'react';
import { useUiStore } from '../store/ui';

/**
 * Synchronizes persisted V4 themeMode (light/dark) and locale (en/zh)
 * with the document root so CSS variables and accessibility attributes stay consistent.
 */
export function useThemeSync(): void {
  const themeMode = useUiStore((s) => s.themeMode);
  const locale = useUiStore((s) => s.locale);

  useEffect(() => {
    const root = document.documentElement;
    const isDark = themeMode === 'dark';

    root.classList.toggle('dark', isDark);
    root.classList.toggle('light', !isDark);
    root.dataset.themeMode = themeMode;
    root.lang = locale === 'en' ? 'en' : 'zh-CN';
  }, [themeMode, locale]);
}
