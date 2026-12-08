import { assembleCharges } from './charge-calculator';

describe('assembleCharges billing & tax invariants', () => {
  it('stacks base freight + handling + surcharges, then applies non-compounded taxes', () => {
    // QC: 5% GST + 9.975% QST (additive, non-compounded)
    const result = assembleCharges({
      base: 100,
      additionalTaxableBase: [{ code: 'OUTBOUND_HANDLING', name: '出库操作费', amount: 20 }],
      surcharges: [
        { code: 'PEAK', name: '旺季附加费', calcType: 'FLAT', value: 10, taxable: true },
        // PERCENT_OF_BASE multiplies base freight (100), NOT handling (20)
        { code: 'RTS', name: '退件费', calcType: 'PERCENT_OF_BASE', value: 15, taxable: true },
      ],
      taxes: [
        { jurisdiction: 'QC', taxType: 'GST', ratePercent: 5 },
        { jurisdiction: 'QC', taxType: 'QST', ratePercent: 9.975 },
      ],
    });

    expect(result.base).toBe(100);
    expect(result.surcharges).toBe(25); // 10 + 15% of 100
    expect(result.taxableSubtotal).toBe(145); // 100 + 20 + 10 + 15
    const gst = result.lines.find((l) => l.code === 'GST_QC')!;
    const qst = result.lines.find((l) => l.code === 'QST_QC')!;
    expect(gst.amount).toBe(7.25); // 145 * 5%
    expect(qst.amount).toBe(14.46); // round2(145 * 9.975%)
    expect(result.tax).toBe(21.71);
    expect(result.total).toBe(166.71);
    expect(result.isProvisional).toBe(false);
    expect(result.warnings).toHaveLength(0);
  });

  it('keeps PASS_THROUGH fuel null + provisional when actual is absent (never defaults to 0)', () => {
    const provisional = assembleCharges({
      base: 50,
      surcharges: [{ code: 'FUEL', name: '燃油附加费', calcType: 'PASS_THROUGH', value: null }],
      taxes: [{ jurisdiction: 'ON', taxType: 'HST', ratePercent: 13 }],
    });

    expect(provisional.isProvisional).toBe(true);
    expect(provisional.pending).toEqual(['FUEL']);
    const fuelLine = provisional.lines.find((l) => l.code === 'FUEL')!;
    expect(fuelLine.amount).toBeNull();
    expect(fuelLine.pending).toBe(true);
    expect(provisional.warnings.some((w) => w.includes('FUEL'))).toBe(true);
    expect(provisional.tax).toBe(6.5); // 50 * 13%

    // Once carrier actual arrives, tax recomputes over base + fuel
    const finalized = assembleCharges({
      base: 50,
      surcharges: [{ code: 'FUEL', name: '燃油附加费', calcType: 'PASS_THROUGH', value: null }],
      actuals: [{ code: 'FUEL', amount: 10 }],
      taxes: [{ jurisdiction: 'ON', taxType: 'HST', ratePercent: 13 }],
    });

    expect(finalized.isProvisional).toBe(false);
    expect(finalized.pending).toEqual([]);
    expect(finalized.taxableSubtotal).toBe(60);
    expect(finalized.tax).toBe(7.8); // 60 * 13%
    expect(finalized.total).toBe(67.8);
  });

  it('supports AU 10% GST, NZ 15% GST, 0% export zero-rating, and warns when no tax rates match', () => {
    const au = assembleCharges({
      base: 100,
      surcharges: [],
      taxes: [{ jurisdiction: 'AU', taxType: 'GST', ratePercent: 10 }],
    });
    expect(au.tax).toBe(10);

    const nz = assembleCharges({
      base: 100,
      surcharges: [],
      taxes: [{ jurisdiction: 'NZ', taxType: 'GST', ratePercent: 15 }],
    });
    expect(nz.tax).toBe(15);

    const exp = assembleCharges({
      base: 100,
      surcharges: [],
      taxes: [{ jurisdiction: 'US', taxType: 'EXPORT', ratePercent: 0 }],
    });
    expect(exp.tax).toBe(0);
    expect(exp.warnings).toHaveLength(0);

    const unmatched = assembleCharges({ base: 100, surcharges: [], taxes: [] });
    expect(unmatched.tax).toBe(0);
    expect(unmatched.warnings.length).toBeGreaterThan(0);
  });

  it('rounds fractional handling consistently and keeps QC tax totals invariant to tax input order (ablation regression)', () => {
    const forward = assembleCharges({
      base: 100,
      additionalTaxableBase: [{ code: 'HANDLING', name: '操作费', amount: 10.125 }],
      surcharges: [],
      taxes: [
        { jurisdiction: 'QC', taxType: 'GST', ratePercent: 5 },
        { jurisdiction: 'QC', taxType: 'QST', ratePercent: 9.975 },
      ],
    });
    const reversed = assembleCharges({
      base: 100,
      additionalTaxableBase: [{ code: 'HANDLING', name: '操作费', amount: 10.125 }],
      surcharges: [],
      taxes: [
        { jurisdiction: 'QC', taxType: 'QST', ratePercent: 9.975 },
        { jurisdiction: 'QC', taxType: 'GST', ratePercent: 5 },
      ],
    });
    const handlingLine = forward.lines.find((l) => l.code === 'HANDLING')!;
    expect(handlingLine.amount).toBe(10.13);
    expect(forward.taxableSubtotal).toBe(110.13);
    expect(forward.tax).toBe(reversed.tax);
    expect(forward.total).toBe(reversed.total);
  });
});
