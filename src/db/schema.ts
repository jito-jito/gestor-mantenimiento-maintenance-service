import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  serial,
  unique,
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

export const ticketPriority = maintenanceSchema.enum('ticket_priority', [
  'NORMAL',
  'URGENT',
  'EMERGENCY',
]);

export const ticketStatus = maintenanceSchema.enum('ticket_status', [
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'PENDING_APPROVAL',
  'CLOSED',
  'CANCELLED',
]);

/**
 * RF-02: incidents (tickets). asset_code and asset_name are copied when the ticket is created,
 * so RF-04 reports do not call Asset Service. started_at = first move to IN_PROGRESS,
 * resolved_at = approved closure (architecture 5.2).
 */
export const tickets = maintenanceSchema.table(
  'tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    number: serial('number').notNull().unique(),
    title: varchar('title', { length: 150 }).notNull(),
    description: text('description').notNull(),
    priority: ticketPriority('priority').notNull(),
    status: ticketStatus('status').notNull().default('OPEN'),
    assetId: uuid('asset_id').notNull(),
    assetCode: varchar('asset_code', { length: 30 }).notNull(),
    assetName: varchar('asset_name', { length: 120 }).notNull(),
    reportedById: uuid('reported_by_id')
      .notNull()
      .references(() => users.id),
    assignedTechnicianId: uuid('assigned_technician_id').references(
      () => users.id,
    ),
    startedAt: timestamp('started_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    cancellationReason: text('cancellation_reason'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('tickets_technician_status_idx').on(
      table.assignedTechnicianId,
      table.status,
    ),
    index('tickets_asset_created_idx').on(table.assetId, table.createdAt),
    // Optimization (S8): RF-04 reports filter by creation date.
    index('tickets_created_idx').on(table.createdAt),
    // Optimization (S8): the incident list is ordered by priority rank, then newest first.
    // Same expression as TicketsService.list, so the first page is read from the index.
    index('tickets_priority_rank_created_idx').on(
      sql`(CASE ${table.priority} WHEN 'EMERGENCY' THEN 0 WHEN 'URGENT' THEN 1 ELSE 2 END)`,
      table.createdAt.desc().nullsFirst(),
    ),
  ],
);

export const approvalDecision = maintenanceSchema.enum('approval_decision', [
  'APPROVED',
  'REJECTED',
]);

