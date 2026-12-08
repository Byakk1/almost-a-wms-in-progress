import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CompletePackingDto } from './complete-packing.dto';
import { ResolveExceptionDto } from './resolve-exception.dto';
import { ShipOutboundDto } from './ship-outbound.dto';

describe('outbound DTO validation contracts', () => {
  it('validates CompletePackingDto positive weights, decimal precision, and nested packages', async () => {
    const okSingle = plainToInstance(CompletePackingDto, {
      actualWeightKg: 1.255,
      lengthCm: 30.5,
      widthCm: 20,
      heightCm: 10.2,
    });
    expect(await validate(okSingle)).toHaveLength(0);

    const badWeight = plainToInstance(CompletePackingDto, { actualWeightKg: 0 });
    expect((await validate(badWeight)).length).toBeGreaterThan(0);

    const tooManyDecimals = plainToInstance(CompletePackingDto, { actualWeightKg: 1.2345 });
    expect((await validate(tooManyDecimals)).length).toBeGreaterThan(0);

    const emptyPackages = plainToInstance(CompletePackingDto, { packages: [] });
    expect((await validate(emptyPackages)).length).toBeGreaterThan(0);

    const badNestedParcel = plainToInstance(CompletePackingDto, {
      packages: [{ actualWeightKg: -2 }],
    });
    expect((await validate(badNestedParcel)).length).toBeGreaterThan(0);
  });

  it('validates ResolveExceptionDto action enum and non-negative claimAmount', async () => {
    const okRetry = plainToInstance(ResolveExceptionDto, { action: 'RETRY', resolution: '重拣' });
    expect(await validate(okRetry)).toHaveLength(0);

    const badAction = plainToInstance(ResolveExceptionDto, { action: 'DELETE_ALL' });
    expect((await validate(badAction)).length).toBeGreaterThan(0);

    const negativeClaim = plainToInstance(ResolveExceptionDto, {
      action: 'CLAIM_CLOSED',
      claimAmount: -5,
    });
    expect((await validate(negativeClaim)).length).toBeGreaterThan(0);
  });

  it('validates ShipOutboundDto string length limits', async () => {
    const ok = plainToInstance(ShipOutboundDto, { carrier: 'PUROLATOR', trackingNo: 'TRK-123' });
    expect(await validate(ok)).toHaveLength(0);

    const tooLong = plainToInstance(ShipOutboundDto, { trackingNo: 'X'.repeat(101) });
    expect((await validate(tooLong)).length).toBeGreaterThan(0);
  });
});
