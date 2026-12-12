import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import {
  INTERNAL_KEY,
  PUBLIC_KEY,
  ROLES_KEY,
  RolesGuard,
  setEntraKeysForTesting,
} from './request-context.js';

function contextWith(
  headers: Record<string, string>,
  metadata: Record<string, unknown>,
): { ctx: ExecutionContext; req: { actor?: unknown } } {
  const req = {
    header: (name: string) => headers[name],
    actor: undefined as unknown,
  };
  const handler = () => undefined;
  Reflect.defineMetadata(ROLES_KEY, metadata[ROLES_KEY], handler);
  Reflect.defineMetadata(PUBLIC_KEY, metadata[PUBLIC_KEY], handler);
  Reflect.defineMetadata(INTERNAL_KEY, metadata[INTERNAL_KEY], handler);
  const ctx = {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { ctx, req };
}

const guard = new RolesGuard(new Reflector());

describe('RolesGuard (AUTH_MODE=demo)', () => {
  it('allows a role listed in @Roles', async () => {
    const { ctx } = contextWith(
      { 'X-Demo-Role': 'ADMIN', 'X-Demo-User': 'u1' },
      { [ROLES_KEY]: ['ADMIN'] },
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('denies a role not listed (403)', async () => {
    const { ctx } = contextWith(
      { 'X-Demo-Role': 'AUDITOR', 'X-Demo-User': 'u1' },
      { [ROLES_KEY]: ['ADMIN'] },
    );
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 403 });
  });

  it('denies handlers without @Roles (deny by default)', async () => {
    const { ctx } = contextWith(
      { 'X-Demo-Role': 'ADMIN', 'X-Demo-User': 'u1' },
      {},
    );
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 403 });
  });

  it('rejects an unknown role as unauthenticated (401)', async () => {
    const { ctx } = contextWith(
      { 'X-Demo-Role': 'ROOT', 'X-Demo-User': 'u1' },
      { [ROLES_KEY]: ['ADMIN'] },
    );
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 401 });
  });

  it('lets @Public handlers through without identity', async () => {
    const { ctx } = contextWith({}, { [PUBLIC_KEY]: true });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('fails closed with an unknown AUTH_MODE', async () => {
    process.env.AUTH_MODE = 'other';
    try {
      const { ctx } = contextWith(
        { 'X-Demo-Role': 'ADMIN', 'X-Demo-User': 'u1' },
        { [ROLES_KEY]: ['ADMIN'] },
      );
      await expect(guard.canActivate(ctx)).rejects.toMatchObject({
        status: 401,
      });
    } finally {
      delete process.env.AUTH_MODE;
    }
  });
});

describe('RolesGuard (AUTH_MODE=entra)', () => {
  const tenant = '11111111-2222-3333-4444-555555555555';
  const audience = 'api://test-client-id';
  let sign: (
    claims: Record<string, unknown>,
    opts?: { iss?: string; aud?: string; exp?: string },
  ) => Promise<string>;
  let foreignSign: typeof sign;

  beforeAll(async () => {
    const own = await generateKeyPair('RS256');
    const foreign = await generateKeyPair('RS256');
    const jwk = {
      ...(await exportJWK(own.publicKey)),
      kid: 'k1',
      alg: 'RS256',
    };
    setEntraKeysForTesting(createLocalJWKSet({ keys: [jwk] }));
    const make =
      (key: CryptoKey, kid: string): typeof sign =>
      (claims, opts = {}) =>
        new SignJWT({ tid: tenant, ...claims })
          .setProtectedHeader({ alg: 'RS256', kid })
          .setIssuer(opts.iss ?? `https://sts.windows.net/${tenant}/`)
          .setAudience(opts.aud ?? audience)
          .setIssuedAt()
          .setExpirationTime(opts.exp ?? '10m')
          .sign(key);
    sign = make(own.privateKey, 'k1');
    foreignSign = make(foreign.privateKey, 'k1');
    process.env.AUTH_MODE = 'entra';
    process.env.ENTRA_TENANT_ID = tenant;
    process.env.ENTRA_API_AUDIENCE = audience;
  });

  afterAll(() => {
    setEntraKeysForTesting(undefined);
    delete process.env.AUTH_MODE;
    delete process.env.ENTRA_TENANT_ID;
    delete process.env.ENTRA_API_AUDIENCE;
  });

  const withToken = (token: string, roles: string[] = ['ADMIN']) =>
    contextWith({ Authorization: `Bearer ${token}` }, { [ROLES_KEY]: roles });

  it('accepts a valid token and takes role and id from the claims', async () => {
    const { ctx, req } = withToken(
      await sign({ oid: 'user-1', roles: ['TECHNICIAN'] }),
      ['TECHNICIAN'],
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.actor).toMatchObject({ id: 'user-1', role: 'TECHNICIAN' });
  });

  it('accepts v2 tokens (issuer login.microsoftonline.com/.../v2.0)', async () => {
    const { ctx } = withToken(
      await sign(
        { oid: 'user-1', roles: ['ADMIN'] },
        { iss: `https://login.microsoftonline.com/${tenant}/v2.0` },
      ),
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('applies the role from the token (403 when not allowed)', async () => {
    const { ctx } = withToken(await sign({ oid: 'u', roles: ['AUDITOR'] }));
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 403 });
  });

  it.each([
    ['without token', async () => ''],
    [
      'signed by another key',
      async () => foreignSign({ oid: 'u', roles: ['ADMIN'] }),
    ],
    [
      'for another API',
      async () => sign({ oid: 'u', roles: ['ADMIN'] }, { aud: 'api://other' }),
    ],
    [
      'from another tenant',
      async () =>
        sign(
          { oid: 'u', roles: ['ADMIN'] },
          { iss: 'https://sts.windows.net/other/' },
        ),
    ],
    [
      'expired',
      async () => sign({ oid: 'u', roles: ['ADMIN'] }, { exp: '-5m' }),
    ],
    ['without an app role', async () => sign({ oid: 'u' })],
  ])('rejects a token %s (401)', async (_, token) => {
    const { ctx } = withToken(await token());
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 401 });
  });

  it('ignores the demo headers', async () => {
    const { ctx } = contextWith(
      { 'X-Demo-Role': 'ADMIN', 'X-Demo-User': 'u1' },
      { [ROLES_KEY]: ['ADMIN'] },
    );
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 401 });
  });
});

describe('RolesGuard (@Internal routes)', () => {
  beforeAll(() => (process.env.INTERNAL_API_KEY = 'a-long-shared-service-key'));
  afterAll(() => delete process.env.INTERNAL_API_KEY);

  it('accepts the shared service key', async () => {
    const { ctx } = contextWith(
      { 'X-Internal-Key': 'a-long-shared-service-key' },
      { [INTERNAL_KEY]: true },
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it.each([
    ['without key', {}],
    ['with a wrong key', { 'X-Internal-Key': 'a-long-shared-service-kez' }],
    [
      'with a user identity only',
      { 'X-Demo-Role': 'ADMIN', 'X-Demo-User': 'u1' },
    ],
  ])('rejects a call %s (401)', async (_, headers) => {
    const { ctx } = contextWith(headers as Record<string, string>, {
      [INTERNAL_KEY]: true,
    });
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 401 });
  });
});
