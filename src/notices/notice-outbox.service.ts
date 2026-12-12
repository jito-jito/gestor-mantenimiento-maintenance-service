import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { and, count, desc, eq, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { Page } from '../common/db-helpers.js';
import { ProblemException } from '../common/problem.js';
import { DATABASE, type Database } from '../db/database.module.js';
import {
  noticeRequests,
  type NoticeRequestRow,
  type UserRow,
} from '../db/schema.js';
import {
  NOTIFICATION_CLIENT,
  type NoticePayload,
  type NotificationClient,
} from '../integration/notification-client.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export type NoticeType =
  | 'maintenance.ticket.created_urgent'
  | 'maintenance.ticket.assigned'
  | 'maintenance.ticket.closure_decided'
  | 'maintenance.preventive.due_soon'
  | 'maintenance.preventive.overdue';

/** Minutes to wait after attempt 1, 2, 3, 4; the 5th failure leaves the request FAILED. */
const BACKOFF_MINUTES = [1, 2, 4, 8, 16];
export const MAX_ATTEMPTS = 5;
/** A request being sent is hidden from other workers for this long (lease). */
const LEASE_MINUTES = 5;

/**
 * Notice requests (architecture 6.4): stored with the change, sent after the commit, retried
 * by an in-process loop every 60 s. No broker and no separate job; communication stays REST.
 */
@Injectable()
export class NoticeOutboxService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(NoticeOutboxService.name);
  private timer?: NodeJS.Timeout;
  private readonly hooks: Array<() => Promise<void>> = [];

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(NOTIFICATION_CLIENT) private readonly client: NotificationClient,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NOTICE_LOOP === 'false') return;
    this.timer = setInterval(() => void this.tick(), 60_000);
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  /** Extra work for the same loop (the preventive due-date check registers here). */
  onTick(hook: () => Promise<void>): void {
    this.hooks.push(hook);
  }

  async tick(): Promise<void> {
    for (const hook of this.hooks) {
      await hook().catch((e) =>
        this.logger.error(`Loop hook failed: ${String(e)}`),
      );
    }
    await this.dispatch().catch((e) =>
      this.logger.error(`Dispatch failed: ${String(e)}`),
    );
  }

  /**
   * Stores a notice request inside the caller's transaction. `key` makes it idempotent: a
   * second request with the same key is ignored (returns null).
   */
  async enqueue(
    tx: Tx,
    notice: {
      key?: string;
      type: NoticeType;
      referenceType: 'ticket' | 'preventive_execution';
      referenceId: string;
      assetId?: string;
      recipient: Pick<UserRow, 'id' | 'email' | 'displayName'>;
      data: Record<string, unknown>;
    },
  ): Promise<string | null> {
    const id = randomUUID();
    const payload: NoticePayload = {
      request_id: id,
      notification_type: notice.type,
      occurred_at: new Date().toISOString(),
      reference_type: notice.referenceType,
      reference_id: notice.referenceId,
      asset_id: notice.assetId,
      recipient_user_id: notice.recipient.id,
      recipient_email: notice.recipient.email,
      recipient_name: notice.recipient.displayName,
      data: notice.data,
    };
    const [row] = await tx
      .insert(noticeRequests)
      .values({
        id,
        requestKey: notice.key ?? id,
        notificationType: notice.type,
        referenceType: notice.referenceType,
        referenceId: notice.referenceId,
        recipientUserId: notice.recipient.id,
        payload,
      })
      .onConflictDoNothing()
      .returning({ id: noticeRequests.id });
    return row?.id ?? null;
  }

  /** Sends right after the commit without making the caller wait (failures stay PENDING). */
  dispatchSoon(ids: Array<string | null>): void {
    const pending = ids.filter((id): id is string => !!id);
    if (pending.length) void this.dispatch(pending).catch(() => undefined);
  }

  /**
   * Claims due PENDING requests (FOR UPDATE SKIP LOCKED, so two replicas never take the same
   * row), sends each one and records the result.
   */
  async dispatch(onlyIds?: string[]): Promise<void> {
    const claimed = await this.db.transaction(async (tx) => {
      const filters: SQL[] = [
        eq(noticeRequests.status, 'PENDING'),
        lte(noticeRequests.nextAttemptAt, new Date()),
      ];
      if (onlyIds?.length) filters.push(inArray(noticeRequests.id, onlyIds));
      const due = await tx
        .select()
        .from(noticeRequests)
        .where(and(...filters))
        .orderBy(noticeRequests.nextAttemptAt)
        .limit(20)
        .for('update', { skipLocked: true });
      if (due.length) {
        await tx
          .update(noticeRequests)
          .set({
            nextAttemptAt: sql`now() + make_interval(mins => ${LEASE_MINUTES})`,
          })
          .where(
            inArray(
              noticeRequests.id,
              due.map((d) => d.id),
            ),
          );
      }
      return due;
    });
    for (const request of claimed) {
      await this.sendOne(request);
    }
  }

  private async sendOne(request: NoticeRequestRow): Promise<void> {
    const attempts = request.attempts + 1;
    try {
      const result = await this.client.send(request.payload as NoticePayload);
      if (result === 'delivered') {
        await this.db
          .update(noticeRequests)
          .set({
            status: 'DELIVERED',
            attempts,
            deliveredAt: new Date(),
            lastError: null,
          })
          .where(eq(noticeRequests.id, request.id));
      } else {
        await this.db
          .update(noticeRequests)
          .set({
            status: 'FAILED',
            attempts,
            lastError: 'Notification rechazó la solicitud (4xx)',
          })
          .where(eq(noticeRequests.id, request.id));
        this.logger.error(
          `Notice ${request.id} rejected by Notification Service`,
        );
      }
    } catch (error) {
      const failed = attempts >= MAX_ATTEMPTS;
      const wait =
        BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)];
      await this.db
        .update(noticeRequests)
        .set({
          status: failed ? 'FAILED' : 'PENDING',
          attempts,
          lastError: String(error).slice(0, 500),
          nextAttemptAt: sql`now() + make_interval(mins => ${wait})`,
        })
        .where(eq(noticeRequests.id, request.id));
      if (failed) {
        // Alert: visible in the logs and in Avisos for a manual resend.
        this.logger.error(
          `ALERT notice ${request.id} (${request.notificationType}) FAILED after ${attempts} attempts: ${String(error)}`,
        );
      }
    }
  }

  async list(query: {
    status?: NoticeRequestRow['status'];
    referenceId?: string;
    limit: number;
    offset: number;
  }): Promise<Page<NoticeRequestRow>> {
    const filters: SQL[] = [];
    if (query.status) filters.push(eq(noticeRequests.status, query.status));
    if (query.referenceId)
      filters.push(eq(noticeRequests.referenceId, query.referenceId));
    const where = filters.length ? and(...filters) : undefined;
    const [items, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(noticeRequests)
        .where(where)
        .orderBy(desc(noticeRequests.createdAt))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(noticeRequests).where(where),
    ]);
    return { items, total, limit: query.limit, offset: query.offset };
  }

  /** Manual resend of FAILED requests: back to PENDING with a fresh set of attempts. */
  async retry(where: { id?: string; referenceId?: string }): Promise<number> {
    const filters: SQL[] = [eq(noticeRequests.status, 'FAILED')];
    if (where.id) filters.push(eq(noticeRequests.id, where.id));
    if (where.referenceId)
      filters.push(eq(noticeRequests.referenceId, where.referenceId));
    const rows = await this.db
      .update(noticeRequests)
      .set({ status: 'PENDING', attempts: 0, nextAttemptAt: new Date() })
      .where(and(...filters))
      .returning({ id: noticeRequests.id });
    if (where.id && !rows.length) {
      throw new ProblemException(
        404,
        'No hay una solicitud fallida con ese id',
      );
    }
    this.dispatchSoon(rows.map((r) => r.id));
    return rows.length;
  }
}
