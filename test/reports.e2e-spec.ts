import { eq } from 'drizzle-orm';
import request from 'supertest';
import { todayInChile } from '../src/common/dates.js';
import { tickets } from '../src/db/schema.js';
import { ADMIN, AUDITOR, TECH, startTestApp } from './test-app.js';

const A1 = '11111111-1111-4111-8111-111111111111';
const A2 = '22222222-2222-4222-8222-222222222222';

describe('Maintenance Service /v1/reports (RF-04)', () => {
  let ctx: Awaited<ReturnType<typeof startTestApp>>;
  beforeEach(async () => {
    ctx = await startTestApp();
    ctx.assets.add({ id: A1, assetCode: 'ACT-0001', name: 'Compresor' });
    ctx.assets.add({ id: A2, assetCode: 'ACT-0002', name: 'Torno' });
  });
  afterEach(() => ctx.close());
  const api = () => request(ctx.app.getHttpServer());

  /** A ticket with fixed times, as CP-40 and CP-41 of the test plan describe them. */
  const ticket = async (
    assetId: string,
    times?: { created: string; started: string; resolved?: string },
  ) => {
    const t = (
      await api()
        .post('/v1/tickets')
        .set(ADMIN)
        .send({
          title: 'Falla',
          description: 'Falla de prueba',
          priority: 'NORMAL',
          assetId,
        })
        .expect(201)
    ).body;
    if (times) {
      await ctx.db
        .update(tickets)
        .set({
          createdAt: new Date(times.created),
          startedAt: new Date(times.started),
          resolvedAt: times.resolved ? new Date(times.resolved) : null,
          status: times.resolved ? 'CLOSED' : 'IN_PROGRESS',
        })
        .where(eq(tickets.id, t.id));
    }
    return t;
  };

  it('CP-40 / CP-41: average response 20 min and repair 90 min with known times', async () => {
    const day = todayInChile();
    await ticket(A1, {
      created: `${day}T13:00:00Z`,
      started: `${day}T13:10:00Z`,
      resolved: `${day}T14:10:00Z`,
    });
    await ticket(A1, {
      created: `${day}T14:00:00Z`,
      started: `${day}T14:30:00Z`,
      resolved: `${day}T16:30:00Z`,
    });
    await ticket(A2);

    const s = await api().get('/v1/reports/summary').set(AUDITOR).expect(200);
    expect(s.body.avgResponseMinutes).toEqual([
      { priority: 'NORMAL', tickets: 2, avgMinutes: 20 },
    ]);
    expect(s.body.avgRepairMinutes).toEqual([
      { priority: 'NORMAL', tickets: 2, avgMinutes: 90 },
    ]);
    expect(s.body.failuresByAsset[0]).toMatchObject({
      assetCode: 'ACT-0001',
      failures: 2,
    });
    expect(s.body.ticketsByStatus).toEqual(
      expect.arrayContaining([
        { status: 'CLOSED', tickets: 2 },
        { status: 'OPEN', tickets: 1 },
      ]),
    );
  });

  it('saves a report definition and computes its results', async () => {
    await ticket(A2);
    const r = (
      await api()
        .post('/v1/reports')
        .set(AUDITOR)
        .send({
          name: 'Fallas por máquina',
          type: 'FAILURES_BY_ASSET',
          params: { top: 3 },
        })
        .expect(201)
    ).body;
    const res = await api()
      .get(`/v1/reports/${r.id}/results`)
      .set(ADMIN)
      .expect(200);
    expect(res.body).toMatchObject({
      type: 'FAILURES_BY_ASSET',
      rows: [{ assetCode: 'ACT-0002', failures: 1 }],
    });
    expect(res.body.report.name).toBe('Fallas por máquina');
  });

  it('lets the auditor edit only their own reports; technicians cannot see reports', async () => {
    const mine = (
      await api()
        .post('/v1/reports')
        .set(AUDITOR)
        .send({ name: 'Mío', type: 'TICKETS_BY_STATUS' })
    ).body;
    const admins = (
      await api()
        .post('/v1/reports')
        .set(ADMIN)
        .send({ name: 'Del admin', type: 'AVG_REPAIR_TIME' })
    ).body;
    await api()
      .put(`/v1/reports/${mine.id}`)
      .set(AUDITOR)
      .send({
        name: 'Mío v2',
        type: 'TICKETS_BY_STATUS',
        params: {},
        version: 1,
      })
      .expect(200);
    await api()
      .put(`/v1/reports/${admins.id}`)
      .set(AUDITOR)
      .send({ name: 'Cambio', type: 'AVG_REPAIR_TIME', params: {}, version: 1 })
      .expect(403);
    await api()
      .delete(`/v1/reports/${mine.id}`)
      .set(AUDITOR)
      .send({ reason: 'Ya no se usa' })
      .expect(204);
    await api().get('/v1/reports').set(TECH).expect(403);
    await api().get('/v1/reports/summary').set(TECH).expect(403);
  });

  it('rejects an invalid range (400) and an unknown type (400)', async () => {
    await api()
      .get('/v1/reports/summary?from=2026-12-10&to=2026-12-01')
      .set(ADMIN)
      .expect(400);
    await api()
      .post('/v1/reports')
      .set(ADMIN)
      .send({ name: 'Malo', type: 'NOPE' })
      .expect(400);
  });
});
