import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type UiVersion = 'modern' | 'legacy';
export type ThemeMode = 'light' | 'dark';

interface UiState {
  uiVersion: UiVersion;
  themeMode: ThemeMode;
  sidebarCollapsed: boolean;
  selectedWarehouse: string;
  setUiVersion: (version: UiVersion) => void;
  toggleUiVersion: () => void;
  setThemeMode: (mode: ThemeMode) => void;
  toggleThemeMode: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebarCollapsed: () => void;
  setSelectedWarehouse: (code: string) => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      uiVersion: 'modern',
      themeMode: 'dark',
      sidebarCollapsed: false,
      selectedWarehouse: '',

      setUiVersion: (uiVersion) => set({ uiVersion }),
      toggleUiVersion: () =>
        set({ uiVersion: get().uiVersion === 'modern' ? 'legacy' : 'modern' }),

      setThemeMode: (themeMode) => set({ themeMode }),
      toggleThemeMode: () =>
        set({ themeMode: get().themeMode === 'light' ? 'dark' : 'light' }),

      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
      toggleSidebarCollapsed: () =>
        set({ sidebarCollapsed: !get().sidebarCollapsed }),

      setSelectedWarehouse: (selectedWarehouse) => set({ selectedWarehouse }),
    }),
    {
      name: 'cherry-wms-ui-preferences',
    }
  )
);
