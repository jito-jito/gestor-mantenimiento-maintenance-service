import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

/** Maintenance Service owns the `maintenance` schema. No other service reads these tables directly. */
export const maintenanceSchema = pgSchema('maintenance');

export const userRole = maintenanceSchema.enum('user_role', [
  'ADMIN',
  'TECHNICIAN',
  'AUDITOR',
]);

/**
 * RF-06 users, linked to Entra ID by entra_oid. First table of the schema; tickets, work logs,
 * preventive plans and reports follow the ERD (docs/ERD_Mantenimiento_Industria.png).
 */
export const users = maintenanceSchema.table('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  entraOid: varchar('entra_oid', { length: 64 }).unique(),
  email: varchar('email', { length: 254 }).notNull().unique(),
  displayName: varchar('display_name', { length: 120 }).notNull(),
  role: userRole('role').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  deactivationReason: text('deactivation_reason'),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const historyOperation = maintenanceSchema.enum('history_operation', [
  'CREATE',
  'UPDATE',
  'DEACTIVATE',
]);

/** Append-only history of users (RF-06), written in the same transaction as the change. */
export const userHistory = maintenanceSchema.table(
  'user_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    operation: historyOperation('operation').notNull(),
    changeData: jsonb('change_data').notNull(),
    actorId: varchar('actor_id', { length: 100 }).notNull(),
    requestId: varchar('request_id', { length: 100 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (table) => [
    index('user_history_user_idx').on(table.userId, table.occurredAt),
  ],
);

export const noticeStatus = maintenanceSchema.enum('notice_request_status', [
  'PENDING',
  'DELIVERED',
  'FAILED',
]);

/**
 * Notice requests waiting to reach Notification Service (architecture 6.4). Written in the
 * same transaction as the change that causes them, then sent by REST; failures are retried
 * with backoff (1, 2, 4, 8, 16 min) and end FAILED after 5 attempts.
 * request_key is the idempotency key: Notification never creates two notices for one key.
 */
export const noticeRequests = maintenanceSchema.table(
  'notification_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestKey: varchar('request_key', { length: 150 }).notNull().unique(),
    notificationType: varchar('notification_type', { length: 80 }).notNull(),
    referenceType: varchar('reference_type', { length: 40 }).notNull(),
    referenceId: uuid('reference_id').notNull(),
    recipientUserId: uuid('recipient_user_id').notNull(),
    payload: jsonb('payload').notNull(),
    status: noticeStatus('status').notNull().default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  },
  (table) => [
    index('notification_requests_due_idx').on(
      table.status,
      table.nextAttemptAt,
    ),
    index('notification_requests_reference_idx').on(
      table.referenceType,
      table.referenceId,
    ),
  ],
);

export type NoticeRequestRow = typeof noticeRequests.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type Role = (typeof userRole.enumValues)[number];
