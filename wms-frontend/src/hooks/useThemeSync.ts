import { useEffect } from 'react';
import { useUiStore } from '../store/ui';

/**
 * Synchronizes the persisted themeMode and uiVersion with the document root.
 * When rolled back to Legacy UI, removes the `.dark` class so classic styles
 * remain 100% faithful to the original design.
 */
export function useThemeSync(): void {
  const uiVersion = useUiStore((s) => s.uiVersion);
  const themeMode = useUiStore((s) => s.themeMode);

  useEffect(() => {
    const root = document.documentElement;
    const isModernDark = uiVersion === 'modern' && themeMode === 'dark';

    root.classList.toggle('dark', isModernDark);
    root.classList.toggle('light', !isModernDark);
    root.dataset.uiVersion = uiVersion;
    root.dataset.themeMode = isModernDark ? 'dark' : 'light';
  }, [uiVersion, themeMode]);
}
