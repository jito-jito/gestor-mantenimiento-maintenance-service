import request from 'supertest';
import { ADMIN, AUDITOR, TECH, startTestApp } from './test-app.js';

describe('Maintenance Service /v1/audit/tickets', () => {
  let ctx: Awaited<ReturnType<typeof startTestApp>>;
  beforeEach(async () => (ctx = await startTestApp()));
  afterEach(() => ctx.close());
  const api = () => request(ctx.app.getHttpServer());

  it('lists ticket and user changes newest first, for ADMIN and AUDITOR only', async () => {
    ctx.assets.add({ id: '11111111-1111-4111-8111-111111111111' });
    await api().get('/v1/users/me').set(ADMIN);
    const t = (
      await api()
        .post('/v1/tickets')
        .set(ADMIN)
        .send({
          title: 'Ruido',
          description: 'Ruido raro',
          priority: 'NORMAL',
          assetId: '11111111-1111-4111-8111-111111111111',
        })
    ).body;
    const all = await api().get('/v1/audit/tickets').set(AUDITOR).expect(200);
    expect(all.body.items[0]).toMatchObject({
      entity: 'TICKET',
      entityId: t.id,
      action: 'CREATE →OPEN',
    });
    expect(all.body.items.map((i: { entity: string }) => i.entity)).toContain(
      'USER',
    );
    const onlyTickets = await api()
      .get(`/v1/audit/tickets?entity=TICKET&entityId=${t.id}`)
      .set(ADMIN)
      .expect(200);
    expect(onlyTickets.body.total).toBe(1);
    await api().get('/v1/audit/tickets').set(TECH).expect(403);
  });
});
