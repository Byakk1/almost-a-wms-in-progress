import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ThemeMode = 'light' | 'dark';
export type LocaleMode = 'en' | 'zh';
export type WorkspaceMode = 'floor' | 'ops';

interface UiState {
  themeMode: ThemeMode;
  locale: LocaleMode;
  workspaceMode: WorkspaceMode;
  sidebarCollapsed: boolean;
  selectedWarehouse: string;
  selectedWarehouseId: string;
  setThemeMode: (mode: ThemeMode) => void;
  toggleThemeMode: () => void;
  setLocale: (locale: LocaleMode) => void;
  toggleLocale: () => void;
  setWorkspaceMode: (mode: WorkspaceMode) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebarCollapsed: () => void;
  setSelectedWarehouse: (code: string, id?: string) => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      themeMode: 'light',
      locale: 'en',
      workspaceMode: 'ops',
      sidebarCollapsed: false,
      selectedWarehouse: '',
      selectedWarehouseId: '',

      setThemeMode: (themeMode) => set({ themeMode }),
      toggleThemeMode: () =>
        set({ themeMode: get().themeMode === 'light' ? 'dark' : 'light' }),

      setLocale: (locale) => set({ locale }),
      toggleLocale: () =>
        set({ locale: get().locale === 'en' ? 'zh' : 'en' }),

      setWorkspaceMode: (workspaceMode) => set({ workspaceMode }),

      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
      toggleSidebarCollapsed: () =>
        set({ sidebarCollapsed: !get().sidebarCollapsed }),

      setSelectedWarehouse: (selectedWarehouse, selectedWarehouseId) =>
        set({
          selectedWarehouse,
          selectedWarehouseId: selectedWarehouse ? (selectedWarehouseId ?? get().selectedWarehouseId) : '',
        }),
    }),
    {
      name: 'cherry-wms-v4-preferences',
    }
  )
);
