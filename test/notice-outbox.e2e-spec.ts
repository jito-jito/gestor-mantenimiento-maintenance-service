import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { noticeRequests } from '../src/db/schema.js';
import { NoticeOutboxService } from '../src/notices/notice-outbox.service.js';
import { ADMIN, TECH, startTestApp } from './test-app.js';

describe('Notice requests (architecture 6.4)', () => {
  let ctx: Awaited<ReturnType<typeof startTestApp>>;
  let outbox: NoticeOutboxService;
  beforeEach(async () => {
    ctx = await startTestApp();
    outbox = ctx.app.get(NoticeOutboxService);
  });
  afterEach(() => ctx.close());
  const api = () => request(ctx.app.getHttpServer());

  const enqueue = (key?: string) =>
    ctx.db.transaction((tx) =>
      outbox.enqueue(tx, {
        key,
        type: 'maintenance.ticket.assigned',
        referenceType: 'ticket',
        referenceId: '00000000-0000-4000-8000-000000000001',
        recipient: {
          id: '00000000-0000-4000-8000-0000000000aa',
          email: 'luis@planta.cl',
          displayName: 'Luis',
        },
        data: { ticketNumber: 1001 },
      }),
    );
  const row = async (id: string) =>
    (
      await ctx.db
        .select()
        .from(noticeRequests)
        .where(eq(noticeRequests.id, id))
    )[0];
  /** Makes a waiting request due now (instead of waiting minutes in a test). */
  const makeDue = (id: string) =>
    ctx.db
      .update(noticeRequests)
      .set({ nextAttemptAt: sql`now() - interval '1 second'` })
      .where(eq(noticeRequests.id, id));

  it('delivers a pending request and marks it DELIVERED', async () => {
    const id = (await enqueue())!;
    await outbox.dispatch();
    expect(await row(id)).toMatchObject({ status: 'DELIVERED', attempts: 1 });
    expect(ctx.notifications.sent).toHaveLength(1);
    expect(ctx.notifications.sent[0]).toMatchObject({
      request_id: id,
      notification_type: 'maintenance.ticket.assigned',
      recipient_email: 'luis@planta.cl',
    });
  });

  it('keeps it PENDING with backoff while Notification is down, then delivers it', async () => {
    ctx.notifications.down = true;
    const id = (await enqueue())!;
    await outbox.dispatch();
    const waiting = await row(id);
    expect(waiting).toMatchObject({ status: 'PENDING', attempts: 1 });
    expect(waiting.lastError).toContain('connection refused');
    expect(waiting.nextAttemptAt.getTime()).toBeGreaterThan(
      Date.now() + 50_000,
    );

    await outbox.dispatch(); // not due yet: nothing happens
    expect((await row(id)).attempts).toBe(1);

    ctx.notifications.down = false;
    await makeDue(id);
    await outbox.dispatch();
    expect(await row(id)).toMatchObject({ status: 'DELIVERED', attempts: 2 });
  });

  it('ends FAILED after 5 attempts and the admin can resend it', async () => {
    ctx.notifications.down = true;
    const id = (await enqueue())!;
    for (let i = 0; i < 5; i++) {
      await makeDue(id);
      await outbox.dispatch();
    }
    expect(await row(id)).toMatchObject({ status: 'FAILED', attempts: 5 });

    const failed = await api()
      .get('/v1/notice-requests?status=FAILED')
      .set(ADMIN)
      .expect(200);
    expect(failed.body.total).toBe(1);
    await api().post(`/v1/notice-requests/${id}/retry`).set(TECH).expect(403);

    ctx.notifications.down = false;
    await api().post(`/v1/notice-requests/${id}/retry`).set(ADMIN).expect(202);
    await outbox.dispatch();
    expect((await row(id)).status).toBe('DELIVERED');
  });

  it('ignores a second request with the same key (no duplicate notice)', async () => {
    expect(await enqueue('ticket:1:assigned')).toBeTruthy();
    expect(await enqueue('ticket:1:assigned')).toBeNull();
  });
});
