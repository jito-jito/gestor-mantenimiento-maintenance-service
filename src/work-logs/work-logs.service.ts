import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray, max, or, type SQL } from 'drizzle-orm';
import type { Page } from '../common/db-helpers.js';
import { ProblemException } from '../common/problem.js';
import type { Actor } from '../common/request-context.js';
import { DATABASE, type Database } from '../db/database.module.js';
import {
  preventiveExecutions as executions,
  preventivePlans as plans,
  tickets,
  users,
  workLogRevisions,
  workLogs,
  type TicketStatus,
  type UserRow,
  type WorkLogRow,
} from '../db/schema.js';
import { ASSET_CLIENT, type AssetClient } from '../integration/asset-client.js';
import { UsersService } from '../users/users.service.js';
import type {
  CreateWorkLogDto,
  ListWorkLogsQuery,
  UpdateWorkLogDto,
} from './work-logs.dto.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type WorkLogView = WorkLogRow & { authorName: string | null };

/**
 * RF-03: work logs. A technician writes them on tickets and preventive executions assigned
 * to them; an admin can write on any ticket, execution or asset. Only the author (or an
 * admin) edits or deactivates one, and every version is kept as a revision.
 */
@Injectable()
export class WorkLogsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ASSET_CLIENT) private readonly assets: AssetClient,
    private readonly users: UsersService,
  ) {}

  async list(
    query: ListWorkLogsQuery,
    actor: Actor,
  ): Promise<Page<WorkLogView>> {
    const me = await this.users.current(actor);
    const filters: SQL[] = [];
    if (!query.includeInactive) filters.push(eq(workLogs.isActive, true));
    if (query.ticketId) filters.push(eq(workLogs.ticketId, query.ticketId));
    if (query.executionId)
      filters.push(eq(workLogs.executionId, query.executionId));
    if (query.assetId) filters.push(eq(workLogs.assetId, query.assetId));
    if (query.mine) filters.push(eq(workLogs.authorId, me.id));
    if (me.role === 'TECHNICIAN') filters.push(this.technicianScope(me));
    const where = and(...filters);
    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select({ log: workLogs, authorName: users.displayName })
        .from(workLogs)
        .leftJoin(users, eq(users.id, workLogs.authorId))
        .where(where)
        .orderBy(desc(workLogs.createdAt))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(workLogs).where(where),
    ]);
    return {
      items: rows.map((r) => ({ ...r.log, authorName: r.authorName })),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  async get(id: string, actor: Actor): Promise<WorkLogView> {
    const me = await this.users.current(actor);
    const filters: SQL[] = [eq(workLogs.id, id)];
    if (me.role === 'TECHNICIAN') filters.push(this.technicianScope(me));
    const [row] = await this.db
      .select({ log: workLogs, authorName: users.displayName })
      .from(workLogs)
      .leftJoin(users, eq(users.id, workLogs.authorId))
      .where(and(...filters));
    if (!row)
      throw new ProblemException(
        404,
        'La bitácora no existe o no está visible para ti',
      );
    return { ...row.log, authorName: row.authorName };
  }

  async revisions(id: string, actor: Actor) {
    await this.get(id, actor);
    return this.db
      .select()
      .from(workLogRevisions)
      .where(eq(workLogRevisions.workLogId, id))
      .orderBy(workLogRevisions.revision);
  }

  async create(
    dto: CreateWorkLogDto,
    actor: Actor,
    requestId: string,
  ): Promise<WorkLogView> {
    const me = await this.users.current(actor);
    if (!dto.ticketId && !dto.executionId && !dto.assetId) {
      throw new ProblemException(
        400,
        'La bitácora debe vincularse a un activo, una incidencia o una ejecución',
      );
    }
    let assetId = dto.assetId;
    if (dto.ticketId) {
      const [t] = await this.db
        .select()
        .from(tickets)
        .where(eq(tickets.id, dto.ticketId));
      if (!t) throw new ProblemException(422, 'La incidencia no existe');
      if (me.role === 'TECHNICIAN' && t.assignedTechnicianId !== me.id) {
        throw new ProblemException(
          403,
          'Solo puedes registrar bitácoras en incidencias asignadas a ti',
        );
      }
      if (t.status === 'CLOSED' || t.status === 'CANCELLED') {
        throw new ProblemException(
          422,
          'La incidencia está cerrada o cancelada',
        );
      }
      assertTechnicianCanLog(me, t.status);
      assetId = sameAsset(assetId, t.assetId, 'la incidencia');
    }
    if (dto.executionId) {
      const [e] = await this.db
        .select({ execution: executions, assetId: plans.assetId })
        .from(executions)
        .innerJoin(plans, eq(plans.id, executions.planId))
        .where(eq(executions.id, dto.executionId));
      if (!e)
        throw new ProblemException(422, 'La ejecución preventiva no existe');
      if (me.role === 'TECHNICIAN' && e.execution.technicianId !== me.id) {
        throw new ProblemException(
          403,
          'Solo puedes registrar bitácoras en ejecuciones asignadas a ti',
        );
      }
      assetId = sameAsset(assetId, e.assetId, 'la ejecución preventiva');
    }
    if (!dto.ticketId && !dto.executionId) {
      if (me.role === 'TECHNICIAN') {
        throw new ProblemException(
          403,
          'Un técnico registra bitácoras sobre incidencias o ejecuciones asignadas a él',
        );
      }
      await this.assets.requireActive(dto.assetId!);
    }
    const log = await this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(workLogs)
        .values({
          assetId,
          ticketId: dto.ticketId,
          executionId: dto.executionId,
          authorId: me.id,
          description: dto.description,
          minutesSpent: dto.minutesSpent,
        })
        .returning();
      await this.revision(
        tx,
        created,
        1,
        'CREATE',
        { after: created },
        actor,
        requestId,
      );
      return created;
    });
    return { ...log, authorName: me.displayName };
  }

  async update(
    id: string,
    dto: UpdateWorkLogDto,
    actor: Actor,
    requestId: string,
  ) {
    const { me, before } = await this.editable(id, actor);
    await this.db.transaction(async (tx) => {
      const [after] = await tx
        .update(workLogs)
        .set({
          description: dto.description,
          minutesSpent: dto.minutesSpent ?? null,
          version: before.version + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(workLogs.id, id), eq(workLogs.version, dto.version)))
        .returning();
      if (!after) {
        throw new ProblemException(
          409,
          'Otra persona modificó esta bitácora',
          `La versión enviada (${dto.version}) no es la actual (${before.version}).`,
        );
      }
      await this.revision(
        tx,
        after,
        await this.nextRevision(tx, id),
        'UPDATE',
        {
          before: {
            description: before.description,
            minutesSpent: before.minutesSpent,
          },
          editedBy: me.displayName,
        },
        actor,
        requestId,
      );
    });
    return this.get(id, actor);
  }

  async deactivate(
    id: string,
    reason: string,
    actor: Actor,
    requestId: string,
  ) {
    const { before } = await this.editable(id, actor);
    await this.db.transaction(async (tx) => {
      const [after] = await tx
        .update(workLogs)
        .set({
          isActive: false,
          deactivationReason: reason,
          updatedAt: new Date(),
        })
        .where(and(eq(workLogs.id, id), eq(workLogs.isActive, true)))
        .returning();
      if (!after)
        throw new ProblemException(404, 'La bitácora ya fue dada de baja');
      await this.revision(
        tx,
        { ...before, ...after },
        await this.nextRevision(tx, id),
        'DEACTIVATE',
        { reason },
        actor,
        requestId,
      );
    });
  }

  private async editable(
    id: string,
    actor: Actor,
  ): Promise<{ me: UserRow; before: WorkLogRow }> {
    const me = await this.users.current(actor);
    const [before] = await this.db
      .select()
      .from(workLogs)
      .where(eq(workLogs.id, id));
    if (!before || !before.isActive) {
      throw new ProblemException(
        404,
        'La bitácora no existe o fue dada de baja',
      );
    }
    if (me.role !== 'ADMIN' && before.authorId !== me.id) {
      throw new ProblemException(
        403,
        'Solo el autor o un administrador puede modificar esta bitácora',
      );
    }
    if (before.ticketId) {
      const [t] = await this.db
        .select({ status: tickets.status })
        .from(tickets)
        .where(eq(tickets.id, before.ticketId));
      if (t) assertTechnicianCanLog(me, t.status);
    }
    return { me, before };
  }

  private async nextRevision(tx: Tx, id: string): Promise<number> {
    const [{ last }] = await tx
      .select({ last: max(workLogRevisions.revision) })
      .from(workLogRevisions)
      .where(eq(workLogRevisions.workLogId, id));
    return (last ?? 0) + 1;
  }

  private revision(
    tx: Tx,
    log: WorkLogRow,
    revision: number,
    operation: 'CREATE' | 'UPDATE' | 'DEACTIVATE',
    data: unknown,
    actor: Actor,
    requestId: string,
  ) {
    return tx.insert(workLogRevisions).values({
      workLogId: log.id,
      revision,
      operation,
      description: log.description,
      minutesSpent: log.minutesSpent,
      changeData: data ?? {},
      actorId: actor.id,
      requestId,
    });
  }

  /** Own logs, plus logs on tickets assigned to or reported by them and on their executions. */
  private technicianScope(me: UserRow): SQL {
    const myTickets = this.db
      .select({ id: tickets.id })
      .from(tickets)
      .where(
        or(
          eq(tickets.assignedTechnicianId, me.id),
          eq(tickets.reportedById, me.id),
        ),
      );
    const myExecutions = this.db
      .select({ id: executions.id })
      .from(executions)
      .where(eq(executions.technicianId, me.id));
    return or(
      eq(workLogs.authorId, me.id),
      inArray(workLogs.ticketId, myTickets),
      inArray(workLogs.executionId, myExecutions),
    )!;
  }
}

/**
 * DEF-02: once the technician sends the incident for approval, the work log is what the admin
 * reviews, so the technician writes or edits it only while the incident is assigned or in
 * progress. An admin can still add notes until it is closed.
 */
const TECHNICIAN_LOG_STATUSES: readonly TicketStatus[] = [
  'ASSIGNED',
  'IN_PROGRESS',
];

function assertTechnicianCanLog(me: UserRow, status: TicketStatus): void {
  if (me.role === 'TECHNICIAN' && !TECHNICIAN_LOG_STATUSES.includes(status)) {
    throw new ProblemException(
      422,
      'La bitácora de la incidencia se registra mientras está asignada o en curso',
      'Después de enviarla a aprobación, solo un administrador puede agregar notas.',
    );
  }
}

/**
 * The asset of a work log comes from what it is about (H05): a ticket or an execution fixes
 * it, and every reference sent must point to that same asset, or the log would show up in the
 * history of the wrong equipment.
 */
function sameAsset(
  current: string | undefined,
  fromReference: string,
  reference: string,
): string {
  if (current && current !== fromReference) {
    throw new ProblemException(
      422,
      'La bitácora mezcla equipos distintos',
      `El activo indicado no es el de ${reference}.`,
    );
  }
  return fromReference;
}
