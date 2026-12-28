import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface UserInfo {
  id: string;
  name: string;
  role: string;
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
  setToken: (token: string | null) => void;
  setRefreshToken: (refreshToken: string | null) => void;
  setUserInfo: (info: UserInfo | null) => void;
  setWarehouseId: (id: string | null) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      refreshToken: null,
      sessionEpoch: 0,
      userInfo: null,
      warehouseId: null,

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
        if (warehouseId) localStorage.setItem('warehouseId', warehouseId);
        else localStorage.removeItem('warehouseId');
        set({ warehouseId });
      },

      logout: () => {
        localStorage.removeItem('warehouseId');
        set((state) => ({
          token: null,
          refreshToken: null,
          userInfo: null,
          warehouseId: null,
          sessionEpoch: state.sessionEpoch + 1,
        }));
      },
    }),
    {
      name: 'wms-auth-storage',
      // PRD-401: Never persist refreshToken to localStorage; browsers use the HttpOnly cookie.
      partialize: (state) => ({
        token: state.token,
        userInfo: state.userInfo,
        warehouseId: state.warehouseId,
      }),
    },
  ),
);
