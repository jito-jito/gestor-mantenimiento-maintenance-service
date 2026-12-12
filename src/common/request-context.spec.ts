import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PUBLIC_KEY, ROLES_KEY, RolesGuard } from './request-context.js';

function contextWith(
  headers: Record<string, string>,
  metadata: Record<string, unknown>,
): ExecutionContext {
  const req = {
    header: (name: string) => headers[name],
    actor: undefined as unknown,
  };
  const handler = () => undefined;
  Reflect.defineMetadata(ROLES_KEY, metadata[ROLES_KEY], handler);
  Reflect.defineMetadata(PUBLIC_KEY, metadata[PUBLIC_KEY], handler);
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard (AUTH_MODE=demo)', () => {
  const guard = new RolesGuard(new Reflector());

  it('allows a role listed in @Roles', () => {
    const ctx = contextWith(
      { 'X-Demo-Role': 'ADMIN', 'X-Demo-User': 'u1' },
      { [ROLES_KEY]: ['ADMIN'] },
    );
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('denies a role not listed (403)', () => {
    const ctx = contextWith(
      { 'X-Demo-Role': 'AUDITOR', 'X-Demo-User': 'u1' },
      { [ROLES_KEY]: ['ADMIN'] },
    );
    expect(() => guard.canActivate(ctx)).toThrow(
      expect.objectContaining({ status: 403 }),
    );
  });

  it('denies handlers without @Roles (deny by default)', () => {
    const ctx = contextWith(
      { 'X-Demo-Role': 'ADMIN', 'X-Demo-User': 'u1' },
      {},
    );
    expect(() => guard.canActivate(ctx)).toThrow(
      expect.objectContaining({ status: 403 }),
    );
  });

  it('rejects an unknown role as unauthenticated (401)', () => {
    const ctx = contextWith(
      { 'X-Demo-Role': 'ROOT', 'X-Demo-User': 'u1' },
      { [ROLES_KEY]: ['ADMIN'] },
    );
    expect(() => guard.canActivate(ctx)).toThrow(
      expect.objectContaining({ status: 401 }),
    );
  });

  it('lets @Public handlers through without identity', () => {
    const ctx = contextWith({}, { [PUBLIC_KEY]: true });
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('fails closed when AUTH_MODE is not demo (Entra ID not implemented yet)', () => {
    process.env.AUTH_MODE = 'entra';
    try {
      const ctx = contextWith(
        { 'X-Demo-Role': 'ADMIN', 'X-Demo-User': 'u1' },
        { [ROLES_KEY]: ['ADMIN'] },
      );
      expect(() => guard.canActivate(ctx)).toThrow(
        expect.objectContaining({ status: 401 }),
      );
    } finally {
      delete process.env.AUTH_MODE;
    }
  });
});
