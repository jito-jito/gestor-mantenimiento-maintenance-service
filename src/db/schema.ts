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

export type UserRow = typeof users.$inferSelect;
export type Role = (typeof userRole.enumValues)[number];