/** Closure decisions of the admin (approve or reject), with the reason. */
export const ticketApprovals = maintenanceSchema.table('ticket_approvals', {
  id: uuid('id').primaryKey().defaultRandom(),
  ticketId: uuid('ticket_id')
    .notNull()
    .references(() => tickets.id),
  decision: approvalDecision('decision').notNull(),
  reason: text('reason'),
  decidedById: uuid('decided_by_id')
    .notNull()
    .references(() => users.id),
  decidedAt: timestamp('decided_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** Append-only history of every ticket change and transition. */
export const ticketHistory = maintenanceSchema.table(
  'ticket_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => tickets.id),
    action: varchar('action', { length: 40 }).notNull(),
    fromStatus: ticketStatus('from_status'),
    toStatus: ticketStatus('to_status'),
    changeData: jsonb('change_data').notNull(),
    actorId: varchar('actor_id', { length: 100 }).notNull(),
    requestId: varchar('request_id', { length: 100 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (table) => [
    index('ticket_history_ticket_idx').on(table.ticketId, table.occurredAt),
  ],
);

export type TicketRow = typeof tickets.$inferSelect;
export type TicketStatus = (typeof ticketStatus.enumValues)[number];
export type TicketPriority = (typeof ticketPriority.enumValues)[number];

/**
 * RF-07: preventive maintenance plans. Executions are created when the plan is saved (and
 * extended when the calendar is queried); there is no scheduled job (architecture v2.5).
 */
export const preventivePlans = maintenanceSchema.table('preventive_plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 150 }).notNull(),
  description: text('description'),
  assetId: uuid('asset_id').notNull(),
  assetCode: varchar('asset_code', { length: 30 }).notNull(),
  assetName: varchar('asset_name', { length: 120 }).notNull(),
  frequencyDays: integer('frequency_days').notNull(),
  startDate: date('start_date', { mode: 'string' }).notNull(),
  assignedTechnicianId: uuid('assigned_technician_id')
    .notNull()
    .references(() => users.id),
  isActive: boolean('is_active').notNull().default(true),
  cancellationReason: text('cancellation_reason'),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** OVERDUE is not stored: it is computed when queried (PLANNED or IN_PROGRESS past its date). */
export const executionStatus = maintenanceSchema.enum('execution_status', [
  'PLANNED',
  'IN_PROGRESS',
  'DONE',
  'CANCELLED',
]);

export const preventiveExecutions = maintenanceSchema.table(
  'preventive_executions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    planId: uuid('plan_id')
      .notNull()
      .references(() => preventivePlans.id),
    scheduledFor: date('scheduled_for', { mode: 'string' }).notNull(),
    status: executionStatus('status').notNull().default('PLANNED'),
    technicianId: uuid('technician_id')
      .notNull()
      .references(() => users.id),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    notes: text('notes'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('preventive_executions_plan_date_uq').on(
      table.planId,
      table.scheduledFor,
    ),
    index('preventive_executions_date_idx').on(
      table.scheduledFor,
      table.status,
    ),
  ],
);

/** Append-only history of plans and executions. */
export const preventiveHistory = maintenanceSchema.table(
  'preventive_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    planId: uuid('plan_id')
      .notNull()
      .references(() => preventivePlans.id),
    executionId: uuid('execution_id').references(() => preventiveExecutions.id),
    action: varchar('action', { length: 40 }).notNull(),
    changeData: jsonb('change_data').notNull(),
    actorId: varchar('actor_id', { length: 100 }).notNull(),
    requestId: varchar('request_id', { length: 100 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (table) => [
    index('preventive_history_plan_idx').on(table.planId, table.occurredAt),
  ],
);

export type PlanRow = typeof preventivePlans.$inferSelect;
export type ExecutionRow = typeof preventiveExecutions.$inferSelect;

/**
 * RF-03: work logs, linked to at least one of: asset, ticket, preventive execution.
 * Editing or deactivating one keeps every previous text in work_log_revisions.
 */
export const workLogs = maintenanceSchema.table(
  'work_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assetId: uuid('asset_id'),
    ticketId: uuid('ticket_id').references(() => tickets.id),
    executionId: uuid('execution_id').references(() => preventiveExecutions.id),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id),
    description: text('description').notNull(),
    minutesSpent: integer('minutes_spent'),
    isActive: boolean('is_active').notNull().default(true),
    deactivationReason: text('deactivation_reason'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'work_logs_has_link',
      sql`${table.assetId} IS NOT NULL OR ${table.ticketId} IS NOT NULL OR ${table.executionId} IS NOT NULL`,
    ),
    index('work_logs_asset_idx').on(table.assetId),
    index('work_logs_ticket_idx').on(table.ticketId),
    index('work_logs_execution_idx').on(table.executionId),
  ],
);

export const workLogRevisions = maintenanceSchema.table(
  'work_log_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workLogId: uuid('work_log_id')
      .notNull()
      .references(() => workLogs.id),
    revision: integer('revision').notNull(),
    operation: historyOperation('operation').notNull(),
    description: text('description').notNull(),
    minutesSpent: integer('minutes_spent'),
    changeData: jsonb('change_data').notNull(),
    actorId: varchar('actor_id', { length: 100 }).notNull(),
    requestId: varchar('request_id', { length: 100 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (table) => [
    index('work_log_revisions_log_idx').on(table.workLogId, table.revision),
  ],
);

export type WorkLogRow = typeof workLogs.$inferSelect;

export const reportType = maintenanceSchema.enum('report_type', [
  'FAILURES_BY_ASSET',
  'AVG_RESPONSE_TIME',
  'AVG_REPAIR_TIME',
  'TICKETS_BY_STATUS',
  'PREVENTIVE_COMPLIANCE',
]);

/**
 * RF-04: saved report definitions. Results are computed on request with read-only queries
 * over tickets and executions (no Asset Service calls: tickets keep asset code and name).
 */
export const reportDefinitions = maintenanceSchema.table('report_definitions', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 150 }).notNull(),
  type: reportType('type').notNull(),
  params: jsonb('params').notNull(),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id),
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

export type ReportRow = typeof reportDefinitions.$inferSelect;
export type ReportType = (typeof reportType.enumValues)[number];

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
