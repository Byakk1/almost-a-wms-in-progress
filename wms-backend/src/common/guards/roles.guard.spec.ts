import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { HUMAN_SESSION_ONLY_KEY } from '../decorators/human-session-only.decorator';

function mockContext(user: Record<string, unknown> | undefined): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard RBAC & human-session invariants', () => {
  it('blocks API key sessions on @HumanSessionOnly endpoints', () => {
    const reflector = {
      getAllAndOverride: jest.fn((key: string) =>
        key === HUMAN_SESSION_ONLY_KEY ? true : ['SUPER_ADMIN'],
      ),
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);

    expect(() =>
      guard.canActivate(mockContext({ role: 'SUPER_ADMIN', apiKeyId: 'ak-1' })),
    ).toThrow(ForbiddenException);
    expect(guard.canActivate(mockContext({ role: 'SUPER_ADMIN' }))).toBe(true);
  });

  it('rejects missing or unauthorized roles with 403 and allows matching roles', () => {
    const reflector = {
      getAllAndOverride: jest.fn((key: string) =>
        key === ROLES_KEY ? ['SUPER_ADMIN', 'FINANCE'] : false,
      ),
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);

    expect(() => guard.canActivate(mockContext(undefined))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(mockContext({ role: 'OPERATOR' }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(mockContext({ role: 'CUSTOMER' }))).toThrow(ForbiddenException);
    expect(guard.canActivate(mockContext({ role: 'FINANCE' }))).toBe(true);
  });
});
