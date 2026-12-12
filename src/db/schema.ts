import {
  boolean,
  integer,
  pgSchema,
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
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});
