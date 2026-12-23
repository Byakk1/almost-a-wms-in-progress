import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useAuthStore } from '../store/auth';
import request from '../utils/request';

export type ToggleableModuleKey = 'billing' | 'fbaTransit' | 'returnsVas';

export interface SystemModulesConfig {
  billingEnabled: boolean;
  fbaTransitEnabled: boolean;
  returnsVasEnabled: boolean;
  defaultCustomerId: string | null;
  defaultCustomerCode: string | null;
  defaultCustomerName: string | null;
  setupCompleted: boolean;
  setupCompletedAt: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface UpdateSystemModulesPayload {
  billingEnabled?: boolean;
  fbaTransitEnabled?: boolean;
  returnsVasEnabled?: boolean;
  defaultCustomerId?: string | null;
  markSetupCompleted?: boolean;
}

interface SystemModulesContextValue extends SystemModulesConfig {
  loaded: boolean;
  isModuleEnabled: (key?: ToggleableModuleKey) => boolean;
  refreshModules: () => Promise<void>;
  updateModules: (payload: UpdateSystemModulesPayload) => Promise<SystemModulesConfig>;
}

// Approach A safe default while loading: all modules enabled, setupCompleted=true so modal never flashes prematurely.
const DEFAULT_CONFIG: SystemModulesConfig = {
  billingEnabled: true,
  fbaTransitEnabled: true,
  returnsVasEnabled: true,
  defaultCustomerId: null,
  defaultCustomerCode: null,
  defaultCustomerName: null,
  setupCompleted: true,
  setupCompletedAt: null,
  updatedBy: null,
  updatedAt: null,
};

const SystemModulesContext = createContext<SystemModulesContextValue>({
  ...DEFAULT_CONFIG,
  loaded: false,
  isModuleEnabled: () => true,
  refreshModules: async () => undefined,
  updateModules: async () => DEFAULT_CONFIG,
});

export const SystemModulesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const token = useAuthStore((s) => s.token);
  const role = useAuthStore((s) => s.userInfo?.role);
  const [config, setConfig] = useState<SystemModulesConfig>(DEFAULT_CONFIG);
  const [loaded, setLoaded] = useState(false);

  const refreshModules = useCallback(async () => {
    if (!token || !role || role === 'CUSTOMER') {
      setLoaded(true);
      return;
    }
    try {
      const res: any = await request.get('/system-modules');
      const data = res?.data;
      if (data && typeof data === 'object') {
        setConfig({
          billingEnabled: data.billingEnabled !== false,
          fbaTransitEnabled: data.fbaTransitEnabled !== false,
          returnsVasEnabled: data.returnsVasEnabled !== false,
          defaultCustomerId: data.defaultCustomerId ?? null,
          defaultCustomerCode: data.defaultCustomerCode ?? null,
          defaultCustomerName: data.defaultCustomerName ?? null,
          setupCompleted: Boolean(data.setupCompleted),
          setupCompletedAt: data.setupCompletedAt ?? null,
          updatedBy: data.updatedBy ?? null,
          updatedAt: data.updatedAt ?? null,
        });
      }
    } catch {
      // Keep Approach A full-feature fallback if endpoint fails transiently
    } finally {
      setLoaded(true);
    }
  }, [token, role]);

  useEffect(() => {
    void refreshModules();
  }, [refreshModules]);

  const updateModules = useCallback(async (payload: UpdateSystemModulesPayload): Promise<SystemModulesConfig> => {
    const res: any = await request.put('/system-modules', payload);
    const data = res?.data;
    const next: SystemModulesConfig = {
      billingEnabled: data?.billingEnabled !== false,
      fbaTransitEnabled: data?.fbaTransitEnabled !== false,
      returnsVasEnabled: data?.returnsVasEnabled !== false,
      defaultCustomerId: data?.defaultCustomerId ?? null,
      defaultCustomerCode: data?.defaultCustomerCode ?? null,
      defaultCustomerName: data?.defaultCustomerName ?? null,
      setupCompleted: Boolean(data?.setupCompleted ?? true),
      setupCompletedAt: data?.setupCompletedAt ?? null,
      updatedBy: data?.updatedBy ?? null,
      updatedAt: data?.updatedAt ?? null,
    };
    setConfig(next);
    setLoaded(true);
    return next;
  }, []);

  const isModuleEnabled = useCallback(
    (key?: ToggleableModuleKey): boolean => {
      if (!key) return true;
      if (key === 'billing') return config.billingEnabled;
      if (key === 'fbaTransit') return config.fbaTransitEnabled;
      if (key === 'returnsVas') return config.returnsVasEnabled;
      return true;
    },
    [config.billingEnabled, config.fbaTransitEnabled, config.returnsVasEnabled],
  );

  const value = useMemo<SystemModulesContextValue>(
    () => ({
      ...config,
      loaded,
      isModuleEnabled,
      refreshModules,
      updateModules,
    }),
    [config, loaded, isModuleEnabled, refreshModules, updateModules],
  );

  return <SystemModulesContext.Provider value={value}>{children}</SystemModulesContext.Provider>;
};

export function useSystemModules(): SystemModulesContextValue {
  return useContext(SystemModulesContext);
}
