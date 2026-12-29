import { createContext, useContext } from 'react';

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

export interface SystemModulesContextValue extends SystemModulesConfig {
  loaded: boolean;
  isModuleEnabled: (key?: ToggleableModuleKey) => boolean;
  refreshModules: () => Promise<void>;
  updateModules: (payload: UpdateSystemModulesPayload) => Promise<SystemModulesConfig>;
}

// Approach A safe default while loading: all modules enabled, setupCompleted=true so modal never flashes prematurely.
export const DEFAULT_SYSTEM_MODULES_CONFIG: SystemModulesConfig = {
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

export const SystemModulesContext = createContext<SystemModulesContextValue>({
  ...DEFAULT_SYSTEM_MODULES_CONFIG,
  loaded: false,
  isModuleEnabled: () => true,
  refreshModules: async () => undefined,
  updateModules: async () => DEFAULT_SYSTEM_MODULES_CONFIG,
});

export function useSystemModules(): SystemModulesContextValue {
  return useContext(SystemModulesContext);
}
