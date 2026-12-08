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
  refreshToken: string | null;
  userInfo: UserInfo | null;
  warehouseId: string | null;
  setToken: (token: string | null) => void;
  setRefreshToken: (token: string | null) => void;
  setUserInfo: (info: UserInfo | null) => void;
  setWarehouseId: (id: string | null) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      refreshToken: null,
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
        set({ token: null, refreshToken: null, userInfo: null, warehouseId: null });
      },
    }),
    {
      name: 'wms-auth-storage', // Save state to localStorage automatically
    }
  )
);
