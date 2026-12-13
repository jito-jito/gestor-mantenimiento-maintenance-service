import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphDirectoryClient } from './directory-client.js';

const SP = 'sp-1';
const ROLE_TECH = 'role-tech';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Microsoft Graph as the GraphDirectoryClient sees it, with a guest that replicates late. */
function fakeGraph(failuresBeforeReplicated: number) {
  const calls: string[] = [];
  let assignAttempts = 0;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = url.replace('https://graph.microsoft.com/v1.0', '');
    calls.push(`${method} ${path.split('?')[0]}`);
    if (url.includes('/oauth2/v2.0/token')) {
      return json({ access_token: 't', expires_in: 3600 });
    }
    if (path.startsWith('/users?')) return json({ value: [] });
    if (path === '/invitations')
      return json({ invitedUser: { id: 'guest-1' } }, 201);
    if (path.startsWith("/servicePrincipals(appId='")) {
      return json({
        id: SP,
        appRoles: [{ id: ROLE_TECH, value: 'TECHNICIAN' }],
      });
    }
    if (
      method === 'GET' &&
      path.startsWith(`/servicePrincipals/${SP}/appRoleAssignedTo`)
    ) {
      return json({ value: [] });
    }
    if (
      method === 'POST' &&
      path === `/servicePrincipals/${SP}/appRoleAssignedTo`
    ) {
      assignAttempts += 1;
      if (assignAttempts <= failuresBeforeReplicated) {
        return json(
          {
            error: {
              code: 'Request_BadRequest',
              message: 'Not a valid reference update.',
            },
          },
          400,
        );
      }
      return json({ id: 'assignment-1' }, 201);
    }
    return json({ error: { message: `unexpected ${method} ${path}` } }, 500);
  });
  return { calls, fetchMock, attempts: () => assignAttempts };
}

describe('GraphDirectoryClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    process.env.ENTRA_TENANT_ID = 'tenant';
    process.env.DIRECTORY_CLIENT_ID = 'client';
    process.env.DIRECTORY_CLIENT_SECRET = 'not-a-real-secret';
    process.env.ENTRA_APP_ID = 'app';
    process.env.INVITE_REDIRECT_URL = 'https://example.test';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('invites a new e-mail and retries the role until the guest has replicated', async () => {
    const graph = fakeGraph(2);
    vi.stubGlobal('fetch', graph.fetchMock);
    const client = new GraphDirectoryClient();

    const pending = client.provision(
      'nuevo@hotmail.com',
      'Nuevo',
      'TECHNICIAN',
    );
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toEqual({
      status: 'invited',
      oid: 'guest-1',
    });
    expect(graph.attempts()).toBe(3);
    expect(graph.calls).toContain('POST /invitations');
  });

  it('gives up with 503 when the guest never replicates', async () => {
    const graph = fakeGraph(99);
    vi.stubGlobal('fetch', graph.fetchMock);
    const client = new GraphDirectoryClient();

    const pending = client.provision(
      'nunca@hotmail.com',
      'Nunca',
      'TECHNICIAN',
    );
    const outcome = expect(pending).rejects.toMatchObject({ status: 503 });
    await vi.runAllTimersAsync();
    await outcome;
    expect(graph.attempts()).toBe(6);
  });

  it('on deactivation removes every App Role of the app from that person only', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const path = url.replace('https://graph.microsoft.com/v1.0', '');
        calls.push(`${method} ${path.split('?')[0]}`);
        if (url.includes('/oauth2/v2.0/token'))
          return json({ access_token: 't', expires_in: 3600 });
        if (path.startsWith('/users?'))
          return json({ value: [{ id: 'user-1' }] });
        if (path.startsWith("/servicePrincipals(appId='"))
          return json({
            id: SP,
            appRoles: [{ id: ROLE_TECH, value: 'TECHNICIAN' }],
          });
        if (
          method === 'GET' &&
          path.startsWith(`/servicePrincipals/${SP}/appRoleAssignedTo`)
        )
          return json({
            value: [
              { id: 'a-1', principalId: 'user-1', appRoleId: ROLE_TECH },
              { id: 'a-2', principalId: 'someone-else', appRoleId: ROLE_TECH },
              { id: 'a-3', principalId: 'user-1', appRoleId: 'role-other' },
            ],
          });
        if (method === 'DELETE') return new Response(null, { status: 204 });
        return json(
          { error: { message: `unexpected ${method} ${path}` } },
          500,
        );
      }),
    );
    const client = new GraphDirectoryClient();
    // Registered before the integration: no oid yet, found by e-mail.
    await expect(client.revoke(null, 'luis@planta.cl')).resolves.toBe(
      'existing',
    );
    expect(calls.filter((c) => c.startsWith('DELETE'))).toEqual([
      `DELETE /servicePrincipals/${SP}/appRoleAssignedTo/a-1`,
      `DELETE /servicePrincipals/${SP}/appRoleAssignedTo/a-3`,
    ]);
  });
});
