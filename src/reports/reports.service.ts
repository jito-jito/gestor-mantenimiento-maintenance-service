import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, sql, type SQL } from 'drizzle-orm';
import { addDays, todayInChile } from '../common/dates.js';
import type { Page } from '../common/db-helpers.js';
import type { ListQuery } from '../common/dto.js';
import { ProblemException } from '../common/problem.js';
import type { Actor } from '../common/request-context.js';
import { DATABASE, type Database } from '../db/database.module.js';
import {
  preventiveExecutions as executions,
  reportDefinitions as reports,
  tickets,
  type ReportRow,
  type ReportType,
} from '../db/schema.js';
import { UsersService } from '../users/users.service.js';
import type {
  CreateReportDto,
  ReportParams,
  UpdateReportDto,
} from './reports.dto.js';

const LOCAL_DAY = (column: SQL | typeof tickets.createdAt) =>
  sql`(${column} AT TIME ZONE 'America/Santiago')::date`;
const MINUTES = (interval: SQL) =>
  sql<
    number | null
  >`round(avg(extract(epoch from (${interval})) / 60)::numeric, 1)::float`;

export interface ReportResult {
  type: ReportType;
  from: string;
  to: string;
  generatedAt: string;
  rows: Array<Record<string, string | number | null>>;
}

