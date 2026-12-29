import axios from 'axios';
import { message } from './feedback';
import { useAuthStore } from '../store/auth';
import { useUiStore } from '../store/ui';
import { clearCurrentUserPdaCache } from '../pages/PDA/pdaOfflineDb';

function tr(en: string, zh: string): string {
  return useUiStore.getState().locale === 'en' ? en : zh;
}

const baseURL = import.meta.env.VITE_API_URL || '/api/v1';

const request = axios.create({
  baseURL,
  timeout: 10000,
  withCredentials: true,
});

// Single-flight refresh state so concurrent 401 responses share one /auth/refresh call.
let refreshPromise: Promise<string | null> | null = null;
let lastExpiredToastAt = 0;
let lastServerErrorToastAt = 0;
let lastRoleSyncAt = 0;
let roleSyncInFlight = false;

function showThrottledServerError(text: string) {
  const now = Date.now();
  if (now - lastServerErrorToastAt < 4000) return;
  lastServerErrorToastAt = now;
  message.error({ key: 'v4-global-server-error', content: text });
}

function syncProfileOnForbidden() {
  const now = Date.now();
  if (roleSyncInFlight || now - lastRoleSyncAt < 5000) return;
  const token = useAuthStore.getState().token;
  if (!token) return;
  roleSyncInFlight = true;
  lastRoleSyncAt = now;
  axios
    .get(`${baseURL}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: 5000,
    })
    .then((res) => {
      const me = res?.data?.data;
      if (!me?.id) return;
      const store = useAuthStore.getState();
      store.setUserInfo({
        id: me.id,
        name: me.name ?? store.userInfo?.name ?? '',
        role: me.role ?? store.userInfo?.role ?? 'OPERATOR',
        email: me.email ?? store.userInfo?.email,
      });
      store.setWarehouseId(me.warehouseId ?? null);
      if (me.mustChangePassword !== undefined) {
        store.setMustChangePassword(Boolean(me.mustChangePassword));
      }
    })
    .catch(() => {
      // Ignore transient/401 errors here; main interceptor handles expiry.
    })
    .finally(() => {
      roleSyncInFlight = false;
    });
}

function redirectToLoginOnce() {
  const authState = useAuthStore.getState();
  void clearCurrentUserPdaCache(authState.userInfo?.id, authState.warehouseId);
  authState.logout();
  const now = Date.now();
  if (now - lastExpiredToastAt > 2000) {
    lastExpiredToastAt = now;
    message.error(tr('Session expired, please sign in again.', '登录状态已过期，请重新登录'));
  }
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.assign('/login');
  }
}

async function tryRefreshAccessToken(): Promise<string | null> {
  const startState = useAuthStore.getState();
  const startEpoch = startState.sessionEpoch;
  const body = startState.refreshToken ? { refreshToken: startState.refreshToken } : {};
  if (!refreshPromise) {
    refreshPromise = axios
      .post(`${baseURL}/auth/refresh`, body, { timeout: 10000, withCredentials: true })
      .then((res) => {
        const payload = res?.data?.data;
        if (!payload?.accessToken) return null;
        const store = useAuthStore.getState();
        // PRD-401: Abort session resurrection if user logged out while refresh was in flight.
        if (store.sessionEpoch !== startEpoch) return null;
        store.setToken(payload.accessToken);
        if (payload.refreshToken !== undefined) store.setRefreshToken(payload.refreshToken ?? null);
        if (payload.user) {
          store.setUserInfo({
            id: payload.user.id ?? '',
            name: payload.user.name ?? '',
            role: payload.user.role ?? 'OPERATOR',
            email: payload.user.email ?? store.userInfo?.email,
          });
          store.setWarehouseId(payload.user.warehouseId ?? null);
          if (payload.user.mustChangePassword !== undefined) {
            store.setMustChangePassword(Boolean(payload.user.mustChangePassword));
          }
        }
        return payload.accessToken as string;
      })
      .catch(() => null)
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

// Request Interceptor
request.interceptors.request.use(
  (config) => {
    // Read token from the single source of truth (persisted zustand store) that
    // AuthRoute also trusts. Reading a separate localStorage 'token' key used to
    // desync from the store and surface as spurious 401s.
    const auth = useAuthStore.getState();
    const token = auth.token;

    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    // PRD-404: For unscoped HQ roles (warehouseId === null) who picked a warehouse in V4TopBar,
    // pass the standard `?warehouseId=` read filter on GET list/dashboard queries without using
    // any spoofable header (warehouse-bound users always remain strictly JWT-scoped server-side).
    const method = String(config.method ?? 'get').toLowerCase();
    const urlPath = String(config.url ?? '');
    const selectedWhId = useUiStore.getState().selectedWarehouseId;
    const isGlobalMetadataPath =
      urlPath.startsWith('/warehouses') ||
      urlPath.startsWith('/auth/') ||
      urlPath.startsWith('/branding') ||
      urlPath.startsWith('/system-modules') ||
      urlPath.startsWith('/currencies') ||
      urlPath.startsWith('/countries') ||
      urlPath.startsWith('/portal/');
    if (
      method === 'get' &&
      !auth.warehouseId &&
      auth.userInfo?.role !== 'CUSTOMER' &&
      selectedWhId &&
      !isGlobalMetadataPath &&
      !urlPath.includes('warehouseId=') &&
      config.params?.warehouseId === undefined
    ) {
      config.params = { ...(config.params ?? {}), warehouseId: selectedWhId };
    }

    // X-Warehouse-Id used to be sent here "as specified in PRD API contracts".
    // It was removed: no backend handler ever read it, so it was a phantom
    // contract that looked like working multi-warehouse scoping and was not.
    //
    // It is deliberately NOT being implemented instead. Warehouse scope already
    // travels inside the JWT (see AuthService.signAccessToken), which the server
    // signs and can trust. Routing on a client-supplied header would let any
    // caller claim any warehouse simply by editing it — replacing a harmless
    // no-op with a real authorisation hole.

    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

/** The server's own explanation of a refused request; ValidationPipe sends an array. */
export const serverMessage = (error: any): string | undefined => {
  const m = error?.response?.data?.message;
  if (Array.isArray(m)) return m[0];
  return typeof m === 'string' && m ? m : undefined;
};

/** 409: the record changed after this screen loaded it. Close the modal and reload. */
export const isStaleError = (error: any): boolean => error?.response?.status === 409;

/** 403 PASSWORD_CHANGE_REQUIRED: backend blocks normal APIs until user rotates password. */
export const isPasswordChangeRequiredError = (error: any): boolean => {
  if (error?.response?.status !== 403) return false;
  const data = error?.response?.data;
  return (
    data?.code === 'PASSWORD_CHANGE_REQUIRED' ||
    data?.error?.code === 'PASSWORD_CHANGE_REQUIRED'
  );
};

// Response Interceptor
request.interceptors.response.use(
  (response) => {
    const { success, code, message: msg } = response.data || {};
    
    // Auto-handle structural API errors
    if (success === false || (code && code !== '0' && code !== 0)) {
      message.error(msg || 'API Request Failed');
      return Promise.reject(new Error(msg || 'Error'));
    }
    
    return response.data; // Return structural data directly usually { data }
  },
  async (error) => {
    const originalConfig = error.config as (typeof error.config & { _retry?: boolean; silentError?: boolean }) | undefined;
    const isSilent = Boolean(originalConfig?.silentError);
    if (error.response) {
      const reqUrl = String(originalConfig?.url || '');
      const isAuthEndpoint =
        reqUrl.includes('/auth/login') ||
        reqUrl.includes('/auth/refresh') ||
        reqUrl.includes('/auth/logout') ||
        reqUrl.includes('/auth/change-password');

      if (error.response.status === 401 && !isAuthEndpoint && originalConfig && !originalConfig._retry) {
        originalConfig._retry = true;
        const nextToken = await tryRefreshAccessToken();
        if (nextToken) {
          originalConfig.headers = originalConfig.headers ?? {};
          originalConfig.headers.Authorization = `Bearer ${nextToken}`;
          return request(originalConfig);
        }
        redirectToLoginOnce();
        return Promise.reject(error);
      }

      if (isPasswordChangeRequiredError(error)) {
        useAuthStore.getState().setMustChangePassword(true);
        return Promise.reject(error);
      }

      if (!isSilent) {
        switch (error.response.status) {
          case 401:
            if (!isAuthEndpoint) redirectToLoginOnce();
            else message.error(serverMessage(error) ?? 'Session expired, please login again.');
            break;
          case 403:
            message.error(serverMessage(error) ?? 'Access denied. Insufficient permissions.');
            if (!reqUrl.includes('/auth/')) syncProfileOnForbidden();
            break;
          case 404:
            message.error(serverMessage(error) ?? 'Resource not found.');
            break;
          case 500:
            showThrottledServerError(
              serverMessage(error) ?? 'Backend service unavailable or server error (500). Please check API server.'
            );
            break;
          case 400:
          case 409:
          case 422:
          case 429:
            message.error(serverMessage(error) ?? `Request Failed: ${error.message}`);
            break;
          default:
            showThrottledServerError(`Request Failed: ${error.message}`);
        }
      }
    } else if (error.request) {
      if (!isSilent) showThrottledServerError('Network Error. Please check your connection.');
    } else {
      if (!isSilent) showThrottledServerError(`Error: ${error.message}`);
    }
    return Promise.reject(error);
  }
);

export default request;
