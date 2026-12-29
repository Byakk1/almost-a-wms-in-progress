import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAuthStore, setAuthRememberPreference } from '../store/auth';
import { useUiStore } from '../store/ui';
import request, { isPasswordChangeRequiredError } from '../utils/request';
import ChangePasswordModal from '../components/v4/ChangePasswordModal';
import {
  dispatchPrintJob,
  printViaSandboxedBrowser,
  WINDOWS_PDF_NOT_SUPPORTED_CODE,
} from '../utils/silentPrint';
import { getRouteLabel } from '../i18n';

// AntD 5 Modal / Form jsdom shims
if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

if (typeof window !== 'undefined' && typeof window.ResizeObserver === 'undefined') {
  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (window as any).ResizeObserver = MockResizeObserver;
}

if (typeof window !== 'undefined' && !window.getComputedStyle) {
  (window as any).getComputedStyle = () => ({ getPropertyValue: () => '' });
}

beforeEach(() => {
  useUiStore.getState().setLocale('en');
  setAuthRememberPreference(true);
  useAuthStore.getState().logout();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('v2.1.1 F-01: Forced Password Change Flow', () => {
  it('persists mustChangePassword in useAuthStore and resets it on logout', () => {
    const store = useAuthStore.getState();
    expect(store.mustChangePassword).toBe(false);

    store.setToken('tok-1');
    store.setUserInfo({ id: 'u-1', name: 'Admin', role: 'SUPER_ADMIN', email: 'admin@example.com' });
    store.setMustChangePassword(true);

    expect(useAuthStore.getState().mustChangePassword).toBe(true);
    const persisted = localStorage.getItem('wms-auth-storage');
    expect(persisted).toContain('"mustChangePassword":true');

    useAuthStore.getState().logout();
    expect(useAuthStore.getState().mustChangePassword).toBe(false);
    expect(useAuthStore.getState().token).toBeNull();
  });

  it('intercepts HTTP 403 PASSWORD_CHANGE_REQUIRED without logging out or changing URL', async () => {
    useAuthStore.getState().setToken('valid-token');
    useAuthStore.getState().setUserInfo({
      id: 'u-2',
      name: 'Operator',
      role: 'OPERATOR',
      email: 'op@example.com',
    });
    expect(useAuthStore.getState().mustChangePassword).toBe(false);

    const err403 = {
      config: { url: '/outbound-orders' },
      response: {
        status: 403,
        data: {
          code: 'PASSWORD_CHANGE_REQUIRED',
          message: 'Password change required',
        },
      },
    };
    expect(isPasswordChangeRequiredError(err403)).toBe(true);
    expect(
      isPasswordChangeRequiredError({
        response: { status: 403, data: { code: 'FORBIDDEN' } },
      }),
    ).toBe(false);

    // Invoke axios response error interceptor directly through a rejected adapter
    const origAdapter = request.defaults.adapter;
    request.defaults.adapter = () => Promise.reject(err403);
    try {
      await expect(request.get('/outbound-orders')).rejects.toBe(err403);
    } finally {
      request.defaults.adapter = origAdapter;
    }

    expect(useAuthStore.getState().mustChangePassword).toBe(true);
    expect(useAuthStore.getState().token).toBe('valid-token');
  });

  it('ChangePasswordModal forced mode is non-dismissible, supports logout, and re-authenticates on submit', async () => {
    useAuthStore.getState().setToken('old-token');
    useAuthStore.getState().setUserInfo({
      id: 'u-3',
      name: 'First Admin',
      role: 'SUPER_ADMIN',
      email: 'first@cherry-wms.local',
    });
    useAuthStore.getState().setMustChangePassword(true);

    const putSpy = vi.spyOn(request, 'put').mockResolvedValueOnce({ success: true, data: true } as any);
    const postSpy = vi.spyOn(request, 'post').mockResolvedValueOnce({
      success: true,
      data: {
        accessToken: 'fresh-token-v2',
        refreshToken: 'fresh-refresh-v2',
        user: {
          id: 'u-3',
          name: 'First Admin',
          role: 'SUPER_ADMIN',
          email: 'first@cherry-wms.local',
          warehouseId: null,
          mustChangePassword: false,
        },
      },
    } as any);

    const onClose = vi.fn();
    const onLogout = vi.fn();

    render(
      <ChangePasswordModal
        open={true}
        forced={true}
        onClose={onClose}
        onLogout={onLogout}
      />,
    );

    expect(screen.getByText('Password Change Required')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.getByRole('button', { name: /Sign Out \/ Switch Account/ })).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Enter current password'), {
      target: { value: 'OldPass123!' },
    });
    fireEvent.change(screen.getByPlaceholderText('At least 8 characters'), {
      target: { value: 'NewStrongPass99!' },
    });
    fireEvent.change(screen.getByPlaceholderText('Re-enter new password'), {
      target: { value: 'NewStrongPass99!' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Update Password/ }));

    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith('/auth/change-password', {
        oldPassword: 'OldPass123!',
        newPassword: 'NewStrongPass99!',
      });
    });

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/auth/login',
        { email: 'first@cherry-wms.local', password: 'NewStrongPass99!' },
        { silentError: true },
      );
    });

    await waitFor(() => {
      expect(useAuthStore.getState().token).toBe('fresh-token-v2');
      expect(useAuthStore.getState().mustChangePassword).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(onLogout).not.toHaveBeenCalled();
  });

  it('ChangePasswordModal voluntary mode shows Cancel button and closes cleanly', () => {
    const onClose = vi.fn();
    const onLogout = vi.fn();

    render(
      <ChangePasswordModal
        open={true}
        forced={false}
        onClose={onClose}
        onLogout={onLogout}
      />,
    );

    expect(screen.getByText('Change Password')).toBeTruthy();
    const cancelBtn = screen.getByRole('button', { name: /Cancel/ });
    fireEvent.click(cancelBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('v2.1.1 F-05, F-08 & F-14: Silent Print Fallback, atob Guard & i18n', () => {
  it('auto-falls back to browser print when print-agent returns 422 WINDOWS_PDF_NOT_SUPPORTED', async () => {
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-pdf');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: false,
          code: WINDOWS_PDF_NOT_SUPPORTED_CODE,
          error: 'Windows raw spooler does not support binary PDF',
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const result = await dispatchPrintJob(
      {
        format: 'PDF',
        payload: btoa('%PDF-1.4 test'),
        docName: 'test-label',
        printerName: 'Zebra-USB',
      },
      { mode: 'AUTO', agentUrl: 'http://127.0.0.1:19100' },
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    expect(result.transport).toBe('BROWSER');
    expect(result.silent).toBe(false);
    expect(createUrlSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it('guards atob() against data-URI prefixes and malformed base64 PDFs', () => {
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:prefixed-pdf');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(window, 'open').mockReturnValue({} as Window);

    const okRes = printViaSandboxedBrowser({
      format: 'PDF',
      payload: `data:application/pdf;base64,${btoa('%PDF-1.4 ok')}`,
      docName: 'prefixed',
    });
    expect(okRes.ok).toBe(true);
    expect(createUrlSpy).toHaveBeenCalledTimes(1);

    const badRes = printViaSandboxedBrowser({
      format: 'PDF',
      payload: '%%%NOT_VALID_BASE64%%%',
      docName: 'corrupt',
    });
    expect(badRes.ok).toBe(false);
    expect(badRes.transport).toBe('BROWSER');
    expect(badRes.detail).toContain('Invalid base64');
  });

  it('includes /domain/fba in bilingual ROUTE_LABELS', () => {
    expect(getRouteLabel('/domain/fba', 'en')).toBe('FBA Dedicated');
    expect(getRouteLabel('/domain/fba', 'zh')).toBe('FBA 专线');
  });
});
