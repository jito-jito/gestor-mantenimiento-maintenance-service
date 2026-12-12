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
    const all = await api()
      .get('/v1/users?includeInactive=true')
      .set(ADMIN)
      .expect(200);
    expect(
      all.body.items.find((u: { id: string }) => u.id === tech.id).isActive,
    ).toBe(false);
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
});
