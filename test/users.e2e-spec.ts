import request from 'supertest';
import { ADMIN, AUDITOR, TECH, startTestApp } from './test-app.js';

describe('Maintenance Service /v1/users (RF-06)', () => {
  let ctx: Awaited<ReturnType<typeof startTestApp>>;
  beforeEach(async () => (ctx = await startTestApp()));
  afterEach(() => ctx.close());
  const api = () => request(ctx.app.getHttpServer());

  it('registers the caller on first use with the role of the token', async () => {
    const me = await api().get('/v1/users/me').set(TECH).expect(200);
    expect(me.body).toMatchObject({
      displayName: 'Luis Técnico',
      email: 'luis@planta.cl',
      role: 'TECHNICIAN',
      isActive: true,
    });
    const again = await api().get('/v1/users/me').set(TECH).expect(200);
    expect(again.body.id).toBe(me.body.id);
  });

  it('links a user pre-registered by e-mail at their first sign-in', async () => {
    const created = await api()
      .post('/v1/users')
      .set(ADMIN)
      .send({
        email: 'Luis@Planta.cl',
        displayName: 'Luis',
        role: 'TECHNICIAN',
      })
      .expect(201);
    expect(created.body.email).toBe('luis@planta.cl');
    const me = await api().get('/v1/users/me').set(TECH).expect(200);
    expect(me.body.id).toBe(created.body.id);
  });

  it('edits with version, filters by role and rejects duplicates', async () => {
    const u = (
      await api()
        .post('/v1/users')
        .set(ADMIN)
        .send({ email: 'x@planta.cl', displayName: 'X', role: 'AUDITOR' })
    ).body;
    await api()
      .post('/v1/users')
      .set(ADMIN)
      .send({ email: 'x@planta.cl', displayName: 'X', role: 'AUDITOR' })
      .expect(409);
    await api()
      .put(`/v1/users/${u.id}`)
      .set(ADMIN)
      .send({ displayName: 'Xavier', role: 'TECHNICIAN', version: 1 })
      .expect(200);
    await api()
      .put(`/v1/users/${u.id}`)
      .set(ADMIN)
      .send({ displayName: 'Otro', role: 'TECHNICIAN', version: 1 })
      .expect(409);
    const techs = await api()
      .get('/v1/users?role=TECHNICIAN')
      .set(AUDITOR)
      .expect(200);
    expect(
      techs.body.items.map((t: { displayName: string }) => t.displayName),
    ).toEqual(['Xavier']);
  });

  it('deactivates a user logically; that user then gets 403', async () => {
    const tech = (await api().get('/v1/users/me').set(TECH)).body;
    await api()
      .delete(`/v1/users/${tech.id}`)
      .set(ADMIN)
      .send({ reason: 'Dejó la empresa' })
      .expect(204);
    await api().get('/v1/users/me').set(TECH).expect(403);
    // H02: every endpoint, not only /users/me, while their token would still be valid.
    const denied = await api().get('/v1/tickets').set(TECH).expect(403);
    expect(denied.body.title).toBe(
      'Tu usuario fue dado de baja en la plataforma',
    );
    await api()
      .post('/v1/work-logs')
      .set(TECH)
      .send({
        assetId: '00000000-0000-4000-8000-000000000001',
        description: 'x',
        minutesSpent: 1,
      })
      .expect(403);
    const all = await api()
      .get('/v1/users?includeInactive=true')
      .set(ADMIN)
      .expect(200);
    expect(
      all.body.items.find((u: { id: string }) => u.id === tech.id).isActive,
    ).toBe(false);
  });

  it('blocks a user deactivated before their first sign-in (matched by e-mail)', async () => {
    const pre = (
      await api()
        .post('/v1/users')
        .set(ADMIN)
        .send({
          email: 'luis@planta.cl',
          displayName: 'Luis',
          role: 'TECHNICIAN',
        })
        .expect(201)
    ).body;
    await api()
      .delete(`/v1/users/${pre.id}`)
      .set(ADMIN)
      .send({ reason: 'No se incorporó' })
      .expect(204);
    await api().get('/v1/tickets').set(TECH).expect(403);
  });

  it('does not let an admin deactivate themselves, nor others manage users', async () => {
    const me = (await api().get('/v1/users/me').set(ADMIN)).body;
    await api()
      .delete(`/v1/users/${me.id}`)
      .set(ADMIN)
      .send({ reason: 'Prueba de baja' })
      .expect(422);
    await api()
      .post('/v1/users')
      .set(TECH)
      .send({ email: 'y@planta.cl', displayName: 'Y', role: 'AUDITOR' })
      .expect(403);
    await api().get('/v1/users').set(TECH).expect(403);
  });

  describe('with the Entra ID integration on', () => {
    beforeEach(() => {
      ctx.directory.enabled = true;
    });

    it('invites the e-mail, assigns the role and links the account at sign-in', async () => {
      const created = await api()
        .post('/v1/users')
        .set(ADMIN)
        .send({
          email: 'nuevo@gmail.com',
          displayName: 'Nuevo Técnico',
          role: 'TECHNICIAN',
        })
        .expect(201);
      expect(created.body).toMatchObject({
        email: 'nuevo@gmail.com',
        role: 'TECHNICIAN',
        entraOid: 'oid-nuevo@gmail.com',
        directory: 'invited',
      });
      expect(ctx.directory.calls).toEqual([
        { op: 'provision', email: 'nuevo@gmail.com', role: 'TECHNICIAN' },
      ]);
      const me = await api()
        .get('/v1/users/me')
        .set({
          'X-Demo-Role': 'TECHNICIAN',
          'X-Demo-User': 'oid-nuevo@gmail.com',
          'X-Demo-Name': 'Nuevo',
        })
        .expect(200);
      expect(me.body.id).toBe(created.body.id);
    });

    it('only assigns the role to a person already in the tenant', async () => {
      ctx.directory.existing.add('ya@planta.cl');
      const created = await api()
        .post('/v1/users')
        .set(ADMIN)
        .send({
          email: 'ya@planta.cl',
          displayName: 'Ya Existe',
          role: 'AUDITOR',
        })
        .expect(201);
      expect(created.body.directory).toBe('existing');
    });

    it('saves nothing when Entra ID does not answer', async () => {
      ctx.directory.failing = true;
      const res = await api()
        .post('/v1/users')
        .set(ADMIN)
        .send({
          email: 'caido@planta.cl',
          displayName: 'Caído',
          role: 'AUDITOR',
        })
        .expect(503);
      expect(res.body.title).toContain('Entra ID');
      const list = await api().get('/v1/users?q=caido').set(ADMIN).expect(200);
      expect(list.body.total).toBe(0);
    });

    it('does not call Entra ID for a duplicate e-mail', async () => {
      await api()
        .post('/v1/users')
        .set(ADMIN)
        .send({ email: 'dup@planta.cl', displayName: 'Dup', role: 'AUDITOR' })
        .expect(201);
      await api()
        .post('/v1/users')
        .set(ADMIN)
        .send({ email: 'dup@planta.cl', displayName: 'Dup 2', role: 'AUDITOR' })
        .expect(409);
      expect(ctx.directory.calls).toHaveLength(1);
    });

    it('removes the App Role on deactivation, and keeps the user active if Entra ID fails', async () => {
      const u = (
        await api()
          .post('/v1/users')
          .set(ADMIN)
          .send({
            email: 'baja@planta.cl',
            displayName: 'Baja',
            role: 'TECHNICIAN',
          })
          .expect(201)
      ).body;

      ctx.directory.failing = true;
      const down = await api()
        .delete(`/v1/users/${u.id}`)
        .set(ADMIN)
        .send({ reason: 'Dejó la empresa' })
        .expect(503);
      expect(down.body.title).toContain('Entra ID');
      expect(
        (await api().get(`/v1/users/${u.id}`).set(ADMIN)).body.isActive,
      ).toBe(true);

      ctx.directory.failing = false;
      await api()
        .delete(`/v1/users/${u.id}`)
        .set(ADMIN)
        .send({ reason: 'Dejó la empresa' })
        .expect(204);
      expect(ctx.directory.calls.filter((c) => c.op === 'revoke')).toEqual([
        { op: 'revoke', email: 'baja@planta.cl', oid: 'oid-baja@planta.cl' },
      ]);
      await api()
        .get('/v1/tickets')
        .set({
          'X-Demo-Role': 'TECHNICIAN',
          'X-Demo-User': 'oid-baja@planta.cl',
        })
        .expect(403);
    });

    it('moves the App Role only when the role changes, and keeps it if Entra ID fails', async () => {
      const u = (
        await api()
          .post('/v1/users')
          .set(ADMIN)
          .send({
            email: 'rol@planta.cl',
            displayName: 'Rol',
            role: 'TECHNICIAN',
          })
          .expect(201)
      ).body;
      await api()
        .put(`/v1/users/${u.id}`)
        .set(ADMIN)
        .send({ displayName: 'Rol Editado', role: 'TECHNICIAN', version: 1 })
        .expect(200);
      expect(
        ctx.directory.calls.filter((c) => c.op === 'setRole'),
      ).toHaveLength(0);

      ctx.directory.failing = true;
      await api()
        .put(`/v1/users/${u.id}`)
        .set(ADMIN)
        .send({ displayName: 'Rol Editado', role: 'AUDITOR', version: 2 })
        .expect(503);
      expect((await api().get(`/v1/users/${u.id}`).set(ADMIN)).body.role).toBe(
        'TECHNICIAN',
      );

      ctx.directory.failing = false;
      const changed = await api()
        .put(`/v1/users/${u.id}`)
        .set(ADMIN)
        .send({ displayName: 'Rol Editado', role: 'AUDITOR', version: 2 })
        .expect(200);
      expect(changed.body.role).toBe('AUDITOR');
      expect(ctx.directory.calls.at(-1)).toEqual({
        op: 'setRole',
        email: 'rol@planta.cl',
        role: 'AUDITOR',
        oid: 'oid-rol@planta.cl',
      });
    });
  });
});
