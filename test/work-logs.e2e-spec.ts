import request from 'supertest';
import { addDays, todayInChile } from '../src/common/dates.js';
import { ADMIN, AUDITOR, TECH, TECH2, startTestApp } from './test-app.js';

const ASSET = '11111111-1111-4111-8111-111111111111';

describe('Maintenance Service /v1/work-logs (RF-03)', () => {
  let ctx: Awaited<ReturnType<typeof startTestApp>>;
  let ticket: { id: string };
  beforeEach(async () => {
    ctx = await startTestApp();
    ctx.assets.add({ id: ASSET });
    const tech = (await api().get('/v1/users/me').set(TECH)).body.id;
    await api().get('/v1/users/me').set(TECH2);
    ticket = (
      await api().post('/v1/tickets').set(ADMIN).send({
        title: 'Vibración',
        description: 'Vibra al partir',
        priority: 'NORMAL',
        assetId: ASSET,
      })
    ).body;
    await api()
      .post(`/v1/tickets/${ticket.id}/assign`)
      .set(ADMIN)
      .send({ technicianId: tech, version: 1 });
  });
  afterEach(() => ctx.close());
  const api = () => request(ctx.app.getHttpServer());
  const logOnTicket = (headers = TECH) =>
    api().post('/v1/work-logs').set(headers).send({
      ticketId: ticket.id,
      description: 'Revisé los pernos de anclaje',
      minutesSpent: 30,
    });

  it('lets the assigned technician log work on the ticket; the asset comes from the ticket', async () => {
    const log = (await logOnTicket().expect(201)).body;
    expect(log).toMatchObject({
      ticketId: ticket.id,
      assetId: ASSET,
      authorName: 'Luis Técnico',
      version: 1,
    });
    const list = await api()
      .get(`/v1/work-logs?ticketId=${ticket.id}`)
      .set(AUDITOR)
      .expect(200);
    expect(list.body.total).toBe(1);
  });

  it('keeps every edit and the deactivation as revisions', async () => {
    const log = (await logOnTicket()).body;
    await api()
      .put(`/v1/work-logs/${log.id}`)
      .set(TECH)
      .send({
        description: 'Revisé y apreté los pernos',
        minutesSpent: 45,
        version: 1,
      })
      .expect(200);
    await api()
      .put(`/v1/work-logs/${log.id}`)
      .set(TECH)
      .send({ description: 'Otra', version: 1 })
      .expect(409);
    await api()
      .delete(`/v1/work-logs/${log.id}`)
      .set(TECH)
      .send({ reason: 'Registro duplicado' })
      .expect(204);
    const revs = await api()
      .get(`/v1/work-logs/${log.id}/revisions`)
      .set(ADMIN)
      .expect(200);
    expect(
      revs.body.map((r: { revision: number; operation: string }) => [
        r.revision,
        r.operation,
      ]),
    ).toEqual([
      [1, 'CREATE'],
      [2, 'UPDATE'],
      [3, 'DEACTIVATE'],
    ]);
    expect(revs.body[0].description).toBe('Revisé los pernos de anclaje');
    expect((await api().get('/v1/work-logs').set(ADMIN)).body.total).toBe(0);
  });

  it('does not let a technician log on a ticket that is not theirs, nor edit others’ logs', async () => {
    await logOnTicket(TECH2).expect(403);
    const log = (await logOnTicket()).body;
    await api()
      .put(`/v1/work-logs/${log.id}`)
      .set(TECH2)
      .send({ description: 'Hackeo', version: 1 })
      .expect(403);
    await api()
      .post('/v1/work-logs')
      .set(TECH)
      .send({ assetId: ASSET, description: 'Sin incidencia' })
      .expect(403);
    await api()
      .post('/v1/work-logs')
      .set(AUDITOR)
      .send({ assetId: ASSET, description: 'X' })
      .expect(403);
  });

  it('DEF-02: closes the technician log once the incident is sent for approval', async () => {
    const log = (await logOnTicket().expect(201)).body;
    await api()
      .post(`/v1/tickets/${ticket.id}/start`)
      .set(TECH)
      .send({ version: 2 })
      .expect(200);
    await api()
      .post(`/v1/tickets/${ticket.id}/submit`)
      .set(TECH)
      .send({ version: 3 })
      .expect(200);
    const late = await logOnTicket().expect(422);
    expect(late.body.title).toContain('asignada o en curso');
    await api()
      .put(`/v1/work-logs/${log.id}`)
      .set(TECH)
      .send({ description: 'Cambio tardío', version: 1 })
      .expect(422);
    await logOnTicket(ADMIN).expect(201);
  });

  it('requires a link and validates the asset for admin logs', async () => {
    await api()
      .post('/v1/work-logs')
      .set(ADMIN)
      .send({ description: 'Sin vínculo' })
      .expect(400);
    await api()
      .post('/v1/work-logs')
      .set(ADMIN)
      .send({ assetId: ASSET, description: 'Inspección general' })
      .expect(201);
    await api()
      .post('/v1/work-logs')
      .set(ADMIN)
      .send({
        assetId: '22222222-2222-4222-8222-222222222222',
        description: 'Inspección',
      })
      .expect(422);
  });

  it('links a log to a preventive execution assigned to the technician', async () => {
    const tech = (await api().get('/v1/users/me').set(TECH)).body.id;
    const today = todayInChile();
    await api().post('/v1/preventive-plans').set(ADMIN).send({
      name: 'Lubricación',
      assetId: ASSET,
      frequencyDays: 7,
      startDate: today,
      assignedTechnicianId: tech,
    });
    const [execution] = (
      await api()
        .get(`/v1/preventive-executions?from=${today}&to=${addDays(today, 1)}`)
        .set(TECH)
    ).body;
    const log = await api()
      .post('/v1/work-logs')
      .set(TECH)
      .send({
        executionId: execution.id,
        description: 'Lubricados los rodamientos',
      })
      .expect(201);
    expect(log.body).toMatchObject({
      executionId: execution.id,
      assetId: ASSET,
    });
    await api()
      .post('/v1/work-logs')
      .set(TECH2)
      .send({ executionId: execution.id, description: 'No es mía' })
      .expect(403);
  });

  it('H05: rejects a log whose references point to different equipment', async () => {
    const OTHER = '33333333-3333-4333-8333-333333333333';
    ctx.assets.add({ id: OTHER });
    // An asset that is not the ticket's.
    const mixed = await api()
      .post('/v1/work-logs')
      .set(TECH)
      .send({ ticketId: ticket.id, assetId: OTHER, description: 'Otro equipo' })
      .expect(422);
    expect(mixed.body.title).toBe('La bitácora mezcla equipos distintos');
    // The ticket's own asset sent explicitly is fine.
    await api()
      .post('/v1/work-logs')
      .set(TECH)
      .send({
        ticketId: ticket.id,
        assetId: ASSET,
        description: 'Mismo equipo',
      })
      .expect(201);
    // A ticket and an execution of different assets.
    const tech = (await api().get('/v1/users/me').set(TECH)).body.id;
    const today = todayInChile();
    await api().post('/v1/preventive-plans').set(ADMIN).send({
      name: 'Lubricación',
      assetId: OTHER,
      frequencyDays: 7,
      startDate: today,
      assignedTechnicianId: tech,
    });
    const [execution] = (
      await api()
        .get(`/v1/preventive-executions?from=${today}&to=${addDays(today, 1)}`)
        .set(TECH)
    ).body;
    await api()
      .post('/v1/work-logs')
      .set(TECH)
      .send({
        ticketId: ticket.id,
        executionId: execution.id,
        description: 'Dos equipos',
      })
      .expect(422);
    const logs = await api()
      .get(`/v1/work-logs?assetId=${OTHER}`)
      .set(ADMIN)
      .expect(200);
    expect(logs.body.total).toBe(0);
  });
});
