import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import {
  and,
  asc,
  count,
  eq,
  gte,
  ilike,
  inArray,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { addDays, todayInChile } from '../common/dates.js';
import { likeTerm, type Page } from '../common/db-helpers.js';
import type { ListQuery } from '../common/dto.js';
import { ProblemException } from '../common/problem.js';
import type { Actor } from '../common/request-context.js';
import { DATABASE, type Database } from '../db/database.module.js';
import {
  preventiveExecutions as executions,
  preventiveHistory,
  preventivePlans as plans,
  users,
  type ExecutionRow,
  type PlanRow,
} from '../db/schema.js';
import { ASSET_CLIENT, type AssetClient } from '../integration/asset-client.js';
import { NoticeOutboxService } from '../notices/notice-outbox.service.js';
import { UsersService } from '../users/users.service.js';
import type {
  CreatePlanDto,
  ExecutionViewStatus,
  ListExecutionsQuery,
  UpdateExecutionDto,
  UpdatePlanDto,
} from './preventive.dto.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Executions are created ahead up to this many days when a plan is saved. */
const HORIZON_DAYS = 90;
/** Upper bound when the calendar asks further ahead. */
const MAX_AHEAD_DAYS = 366;

export type ExecutionView = Omit<ExecutionRow, 'status'> & {
  status: ExecutionViewStatus;
  planName: string;
  assetId: string;
  assetCode: string;
  assetName: string;
  technicianName: string | null;
};

/**
 * RF-07: preventive plans and their executions. No scheduled job: executions are created
 * when the plan is saved and when the calendar is queried, and OVERDUE is computed on read.
 * The due-soon / overdue notices are requested by the in-process loop of the outbox (6.4).
 */
@Injectable()
export class PreventiveService implements OnModuleInit {
  private lastNoticeCheck = 0;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ASSET_CLIENT) private readonly assets: AssetClient,
    private readonly users: UsersService,
    private readonly notices: NoticeOutboxService,
  ) {}

  onModuleInit(): void {
    this.notices.onTick(async () => {
      if (Date.now() - this.lastNoticeCheck < 60 * 60 * 1000) return;
      this.lastNoticeCheck = Date.now();
      await this.requestDueNotices();
    });
  }

  async listPlans(
    query: ListQuery,
  ): Promise<Page<PlanRow & { technicianName: string | null }>> {
    const filters: SQL[] = [];
    if (!query.includeInactive) filters.push(eq(plans.isActive, true));
    if (query.q) {
      const term = likeTerm(query.q);
      filters.push(
        or(
          ilike(plans.name, term),
          ilike(plans.assetCode, term),
          ilike(plans.assetName, term),
        )!,
      );
    }
    const where = filters.length ? and(...filters) : undefined;
    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select({ plan: plans, technicianName: users.displayName })
        .from(plans)
        .leftJoin(users, eq(users.id, plans.assignedTechnicianId))
        .where(where)
        .orderBy(plans.name)
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(plans).where(where),
    ]);
    return {
      items: rows.map((r) => ({ ...r.plan, technicianName: r.technicianName })),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  async getPlan(id: string): Promise<PlanRow> {
    const [row] = await this.db.select().from(plans).where(eq(plans.id, id));
    if (!row) throw new ProblemException(404, 'El plan no existe');
    return row;
  }

  async createPlan(dto: CreatePlanDto, actor: Actor, requestId: string) {
    const asset = await this.assets.requireActive(dto.assetId);
    await this.users.requireActive(dto.assignedTechnicianId, 'TECHNICIAN');
    return this.db.transaction(async (tx) => {
      const [plan] = await tx
        .insert(plans)
        .values({
          name: dto.name,
          description: dto.description,
          assetId: asset.id,
          assetCode: asset.assetCode,
          assetName: asset.name,
          frequencyDays: dto.frequencyDays,
          startDate: dto.startDate,
          assignedTechnicianId: dto.assignedTechnicianId,
        })
        .returning();
      await this.record(
        tx,
        plan.id,
        null,
        'CREATE',
        { after: plan },
        actor,
        requestId,
      );
      await this.generate(tx, plan, addDays(todayInChile(), HORIZON_DAYS));
      return plan;
    });
  }

  /**
   * Changing frequency, start date or technician reschedules only the future: PLANNED
   * executions from today on are cancelled and created again with the new rule.
   */
  async updatePlan(
    id: string,
    dto: UpdatePlanDto,
    actor: Actor,
    requestId: string,
  ) {
    const before = await this.getPlan(id);
    if (!before.isActive)
      throw new ProblemException(404, 'El plan fue dado de baja');
    await this.users.requireActive(dto.assignedTechnicianId, 'TECHNICIAN');
    const today = todayInChile();
    return this.db.transaction(async (tx) => {
      const [after] = await tx
        .update(plans)
        .set({
          name: dto.name,
          description: dto.description ?? null,
          frequencyDays: dto.frequencyDays,
          startDate: dto.startDate,
          assignedTechnicianId: dto.assignedTechnicianId,
          version: before.version + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(plans.id, id), eq(plans.version, dto.version)))
        .returning();
      if (!after) {
        throw new ProblemException(
          409,
          'Otra persona modificó este plan',
          `La versión enviada (${dto.version}) no es la actual (${before.version}).`,
        );
      }
      await tx
        .update(executions)
        .set({
          status: 'CANCELLED',
          notes: 'Reprogramada al cambiar el plan',
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(executions.planId, id),
            eq(executions.status, 'PLANNED'),
            gte(executions.scheduledFor, today),
          ),
        );
      await this.record(
        tx,
        id,
        null,
        'UPDATE',
        { before, after },
        actor,
        requestId,
      );
      await this.generate(tx, after, addDays(today, HORIZON_DAYS));
      return after;
    });
  }

  async deactivatePlan(
    id: string,
    reason: string,
    actor: Actor,
    requestId: string,
  ) {
    const today = todayInChile();
    await this.db.transaction(async (tx) => {
      const [after] = await tx
        .update(plans)
        .set({
          isActive: false,
          cancellationReason: reason,
          updatedAt: new Date(),
        })
        .where(and(eq(plans.id, id), eq(plans.isActive, true)))
        .returning();
      if (!after)
        throw new ProblemException(
          404,
          'El plan no existe o ya fue dado de baja',
        );
      await tx
        .update(executions)
        .set({
          status: 'CANCELLED',
          notes: `Plan dado de baja: ${reason}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(executions.planId, id),
            eq(executions.status, 'PLANNED'),
            gte(executions.scheduledFor, today),
          ),
        );
      await this.record(
        tx,
        id,
        null,
        'DEACTIVATE',
        { reason },
        actor,
        requestId,
      );
    });
  }

  async listExecutions(
    query: ListExecutionsQuery,
    actor: Actor,
  ): Promise<ExecutionView[]> {
    const me = await this.users.current(actor);
    const today = todayInChile();
    const from = query.from ?? today;
    const to = query.to ?? addDays(today, 30);
    if (to < from)
      throw new ProblemException(400, 'El rango de fechas es inválido');
    await this.extendCalendar(to);

    const filters: SQL[] = [
      gte(executions.scheduledFor, from),
      lte(executions.scheduledFor, to),
    ];
    if (query.planId) filters.push(eq(executions.planId, query.planId));
    if (me.role === 'TECHNICIAN' || query.mine)
      filters.push(eq(executions.technicianId, me.id));
    if (query.status === 'OVERDUE') {
      filters.push(
        inArray(executions.status, ['PLANNED', 'IN_PROGRESS']),
        lt(executions.scheduledFor, today),
      );
    } else if (query.status === 'PLANNED' || query.status === 'IN_PROGRESS') {
      filters.push(
        eq(executions.status, query.status),
        gte(executions.scheduledFor, today),
      );
    } else if (query.status) {
      filters.push(eq(executions.status, query.status));
    }
    const rows = await this.selectExecutions()
      .where(and(...filters))
      .orderBy(asc(executions.scheduledFor), asc(plans.name))
      .limit(500);
    return rows.map((r) => toExecutionView(r, today));
  }

  async getExecution(id: string, actor: Actor): Promise<ExecutionView> {
    const me = await this.users.current(actor);
    const [row] = await this.selectExecutions().where(eq(executions.id, id));
    if (
      !row ||
      (me.role === 'TECHNICIAN' && row.execution.technicianId !== me.id)
    ) {
      throw new ProblemException(
        404,
        'La ejecución no existe o no está visible para ti',
      );
    }
    return toExecutionView(row, todayInChile());
  }

  /** PLANNED → IN_PROGRESS → DONE by the assigned technician (or an admin); CANCELLED by an admin. */
  async updateExecution(
    id: string,
    dto: UpdateExecutionDto,
    actor: Actor,
    requestId: string,
  ) {
    const me = await this.users.current(actor);
    const current = await this.getExecution(id, actor);
    if (dto.status === 'CANCELLED' && me.role !== 'ADMIN') {
      throw new ProblemException(
        403,
        'Solo un administrador puede cancelar una ejecución',
      );
    }
    const allowed: Record<
      UpdateExecutionDto['status'],
      ExecutionRow['status'][]
    > = {
      IN_PROGRESS: ['PLANNED'],
      DONE: ['PLANNED', 'IN_PROGRESS'],
      CANCELLED: ['PLANNED', 'IN_PROGRESS'],
    };
    const [stored] = await this.db
      .select()
      .from(executions)
      .where(eq(executions.id, id));
    if (!allowed[dto.status].includes(stored.status)) {
      throw new ProblemException(
        422,
        'La ejecución no admite ese cambio en su estado actual',
        `Estado actual: ${current.status}`,
      );
    }
    await this.db.transaction(async (tx) => {
      const [after] = await tx
        .update(executions)
        .set({
          status: dto.status,
          notes: dto.notes ?? stored.notes,
          startedAt:
            dto.status === 'IN_PROGRESS'
              ? new Date()
              : (stored.startedAt ??
                (dto.status === 'DONE' ? new Date() : null)),
          completedAt: dto.status === 'DONE' ? new Date() : null,
          version: stored.version + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(executions.id, id), eq(executions.version, dto.version)))
        .returning();
      if (!after) {
        throw new ProblemException(
          409,
          'Otra persona modificó esta ejecución',
          `La versión enviada (${dto.version}) no es la actual (${stored.version}).`,
        );
      }
      await this.record(
        tx,
        stored.planId,
        id,
        `EXECUTION_${dto.status}`,
        { from: stored.status, to: dto.status, notes: dto.notes ?? null },
        actor,
        requestId,
      );
    });
    return this.getExecution(id, actor);
  }

  /** Creates the missing executions of every active plan up to `until` (idempotent). */
  async extendCalendar(until: string): Promise<void> {
    const limit = addDays(todayInChile(), MAX_AHEAD_DAYS);
    const target = until < limit ? until : limit;
    const active = await this.db
      .select()
      .from(plans)
      .where(eq(plans.isActive, true));
    for (const plan of active) {
      await this.generate(this.db, plan, target);
    }
  }

  /**
   * Requests the due-soon (tomorrow) and overdue notices for the technicians, once per
   * execution and type (the key makes it idempotent).
   */
  async requestDueNotices(): Promise<number> {
    const today = todayInChile();
    const tomorrow = addDays(today, 1);
    const rows = await this.selectExecutions()
      .where(
        and(
          inArray(executions.status, ['PLANNED', 'IN_PROGRESS']),
          lte(executions.scheduledFor, tomorrow),
          eq(plans.isActive, true),
        ),
      )
      .limit(200);
    if (!rows.length) return 0;
    const ids = await this.db.transaction(async (tx) => {
      const queued: Array<string | null> = [];
      for (const r of rows) {
        const e = r.execution;
        const type =
          e.scheduledFor < today
            ? 'overdue'
            : e.scheduledFor === tomorrow
              ? 'due_soon'
              : null;
        if (!type || !r.technicianEmail) continue;
        queued.push(
          await this.notices.enqueue(tx, {
            key: `preventive:${e.id}:${type}`,
            type: `maintenance.preventive.${type}`,
            referenceType: 'preventive_execution',
            referenceId: e.id,
            assetId: r.assetId,
            recipient: {
              id: e.technicianId,
              email: r.technicianEmail,
              displayName: r.technicianName ?? '',
            },
            data: {
              planName: r.planName,
              scheduledFor: e.scheduledFor,
              assetCode: r.assetCode,
              assetName: r.assetName,
            },
          }),
        );
      }
      return queued;
    });
    this.notices.dispatchSoon(ids);
    return ids.filter(Boolean).length;
  }

  private async generate(
    tx: Tx | Database,
    plan: PlanRow,
    until: string,
  ): Promise<void> {
    const dates: string[] = [];
    for (
      let d = plan.startDate;
      d <= until && dates.length < 400;
      d = addDays(d, plan.frequencyDays)
    ) {
      if (d >= todayInChile() || d === plan.startDate) dates.push(d);
    }
    if (!dates.length) return;
    await tx
      .insert(executions)
      .values(
        dates.map((scheduledFor) => ({
          planId: plan.id,
          scheduledFor,
          technicianId: plan.assignedTechnicianId,
        })),
      )
      .onConflictDoUpdate({
        target: [executions.planId, executions.scheduledFor],
        set: {
          status: 'PLANNED',
          technicianId: plan.assignedTechnicianId,
          notes: null,
          updatedAt: new Date(),
        },
        setWhere: sql`${executions.status} = 'CANCELLED' AND ${executions.notes} = 'Reprogramada al cambiar el plan'`,
      });
  }

  private record(
    tx: Tx,
    planId: string,
    executionId: string | null,
    action: string,
    data: unknown,
    actor: Actor,
    requestId: string,
  ) {
    return tx.insert(preventiveHistory).values({
      planId,
      executionId,
      action,
      changeData: data ?? {},
      actorId: actor.id,
      requestId,
    });
  }

  private selectExecutions() {
    return this.db
      .select({
        execution: executions,
        planName: plans.name,
        assetId: plans.assetId,
        assetCode: plans.assetCode,
        assetName: plans.assetName,
        technicianName: users.displayName,
        technicianEmail: users.email,
      })
      .from(executions)
      .innerJoin(plans, eq(plans.id, executions.planId))
      .leftJoin(users, eq(users.id, executions.technicianId))
      .$dynamic();
  }
}

function toExecutionView(
  r: {
    execution: ExecutionRow;
    planName: string;
    assetId: string;
    assetCode: string;
    assetName: string;
    technicianName: string | null;
  },
  today: string,
): ExecutionView {
  const e = r.execution;
  const overdue =
    (e.status === 'PLANNED' || e.status === 'IN_PROGRESS') &&
    e.scheduledFor < today;
  return {
    ...e,
    status: overdue ? 'OVERDUE' : e.status,
    planName: r.planName,
    assetId: r.assetId,
    assetCode: r.assetCode,
    assetName: r.assetName,
    technicianName: r.technicianName,
  };
}
