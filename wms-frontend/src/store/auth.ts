import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';

interface UserInfo {
  id: string;
  name: string;
  role: string;
  email?: string;
  avatar?: string;
}

interface AuthState {
  token: string | null;
  /** Kept in-memory only for non-cookie API/PDA fallback; never persisted to localStorage (PRD-401). */
  refreshToken: string | null;
  /** Monotonic counter preventing post-logout in-flight refresh resurrection (PRD-401). */
  sessionEpoch: number;
  userInfo: UserInfo | null;
  warehouseId: string | null;
  mustChangePassword: boolean;
  setToken: (token: string | null) => void;
  setRefreshToken: (refreshToken: string | null) => void;
  setUserInfo: (info: UserInfo | null) => void;
  setWarehouseId: (id: string | null) => void;
  setMustChangePassword: (val: boolean) => void;
  logout: () => void;
}

const SESSION_ONLY_FLAG = 'wms-auth-session-only';

/** PRD-404: Wire Login "Remember me" checkbox — sessionStorage when unchecked, localStorage when checked. */
export function setAuthRememberPreference(remember: boolean): void {
  try {
    if (remember) {
      sessionStorage.removeItem(SESSION_ONLY_FLAG);
    } else {
      sessionStorage.setItem(SESSION_ONLY_FLAG, '1');
      localStorage.removeItem('wms-auth-storage');
    }
  } catch {
    // ignore restricted storage contexts
  }
}

const dualAuthStorage: StateStorage = {
  getItem: (name) => {
    try {
      const fromSession = sessionStorage.getItem(name);
      if (fromSession !== null) return fromSession;
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      if (sessionStorage.getItem(SESSION_ONLY_FLAG) === '1') {
        sessionStorage.setItem(name, value);
        localStorage.removeItem(name);
      } else {
        localStorage.setItem(name, value);
        sessionStorage.removeItem(name);
      }
    } catch {
      // ignore quota errors
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
      sessionStorage.removeItem(name);
      sessionStorage.removeItem(SESSION_ONLY_FLAG);
    } catch {
      // ignore
    }
  },
};

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      refreshToken: null,
      sessionEpoch: 0,
      userInfo: null,
      warehouseId: null,
      mustChangePassword: false,

      setToken: (token) => {
        set({ token });
      },

      setRefreshToken: (refreshToken) => {
        set({ refreshToken });
      },

      setUserInfo: (userInfo) => {
        set({ userInfo });
      },

      setWarehouseId: (warehouseId) => {
        try {
          if (warehouseId) localStorage.setItem('warehouseId', warehouseId);
          else localStorage.removeItem('warehouseId');
        } catch {
          // ignore
        }
        set({ warehouseId });
      },

      setMustChangePassword: (mustChangePassword) => {
        set({ mustChangePassword: Boolean(mustChangePassword) });
      },

      logout: () => {
        try {
          localStorage.removeItem('warehouseId');
          sessionStorage.removeItem(SESSION_ONLY_FLAG);
          sessionStorage.removeItem('wms-auth-storage');
        } catch {
          // ignore
        }
        set((state) => ({
          token: null,
          refreshToken: null,
          userInfo: null,
          warehouseId: null,
          mustChangePassword: false,
          sessionEpoch: state.sessionEpoch + 1,
        }));
      },
    }),
    {
      name: 'wms-auth-storage',
      storage: createJSONStorage(() => dualAuthStorage),
      // PRD-401: Never persist refreshToken to localStorage; browsers use the HttpOnly cookie.
      partialize: (state) => ({
        token: state.token,
        userInfo: state.userInfo,
        warehouseId: state.warehouseId,
        mustChangePassword: state.mustChangePassword,
      }),
    },
  ),
);
