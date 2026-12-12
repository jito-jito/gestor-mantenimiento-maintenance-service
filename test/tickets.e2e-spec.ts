import request from 'supertest';
import { ADMIN, AUDITOR, TECH, TECH2, startTestApp } from './test-app.js';

const ASSET = '11111111-1111-4111-8111-111111111111';

describe('Maintenance Service /v1/tickets (RF-02)', () => {
  let ctx: Awaited<ReturnType<typeof startTestApp>>;
  beforeEach(async () => {
    ctx = await startTestApp();
    ctx.assets.add({ id: ASSET, assetCode: 'ACT-0001', name: 'Compresor' });
  });
  afterEach(() => ctx.close());
  const api = () => request(ctx.app.getHttpServer());

  const create = (headers = ADMIN, priority = 'NORMAL') =>
    api()
      .post('/v1/tickets')
      .set(headers)
      .send({
        title: 'Fuga de aceite',
        description: 'Pierde aceite por el sello',
        priority,
        assetId: ASSET,
      });
  const techId = async (h = TECH) =>
    (await api().get('/v1/users/me').set(h)).body.id;

  it('runs the whole lifecycle: open, assign, start, submit, approve', async () => {
    const t = (await create().expect(201)).body;
    expect(t).toMatchObject({
      code: expect.stringMatching(/^INC-\d+$/),
      status: 'OPEN',
      assetCode: 'ACT-0001',
      assetName: 'Compresor',
      reportedByName: 'Ana Admin',
      version: 1,
    });
    const tech = await techId();
    const assigned = await api()
      .post(`/v1/tickets/${t.id}/assign`)
      .set(ADMIN)
      .send({ technicianId: tech, version: 1 })
      .expect(200);
    expect(assigned.body).toMatchObject({
      status: 'ASSIGNED',
      assignedTechnicianName: 'Luis Técnico',
    });

    const started = await api()
      .post(`/v1/tickets/${t.id}/start`)
      .set(TECH)
      .send({ version: 2 })
      .expect(200);
    expect(started.body.startedAt).toBeTruthy();
    await api()
      .post(`/v1/tickets/${t.id}/submit`)
      .set(TECH)
      .send({ version: 3, note: 'Sello cambiado' })
      .expect(200);
    const closed = await api()
      .post(`/v1/tickets/${t.id}/approve`)
      .set(ADMIN)
      .send({ decision: 'APPROVE', version: 4 })
      .expect(200);
    expect(closed.body).toMatchObject({ status: 'CLOSED' });
    expect(closed.body.resolvedAt).toBeTruthy();

    const h = await api()
      .get(`/v1/tickets/${t.id}/history`)
      .set(AUDITOR)
      .expect(200);
    expect(h.body.history.map((e: { action: string }) => e.action)).toEqual([
      'CREATE',
      'ASSIGN',
      'START',
      'SUBMIT',
      'APPROVE',
    ]);
    expect(h.body.approvals).toHaveLength(1);

    // Notices: assignment and closure decision, both to the technician.
    await new Promise((r) => setTimeout(r, 50));
    expect(ctx.notifications.sent.map((n) => n.notification_type)).toEqual([
      'maintenance.ticket.assigned',
      'maintenance.ticket.closure_decided',
    ]);
  });

  it('sends the rejection back to IN_PROGRESS and requires a reason', async () => {
    const t = (await create()).body;
    await api()
      .post(`/v1/tickets/${t.id}/assign`)
      .set(ADMIN)
      .send({ technicianId: await techId(), version: 1 });
    await api()
      .post(`/v1/tickets/${t.id}/start`)
      .set(TECH)
      .send({ version: 2 });
    await api()
      .post(`/v1/tickets/${t.id}/submit`)
      .set(TECH)
      .send({ version: 3 });
    await api()
      .post(`/v1/tickets/${t.id}/approve`)
      .set(ADMIN)
      .send({ decision: 'REJECT', version: 4 })
      .expect(400);
    const back = await api()
      .post(`/v1/tickets/${t.id}/approve`)
      .set(ADMIN)
      .send({
        decision: 'REJECT',
        reason: 'Falta probar la presión',
        version: 4,
      })
      .expect(200);
    expect(back.body.status).toBe('IN_PROGRESS');
  });

  it('CP-07: a technician sees tickets reported by them or assigned to them, not others (404)', async () => {
    const own = (await create(TECH).expect(201)).body;
    const other = (await create(ADMIN)).body;
    const list = await api().get('/v1/tickets').set(TECH).expect(200);
    expect(list.body.items.map((t: { id: string }) => t.id)).toEqual([own.id]);
    await api().get(`/v1/tickets/${own.id}`).set(TECH).expect(200);
    await api().get(`/v1/tickets/${other.id}`).set(TECH).expect(404);
    expect((await api().get('/v1/tickets').set(AUDITOR)).body.total).toBe(2);
  });

  it('only the assigned technician can start it; wrong state is 422; stale version is 409', async () => {
    const t = (await create()).body;
    await api()
      .post(`/v1/tickets/${t.id}/start`)
      .set(TECH)
      .send({ version: 1 })
      .expect(404);
    await api()
      .post(`/v1/tickets/${t.id}/assign`)
      .set(ADMIN)
      .send({ technicianId: await techId(), version: 1 });
    await techId(TECH2);
    await api()
      .post(`/v1/tickets/${t.id}/start`)
      .set(TECH2)
      .send({ version: 2 })
      .expect(404);
    await api()
      .post(`/v1/tickets/${t.id}/submit`)
      .set(TECH)
      .send({ version: 2 })
      .expect(422);
    await api()
      .post(`/v1/tickets/${t.id}/start`)
      .set(TECH)
      .send({ version: 1 })
      .expect(409);
    await api()
      .post(`/v1/tickets/${t.id}/start`)
      .set(TECH)
      .send({ version: 2 })
      .expect(200);
  });

  it('validates the asset through Asset Service: 422 unknown, 503 when it is down', async () => {
    await api()
      .post('/v1/tickets')
      .set(ADMIN)
      .send({
        title: 'Ruido',
        description: 'Ruido extraño',
        priority: 'NORMAL',
        assetId: '22222222-2222-4222-8222-222222222222',
      })
      .expect(422);
    ctx.assets.down = true;
    await create().expect(503);
    expect((await api().get('/v1/tickets').set(ADMIN)).body.total).toBe(0);
  });

  it('notifies every admin of an emergency, and cancels with a reason', async () => {
    await techId(ADMIN);
    const t = (await create(TECH, 'EMERGENCY').expect(201)).body;
    await new Promise((r) => setTimeout(r, 50));
    expect(ctx.notifications.sent).toHaveLength(1);
    expect(ctx.notifications.sent[0]).toMatchObject({
      notification_type: 'maintenance.ticket.created_urgent',
      recipient_email: 'ana@planta.cl',
    });

    await api()
      .delete(`/v1/tickets/${t.id}`)
      .set(TECH)
      .send({ reason: 'Duplicado' })
      .expect(403);
    await api()
      .delete(`/v1/tickets/${t.id}`)
      .set(ADMIN)
      .send({ reason: 'Duplicado de INC' })
      .expect(204);
    const cancelled = await api()
      .get(`/v1/tickets/${t.id}`)
      .set(ADMIN)
      .expect(200);
    expect(cancelled.body).toMatchObject({
      status: 'CANCELLED',
      cancellationReason: 'Duplicado de INC',
    });
    await api()
      .delete(`/v1/tickets/${t.id}`)
      .set(ADMIN)
      .send({ reason: 'Otra vez' })
      .expect(422);
  });

  it('keeps the assignment when Notification is down; the notice waits as PENDING', async () => {
    ctx.notifications.down = true;
    const t = (await create()).body;
    await api()
      .post(`/v1/tickets/${t.id}/assign`)
      .set(ADMIN)
      .send({ technicianId: await techId(), version: 1 })
      .expect(200);
    await new Promise((r) => setTimeout(r, 50));
    const pending = await api()
      .get('/v1/notice-requests?status=PENDING')
      .set(ADMIN)
      .expect(200);
    expect(pending.body.total).toBe(1);
    expect(pending.body.items[0].referenceId).toBe(t.id);
  });

  it('does not assign to someone who is not an active technician (422)', async () => {
    const t = (await create()).body;
    const auditor = (await api().get('/v1/users/me').set(AUDITOR)).body.id;
    await api()
      .post(`/v1/tickets/${t.id}/assign`)
      .set(ADMIN)
      .send({ technicianId: auditor, version: 1 })
      .expect(422);
  });
});
