import { eq } from 'drizzle-orm';
import request from 'supertest';
import { addDays, todayInChile } from '../src/common/dates.js';
import { preventiveExecutions } from '../src/db/schema.js';
import { PreventiveService } from '../src/preventive/preventive.service.js';
import { ADMIN, AUDITOR, TECH, TECH2, startTestApp } from './test-app.js';

const ASSET = '11111111-1111-4111-8111-111111111111';

describe('Maintenance Service preventive plans and executions (RF-07)', () => {
  let ctx: Awaited<ReturnType<typeof startTestApp>>;
  const today = todayInChile();
  beforeEach(async () => {
    ctx = await startTestApp();
    ctx.assets.add({ id: ASSET, assetCode: 'ACT-0001', name: 'Compresor' });
  });
  afterEach(() => ctx.close());
  const api = () => request(ctx.app.getHttpServer());
  const techId = async (h = TECH) =>
    (await api().get('/v1/users/me').set(h)).body.id;
  const newPlan = async (startDate = today, frequencyDays = 7) => {
    const assignedTechnicianId = await techId();
    const res = await api()
      .post('/v1/preventive-plans')
      .set(ADMIN)
      .send({
        name: 'Cambio de filtro',
        assetId: ASSET,
        frequencyDays,
        startDate,
        assignedTechnicianId,
      })
      .expect(201);
    return res.body;
  };

  it('creates the executions of the next 90 days when the plan is saved', async () => {
    const plan = await newPlan();
    expect(plan).toMatchObject({
      assetCode: 'ACT-0001',
      frequencyDays: 7,
      version: 1,
    });
    const cal = await api()
      .get(`/v1/preventive-executions?from=${today}&to=${addDays(today, 27)}`)
      .set(ADMIN)
      .expect(200);
    expect(
      cal.body.map((e: { scheduledFor: string }) => e.scheduledFor),
    ).toEqual([
      today,
      addDays(today, 7),
      addDays(today, 14),
      addDays(today, 21),
    ]);
    expect(cal.body[0]).toMatchObject({
      status: 'PLANNED',
      planName: 'Cambio de filtro',
      technicianName: 'Luis Técnico',
    });
  });

  it('extends the calendar when queried further ahead (no scheduled job)', async () => {
    await newPlan(today, 30);
    const far = await api()
      .get(
        `/v1/preventive-executions?from=${addDays(today, 150)}&to=${addDays(today, 200)}`,
      )
      .set(ADMIN)
      .expect(200);
    expect(far.body.length).toBeGreaterThan(0);
  });

  it('computes OVERDUE on read and lets the technician run the execution', async () => {
    const plan = await newPlan(addDays(today, -3), 30);
    const [first] = await ctx.db
      .select()
      .from(preventiveExecutions)
      .where(eq(preventiveExecutions.planId, plan.id));
    const overdue = await api()
      .get(
        `/v1/preventive-executions?from=${addDays(today, -10)}&to=${today}&status=OVERDUE`,
      )
      .set(TECH)
      .expect(200);
    expect(overdue.body).toHaveLength(1);
    expect(overdue.body[0].status).toBe('OVERDUE');

    await api()
      .put(`/v1/preventive-executions/${first.id}`)
      .set(TECH)
      .send({ status: 'IN_PROGRESS', version: 1 })
      .expect(200);
    const done = await api()
      .put(`/v1/preventive-executions/${first.id}`)
      .set(TECH)
      .send({ status: 'DONE', notes: 'Filtro cambiado', version: 2 })
      .expect(200);
    expect(done.body).toMatchObject({
      status: 'DONE',
      notes: 'Filtro cambiado',
    });
    expect(done.body.completedAt).toBeTruthy();
    await api()
      .put(`/v1/preventive-executions/${first.id}`)
      .set(TECH)
      .send({ status: 'IN_PROGRESS', version: 3 })
      .expect(422);
  });

  it('hides other technicians’ executions and only lets ADMIN manage plans', async () => {
    await newPlan();
    await techId(TECH2);
    expect(
      (await api().get('/v1/preventive-executions').set(TECH2).expect(200))
        .body,
    ).toHaveLength(0);
    expect(
      (await api().get('/v1/preventive-executions').set(AUDITOR).expect(200))
        .body.length,
    ).toBeGreaterThan(0);
    await api()
      .post('/v1/preventive-plans')
      .set(TECH)
      .send({
        name: 'X',
        assetId: ASSET,
        frequencyDays: 7,
        startDate: today,
        assignedTechnicianId: await techId(),
      })
      .expect(403);
  });

  it('reschedules the future when the frequency changes and cancels it when the plan is deactivated', async () => {
    const plan = await newPlan(today, 7);
    await api()
      .put(`/v1/preventive-plans/${plan.id}`)
      .set(ADMIN)
      .send({
        name: plan.name,
        frequencyDays: 14,
        startDate: today,
        assignedTechnicianId: plan.assignedTechnicianId,
        version: 1,
      })
      .expect(200);
    const cal = await api()
      .get(
        `/v1/preventive-executions?from=${today}&to=${addDays(today, 28)}&status=PLANNED`,
      )
      .set(ADMIN);
    expect(
      cal.body.map((e: { scheduledFor: string }) => e.scheduledFor),
    ).toEqual([today, addDays(today, 14), addDays(today, 28)]);
    await api()
      .delete(`/v1/preventive-plans/${plan.id}`)
      .set(ADMIN)
      .send({ reason: 'Equipo retirado' })
      .expect(204);
    const after = await api()
      .get(
        `/v1/preventive-executions?from=${today}&to=${addDays(today, 28)}&status=PLANNED`,
      )
      .set(ADMIN);
    expect(after.body).toHaveLength(0);
  });

  it('requests due-soon and overdue notices once per execution', async () => {
    await newPlan(addDays(today, -2), 3); // executions at -2 (overdue) and +1 (tomorrow)
    const service = ctx.app.get(PreventiveService);
    expect(await service.requestDueNotices()).toBe(2);
    expect(await service.requestDueNotices()).toBe(0);
    await new Promise((r) => setTimeout(r, 50));
    expect(
      ctx.notifications.sent.map((n) => n.notification_type).sort(),
    ).toEqual([
      'maintenance.preventive.due_soon',
      'maintenance.preventive.overdue',
    ]);
  });
});
