import React from 'react';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ErrorBoundary } from '../components/v4/ErrorBoundary';
import { formatCustomerLabel, getCustomerCode } from '../utils/customerLabel';
import { canAccessPath } from '../router/permissions';
import { findModuleKeyForPath } from '../router/routes';
import { parseGs1Barcode } from '../utils/gs1Parser';
import { parseScaleReading, ScaleReadingFilter } from '../utils/webSerialScale';
import { applyBrandingUpdate } from '../hooks/useBranding';
import { setAuthRememberPreference, useAuthStore } from '../store/auth';
import { resolvePdaDbName } from '../pages/PDA/pdaOfflineDb';

afterEach(() => {
  cleanup();
});

describe('PRD-404 Frontend Reliability & PRD-403 Hardware Regression Suite', () => {
  it('ErrorBoundary isolates a crashed tab and recovers on click', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let shouldCrash = true;
    const FlakyTab: React.FC = () => {
      if (shouldCrash) throw new Error('Simulated tab crash');
      return <div data-testid="recovered-tab">Tab OK</div>;
    };

    render(
      <ErrorBoundary scope="tab" tabTitle="Orders">
        <FlakyTab />
      </ErrorBoundary>,
    );

    expect(screen.getByText(/Simulated tab crash/)).toBeTruthy();
    shouldCrash = false;
    fireEvent.click(screen.getByText(/Reload Tab/));
    expect(screen.getByTestId('recovered-tab').textContent).toBe('Tab OK');
    errSpy.mockRestore();
  });

  it('formatCustomerLabel & getCustomerCode never render "undefined ·" for customerCode or code shapes', () => {
    expect(formatCustomerLabel({ customerCode: 'CUST-01', name: 'Acme LLC' })).toBe('CUST-01 · Acme LLC');
    expect(formatCustomerLabel({ code: 'CUST-02', name: 'Beta Co' })).toBe('CUST-02 · Beta Co');
    expect(formatCustomerLabel({ name: 'Solo Name' })).toBe('Solo Name');
    expect(getCustomerCode({ customerCode: 'C9' })).toBe('C9');
    expect(formatCustomerLabel(null)).toBe('—');
  });

  it('canAccessPath strips query params (S1 ?stage=arrival) and findModuleKeyForPath resolves disabled modules', () => {
    expect(canAccessPath('/inbound/receiving?stage=arrival', 'OPERATOR')).toBe(true);
    expect(canAccessPath('/inbound/receiving?stage=arrival', 'CUSTOMER')).toBe(false);
    expect(findModuleKeyForPath('/fba/orders')).toBe('fbaTransit');
    expect(findModuleKeyForPath('/fee/billing')).toBe('billing');
    expect(findModuleKeyForPath('/warehouse/vas')).toBe('returnsVas');
    expect(findModuleKeyForPath('/dashboard')).toBeUndefined();
  });

  it('GS1-128 parser extracts GTIN, Lot, Expiry (including DD=00 leap month end), and Qty', () => {
    const g1 = parseGs1Barcode('(01)00614141123452(10)LOT99(17)271231');
    expect(g1.isGs1).toBe(true);
    expect(g1.gtin).toBe('00614141123452');
    expect(g1.lotNo).toBe('LOT99');
    expect(g1.expiryDate).toBe('2027-12-31');

    const g2 = parseGs1Barcode(']C101006141411234521728020010B42\x1d3712');
    expect(g2.isGs1).toBe(true);
    expect(g2.expiryDate).toBe('2028-02-29');
    expect(g2.lotNo).toBe('B42');
    expect(g2.qty).toBe(12);
  });

  it('WebSerial ScaleReadingFilter gates unstable frames and emits tare reset on 0.000 kg', () => {
    const filter = new ScaleReadingFilter();
    const unstable = parseScaleReading('US,GS,+ 1.250 kg')!;
    expect(unstable.stable).toBe(false);
    expect(filter.ingest(unstable).emitReading?.stable).toBe(false);

    const stable = parseScaleReading('ST,GS,+ 1.250 kg')!;
    expect(filter.ingest(stable).emitReading?.stable).toBe(true);

    const zero = parseScaleReading('ST,GS,+ 0.000 kg')!;
    expect(zero.isZero).toBe(true);
    expect(filter.ingest({ ...zero, timestamp: 1000 }).emitTareReset).toBe(false);
    expect(filter.ingest({ ...zero, timestamp: 1350 }).emitTareReset).toBe(true);
  });

  it('useBranding applies custom primaryColor/favicon while preserving V4 dual-theme tokens for default branding', () => {
    applyBrandingUpdate({
      brandName: 'Custom 3PL',
      primaryColor: '#0F766E',
      faviconUrl: 'https://example.com/favicon.png',
    });
    expect(document.title).toBe('Custom 3PL');
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('#0F766E');
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    expect(link?.href).toContain('favicon.png');

    // Default fallback color (#2563EB) must NOT override V4 Light Navy / Dark Magenta CSS tokens
    applyBrandingUpdate({ brandName: 'Cherry WMS', primaryColor: '#2563EB' });
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
  });

  it('Auth remember=false stores session in sessionStorage and PDA IndexedDB isolates per user+warehouse', () => {
    setAuthRememberPreference(false);
    useAuthStore.getState().setToken('tok-session-only');
    useAuthStore.getState().setUserInfo({ id: 'op-A', name: 'Op A', role: 'OPERATOR' });
    useAuthStore.getState().setWarehouseId('wh-1');

    expect(sessionStorage.getItem('wms-auth-storage')).toContain('tok-session-only');
    expect(localStorage.getItem('wms-auth-storage')).toBeNull();
    expect(resolvePdaDbName()).toBe('cherry_wms_pda_v2_op-A_wh-1');
    expect(resolvePdaDbName('op-B', 'wh-1')).toBe('cherry_wms_pda_v2_op-B_wh-1');

    useAuthStore.getState().logout();
    setAuthRememberPreference(true);
  });
});