/**
 * RF-04: reports and metrics (architecture 2.2): failures per asset, average response time
 * (created → first IN_PROGRESS) and average repair time (IN_PROGRESS → approved closure),
 * plus tickets by status and preventive compliance.
 */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly users: UsersService,
  ) {}

  async list(query: ListQuery): Promise<Page<ReportRow>> {
    const where = query.includeInactive
      ? undefined
      : eq(reports.isActive, true);
    const [items, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(reports)
        .where(where)
        .orderBy(reports.name)
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(reports).where(where),
    ]);
    return { items, total, limit: query.limit, offset: query.offset };
  }

  async get(id: string): Promise<ReportRow> {
    const [row] = await this.db
      .select()
      .from(reports)
      .where(eq(reports.id, id));
    if (!row) throw new ProblemException(404, 'El reporte no existe');
    return row;
  }

  async create(dto: CreateReportDto, actor: Actor): Promise<ReportRow> {
    const me = await this.users.current(actor);
    const [row] = await this.db
      .insert(reports)
      .values({
        name: dto.name,
        type: dto.type,
        params: dto.params ?? {},
        ownerId: me.id,
      })
      .returning();
    return row;
  }

  async update(
    id: string,
    dto: UpdateReportDto,
    actor: Actor,
  ): Promise<ReportRow> {
    const before = await this.editable(id, actor);
    const [after] = await this.db
      .update(reports)
      .set({
        name: dto.name,
        type: dto.type,
        params: dto.params ?? {},
        version: before.version + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(reports.id, id), eq(reports.version, dto.version)))
      .returning();
    if (!after) {
      throw new ProblemException(
        409,
        'Otra persona modificó este reporte',
        `La versión actual es ${before.version}.`,
      );
    }
    return after;
  }

  async deactivate(id: string, reason: string, actor: Actor): Promise<void> {
    await this.editable(id, actor);
    await this.db
      .update(reports)
      .set({
        isActive: false,
        deactivationReason: reason,
        updatedAt: new Date(),
      })
      .where(eq(reports.id, id));
  }

  async results(id: string): Promise<ReportResult & { report: ReportRow }> {
    const report = await this.get(id);
    if (!report.isActive)
      throw new ProblemException(404, 'El reporte fue dado de baja');
    return {
      report,
      ...(await this.compute(report.type, report.params as ReportParams)),
    };
  }

  /** Every metric at once for the dashboards (Panel, Reportes). */
  async summary(params: ReportParams) {
    const [byStatus, failures, response, repair, compliance] =
      await Promise.all([
        this.compute('TICKETS_BY_STATUS', params),
        this.compute('FAILURES_BY_ASSET', {
          from: params.from,
          to: params.to,
          priority: params.priority,
          top: 5,
        }),
        this.compute('AVG_RESPONSE_TIME', params),
        this.compute('AVG_REPAIR_TIME', params),
        this.compute('PREVENTIVE_COMPLIANCE', params),
      ]);
    return {
      from: byStatus.from,
      to: byStatus.to,
      ticketsByStatus: byStatus.rows,
      failuresByAsset: failures.rows,
      avgResponseMinutes: response.rows,
      avgRepairMinutes: repair.rows,
      preventiveCompliance: compliance.rows[0] ?? null,
    };
  }

  async compute(
    type: ReportType,
    params: ReportParams = {},
  ): Promise<ReportResult> {
    const today = todayInChile();
    const to = params.to ?? today;
    const from = params.from ?? addDays(to, -29);
    if (to < from)
      throw new ProblemException(400, 'El rango de fechas es inválido');
    // Days in Chile turned into an instant range, so PostgreSQL can use tickets_created_idx
    // (casting created_at to a local date per row forced a full scan). Same days as before.
    const inRange = and(
      sql`${tickets.createdAt} >= (${from}::date)::timestamp AT TIME ZONE 'America/Santiago'`,
      sql`${tickets.createdAt} < (${to}::date + 1)::timestamp AT TIME ZONE 'America/Santiago'`,
      params.priority ? eq(tickets.priority, params.priority) : undefined,
    );
    let rows: ReportResult['rows'];
    switch (type) {
      case 'FAILURES_BY_ASSET':
        rows = await this.db
          .select({
            assetId: tickets.assetId,
            assetCode: tickets.assetCode,
            assetName: tickets.assetName,
            failures: count(),
          })
          .from(tickets)
          .where(and(inRange, sql`${tickets.status} <> 'CANCELLED'`))
          .groupBy(tickets.assetId, tickets.assetCode, tickets.assetName)
          .orderBy(desc(count()), tickets.assetCode)
          .limit(params.top ?? 10);
        break;
      case 'AVG_RESPONSE_TIME':
        rows = await this.db
          .select({
            priority: tickets.priority,
            tickets: count(),
            avgMinutes: MINUTES(
              sql`${tickets.startedAt} - ${tickets.createdAt}`,
            ),
          })
          .from(tickets)
          .where(and(inRange, sql`${tickets.startedAt} IS NOT NULL`))
          .groupBy(tickets.priority)
          .orderBy(tickets.priority);
        break;
      case 'AVG_REPAIR_TIME':
        rows = await this.db
          .select({
            priority: tickets.priority,
            tickets: count(),
            avgMinutes: MINUTES(
              sql`${tickets.resolvedAt} - ${tickets.startedAt}`,
            ),
          })
          .from(tickets)
          .where(and(inRange, eq(tickets.status, 'CLOSED')))
          .groupBy(tickets.priority)
          .orderBy(tickets.priority);
        break;
      case 'TICKETS_BY_STATUS':
        rows = await this.db
          .select({ status: tickets.status, tickets: count() })
          .from(tickets)
          .where(inRange)
          .groupBy(tickets.status)
          .orderBy(tickets.status);
        break;
      case 'PREVENTIVE_COMPLIANCE': {
        const [r] = await this.db
          .select({
            scheduled: sql<number>`count(*) FILTER (WHERE ${executions.status} <> 'CANCELLED')::int`,
            done: sql<number>`count(*) FILTER (WHERE ${executions.status} = 'DONE')::int`,
            doneOnTime: sql<number>`count(*) FILTER (WHERE ${executions.status} = 'DONE' AND ${LOCAL_DAY(sql`${executions.completedAt}`)} <= ${executions.scheduledFor})::int`,
            overdue: sql<number>`count(*) FILTER (WHERE ${executions.status} IN ('PLANNED','IN_PROGRESS') AND ${executions.scheduledFor} < ${today}::date)::int`,
          })
          .from(executions)
          .where(
            sql`${executions.scheduledFor} BETWEEN ${from}::date AND ${to}::date`,
          );
        const due = r.done + r.overdue;
        rows = [
          {
            ...r,
            compliancePercent: due
              ? Math.round((r.doneOnTime / due) * 1000) / 10
              : null,
          },
        ];
        break;
      }
    }
    return { type, from, to, generatedAt: new Date().toISOString(), rows };
  }

  private async editable(id: string, actor: Actor): Promise<ReportRow> {
    const me = await this.users.current(actor);
    const report = await this.get(id);
    if (!report.isActive)
      throw new ProblemException(404, 'El reporte fue dado de baja');
    if (me.role !== 'ADMIN' && report.ownerId !== me.id) {
      throw new ProblemException(
        403,
        'Solo puedes modificar los reportes que creaste',
      );
    }
    return report;
  }
}
