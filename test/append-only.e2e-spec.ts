import { sql } from 'drizzle-orm';
import request from 'supertest';
import { ADMIN, TECH, startTestApp } from './test-app.js';

/** H06: the database itself rejects changes to the history tables. */
describe('Maintenance Service append-only history', () => {
  let ctx: Awaited<ReturnType<typeof startTestApp>>;
  beforeEach(async () => (ctx = await startTestApp()));
  afterEach(() => ctx.close());

  it('rejects UPDATE, DELETE and TRUNCATE on every history table', async () => {
    // One real history row, written by the normal flow.
    const tech = (
      await request(ctx.app.getHttpServer()).get('/v1/users/me').set(TECH)
    ).body;
    await request(ctx.app.getHttpServer())
      .put(`/v1/users/${tech.id}`)
      .set(ADMIN)
      .send({ displayName: 'Luis', role: 'TECHNICIAN', version: 1 })
      .expect(200);
    for (const table of [
      'user_history',
      'ticket_history',
      'ticket_approvals',
      'preventive_history',
      'work_log_revisions',
    ]) {
      for (const statement of [
        `UPDATE maintenance.${table} SET id = id`,
        `DELETE FROM maintenance.${table}`,
        `TRUNCATE maintenance.${table}`,
      ]) {
        // Drizzle wraps the database error: its message is in `cause`.
        const error = await ctx.db.execute(sql.raw(statement)).then(
          () => 'no error',
          (e: Error & { cause?: Error }) => e.cause?.message ?? e.message,
        );
        expect(error, statement).toMatch(/solo inserción/);
      }
    }
    const rows = await ctx.db.execute(
      sql`SELECT count(*)::int AS n FROM maintenance.user_history`,
    );
    expect(
      (rows as unknown as { rows: { n: number }[] }).rows[0].n,
    ).toBeGreaterThan(0);
  });
});
