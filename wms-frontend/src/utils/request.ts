import axios from 'axios';
import { message } from 'antd';
import { useAuthStore } from '../store/auth';

const request = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api/v1',
  timeout: 10000,
});

// Request Interceptor
request.interceptors.request.use(
  (config) => {
    // Read token from the single source of truth (persisted zustand store) that
    // AuthRoute also trusts. Reading a separate localStorage 'token' key used to
    // desync from the store and surface as spurious 401s.
    const token = useAuthStore.getState().token;

    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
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
  (error) => {
    if (error.response) {
      switch (error.response.status) {
        case 401:
          message.error('Session expired, please login again.');
          // TODO: handle redirect to login
          break;
        case 403:
          message.error(serverMessage(error) ?? 'Access denied. Insufficient permissions.');
          break;
        case 404:
          message.error('Resource not found.');
          break;
        case 500:
          message.error('Internal Server Error. Please contact support.');
          break;
        case 400:
        case 409:
        case 422:
          message.error(serverMessage(error) ?? `Request Failed: ${error.message}`);
          break;
        default:
          message.error(`Request Failed: ${error.message}`);
      }
    } else if (error.request) {
      message.error('Network Error. Please check your connection.');
    } else {
      message.error(`Error: ${error.message}`);
    }
    return Promise.reject(error);
  }
);

export default request;
