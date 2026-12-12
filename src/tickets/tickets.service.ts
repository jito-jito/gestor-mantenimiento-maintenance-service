import { Inject, Injectable } from '@nestjs/common';
import {
  aliasedTable,
  and,
  count,
  desc,
  eq,
  ilike,
  inArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { likeTerm, type Page } from '../common/db-helpers.js';
import { ProblemException } from '../common/problem.js';
import type { Actor } from '../common/request-context.js';
import { DATABASE, type Database } from '../db/database.module.js';
import {
  ticketApprovals,
  ticketHistory,
  tickets,
  users,
  type TicketRow,
  type TicketStatus,
  type UserRow,
} from '../db/schema.js';
import { ASSET_CLIENT, type AssetClient } from '../integration/asset-client.js';
import { NoticeOutboxService } from '../notices/notice-outbox.service.js';
import { UsersService } from '../users/users.service.js';
import type {
  ApproveTicketDto,
  AssignTicketDto,
  CreateTicketDto,
  ListTicketsQuery,
  SubmitTicketDto,
  UpdateTicketDto,
} from './tickets.dto.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export type TicketView = TicketRow & {
  code: string;
  reportedByName: string | null;
  assignedTechnicianName: string | null;
};

const ACTIVE: TicketStatus[] = [
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'PENDING_APPROVAL',
];
const reporter = aliasedTable(users, 'reporter');
const assignee = aliasedTable(users, 'assignee');

/**
 * RF-02: incidents. State machine (architecture 5.3):
 * OPEN → ASSIGNED → IN_PROGRESS → PENDING_APPROVAL → CLOSED, rejection back to IN_PROGRESS,
 * CANCELLED from any non-terminal state. Every change writes ticket_history in the same
 * transaction; notices are stored there too and sent after the commit (6.3, 6.4).
 */
@Injectable()
export class TicketsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ASSET_CLIENT) private readonly assets: AssetClient,
    private readonly users: UsersService,
    private readonly notices: NoticeOutboxService,
  ) {}

  async list(query: ListTicketsQuery, actor: Actor): Promise<Page<TicketView>> {
    const me = await this.users.current(actor);
    const filters: SQL[] = [];
    const scope = this.scope(me);
    if (scope) filters.push(scope);
    if (query.mine) filters.push(eq(tickets.assignedTechnicianId, me.id));
    if (query.status) filters.push(eq(tickets.status, query.status));
    else if (!query.includeInactive)
      filters.push(inArray(tickets.status, ACTIVE));
    if (query.priority) filters.push(eq(tickets.priority, query.priority));
    if (query.assetId) filters.push(eq(tickets.assetId, query.assetId));
    if (query.q) {
      const term = likeTerm(query.q);
      filters.push(
        or(
          ilike(tickets.title, term),
          ilike(tickets.assetCode, term),
          ilike(tickets.assetName, term),
          sql`('INC-' || ${tickets.number}::text) ILIKE ${term}`,
        )!,
      );
    }
    const where = filters.length ? and(...filters) : undefined;
    const priorityOrder = sql`CASE ${tickets.priority} WHEN 'EMERGENCY' THEN 0 WHEN 'URGENT' THEN 1 ELSE 2 END`;
    const [rows, [{ total }]] = await Promise.all([
      this.selectView()
        .where(where)
        .orderBy(priorityOrder, desc(tickets.createdAt))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(tickets).where(where),
    ]);
    return {
      items: rows.map(toView),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  async get(id: string, actor: Actor): Promise<TicketView> {
    const me = await this.users.current(actor);
    const scope = this.scope(me);
    const [row] = await this.selectView().where(
      scope ? and(eq(tickets.id, id), scope) : eq(tickets.id, id),
    );
    if (!row) {
      throw new ProblemException(
        404,
        'La incidencia no existe o no está visible para ti',
      );
    }
    return toView(row);
  }

  async history(id: string, actor: Actor) {
    await this.get(id, actor);
    const [history, approvals] = await Promise.all([
      this.db
        .select()
        .from(ticketHistory)
        .where(eq(ticketHistory.ticketId, id))
        .orderBy(ticketHistory.occurredAt),
      this.db
        .select()
        .from(ticketApprovals)
        .where(eq(ticketApprovals.ticketId, id))
        .orderBy(ticketApprovals.decidedAt),
    ]);
    return { history, approvals };
  }

  async create(dto: CreateTicketDto, actor: Actor, requestId: string) {
    const me = await this.users.current(actor);
    const asset = await this.assets.requireActive(dto.assetId);
    const urgent = dto.priority !== 'NORMAL';
    const admins = urgent ? await this.activeAdmins() : [];
    const { ticket, noticeIds } = await this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(tickets)
        .values({
          title: dto.title,
          description: dto.description,
          priority: dto.priority,
          assetId: asset.id,
          assetCode: asset.assetCode,
          assetName: asset.name,
          reportedById: me.id,
        })
        .returning();
      await this.record(
        tx,
        created,
        'CREATE',
        null,
        'OPEN',
        { after: created },
        actor,
        requestId,
      );
      const noticeIds: Array<string | null> = [];
      for (const admin of admins) {
        noticeIds.push(
          await this.notices.enqueue(tx, {
            key: `ticket:${created.id}:created_urgent:${admin.id}`,
            type: 'maintenance.ticket.created_urgent',
            referenceType: 'ticket',
            referenceId: created.id,
            assetId: created.assetId,
            recipient: admin,
            data: noticeData(created),
          }),
        );
      }
      return { ticket: created, noticeIds };
    });
    this.notices.dispatchSoon(noticeIds);
    return this.get(ticket.id, actor);
  }

  async update(
    id: string,
    dto: UpdateTicketDto,
    actor: Actor,
    requestId: string,
  ) {
    await this.change(
      id,
      dto.version,
      actor,
      requestId,
      ACTIVE,
      'UPDATE',
      null,
      async (tx, t) => {
        return {
          set: {
            title: dto.title,
            description: dto.description,
            priority: dto.priority,
          },
          data: {
            before: pick(t),
            after: {
              title: dto.title,
              description: dto.description,
              priority: dto.priority,
            },
          },
        };
      },
    );
    return this.get(id, actor);
  }

  async assign(
    id: string,
    dto: AssignTicketDto,
    actor: Actor,
    requestId: string,
  ) {
    const technician = await this.users.requireActive(
      dto.technicianId,
      'TECHNICIAN',
    );
    const noticeIds = await this.change(
      id,
      dto.version,
      actor,
      requestId,
      ['OPEN', 'ASSIGNED'],
      'ASSIGN',
      'ASSIGNED',
      async (tx, t) => {
        const notice = await this.notices.enqueue(tx, {
          type: 'maintenance.ticket.assigned',
          referenceType: 'ticket',
          referenceId: t.id,
          assetId: t.assetId,
          recipient: technician,
          data: noticeData(t),
        });
        return {
          set: { assignedTechnicianId: technician.id },
          data: {
            from: t.assignedTechnicianId,
            to: technician.id,
            technician: technician.displayName,
          },
          notices: [notice],
        };
      },
    );
    this.notices.dispatchSoon(noticeIds);
    return this.get(id, actor);
  }

  async start(
    id: string,
    dto: { version: number },
    actor: Actor,
    requestId: string,
  ) {
    await this.change(
      id,
      dto.version,
      actor,
      requestId,
      ['ASSIGNED'],
      'START',
      'IN_PROGRESS',
      async (_tx, t, me) => {
        this.requireAssignee(t, me);
        return { set: { startedAt: t.startedAt ?? new Date() }, data: {} };
      },
    );
    return this.get(id, actor);
  }

  async submit(
    id: string,
    dto: SubmitTicketDto,
    actor: Actor,
    requestId: string,
  ) {
    await this.change(
      id,
      dto.version,
      actor,
      requestId,
      ['IN_PROGRESS'],
      'SUBMIT',
      'PENDING_APPROVAL',
      async (_tx, t, me) => {
        this.requireAssignee(t, me);
        return { set: {}, data: { note: dto.note ?? null } };
      },
    );
    return this.get(id, actor);
  }

  async approve(
    id: string,
    dto: ApproveTicketDto,
    actor: Actor,
    requestId: string,
  ) {
    if (dto.decision === 'REJECT' && !dto.reason?.trim()) {
      throw new ProblemException(400, 'Rechazar el cierre requiere un motivo');
    }
    const approved = dto.decision === 'APPROVE';
    const [current] = await this.db
      .select()
      .from(tickets)
      .where(eq(tickets.id, id));
    const technician = current?.assignedTechnicianId
      ? await this.users.get(current.assignedTechnicianId)
      : null;
    const noticeIds = await this.change(
      id,
      dto.version,
      actor,
      requestId,
      ['PENDING_APPROVAL'],
      approved ? 'APPROVE' : 'REJECT',
      approved ? 'CLOSED' : 'IN_PROGRESS',
      async (tx, t, me) => {
        await tx.insert(ticketApprovals).values({
          ticketId: t.id,
          decision: approved ? 'APPROVED' : 'REJECTED',
          reason: dto.reason ?? null,
          decidedById: me.id,
        });
        const notices: Array<string | null> = [];
        if (technician) {
          notices.push(
            await this.notices.enqueue(tx, {
              type: 'maintenance.ticket.closure_decided',
              referenceType: 'ticket',
              referenceId: t.id,
              assetId: t.assetId,
              recipient: technician,
              data: {
                ...noticeData(t),
                decision: dto.decision,
                reason: dto.reason ?? null,
              },
            }),
          );
        }
        return {
          set: approved ? { resolvedAt: new Date() } : {},
          data: { decision: dto.decision, reason: dto.reason ?? null },
          notices,
        };
      },
    );
    this.notices.dispatchSoon(noticeIds);
    return this.get(id, actor);
  }

  /** DELETE = audited cancellation with a reason; nothing is deleted. */
  async cancel(id: string, reason: string, actor: Actor, requestId: string) {
    const [t] = await this.db.select().from(tickets).where(eq(tickets.id, id));
    if (!t) throw new ProblemException(404, 'La incidencia no existe');
    await this.change(
      id,
      t.version,
      actor,
      requestId,
      ACTIVE,
      'CANCEL',
      'CANCELLED',
      async () => ({
        set: { cancellationReason: reason },
        data: { reason },
      }),
    );
  }

  /** Re-sends the failed notices of a ticket (architecture 7.1). */
  async resendNotices(id: string, actor: Actor) {
    await this.get(id, actor);
    return { requeued: await this.notices.retry({ referenceId: id }) };
  }

  /**
   * Applies one guarded change: the ticket must be in `from` and at `version`; the update,
   * its history row and any notice requests are committed together.
   */
  private async change(
    id: string,
    version: number,
    actor: Actor,
    requestId: string,
    from: TicketStatus[],
    action: string,
    to: TicketStatus | null,
    apply: (
      tx: Tx,
      ticket: TicketRow,
      me: UserRow,
    ) => Promise<{
      set: Partial<TicketRow>;
      data: unknown;
      notices?: Array<string | null>;
    }>,
  ): Promise<Array<string | null>> {
    const me = await this.users.current(actor);
    const [before] = await this.db
      .select()
      .from(tickets)
      .where(eq(tickets.id, id));
    const scope = this.canSee(before, me);
    if (!before || !scope) {
      throw new ProblemException(
        404,
        'La incidencia no existe o no está visible para ti',
      );
    }
    if (!from.includes(before.status)) {
      throw new ProblemException(
        422,
        'La incidencia no admite esta acción en su estado actual',
        `Estado actual: ${before.status}`,
      );
    }
    return this.db.transaction(async (tx) => {
      const change = await apply(tx, before, me);
      const [after] = await tx
        .update(tickets)
        .set({
          ...change.set,
          ...(to ? { status: to } : {}),
          version: before.version + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(tickets.id, id), eq(tickets.version, version)))
        .returning();
      if (!after) {
        throw new ProblemException(
          409,
          'Otra persona modificó esta incidencia',
          `La versión enviada (${version}) no es la actual (${before.version}). Recarga y vuelve a intentar.`,
        );
      }
      await this.record(
        tx,
        after,
        action,
        before.status,
        to,
        change.data,
        actor,
        requestId,
      );
      return change.notices ?? [];
    });
  }

  private requireAssignee(t: TicketRow, me: UserRow) {
    if (t.assignedTechnicianId !== me.id) {
      throw new ProblemException(
        403,
        'Solo el técnico asignado puede hacer esta acción',
      );
    }
  }

  private record(
    tx: Tx,
    t: TicketRow,
    action: string,
    from: TicketStatus | null,
    to: TicketStatus | null,
    data: unknown,
    actor: Actor,
    requestId: string,
  ) {
    return tx.insert(ticketHistory).values({
      ticketId: t.id,
      action,
      fromStatus: from,
      toStatus: to,
      changeData: data ?? {},
      actorId: actor.id,
      requestId,
    });
  }

  /** Technicians only see tickets assigned to them or reported by them (CP-07). */
  private scope(me: UserRow): SQL | undefined {
    if (me.role !== 'TECHNICIAN') return undefined;
    return or(
      eq(tickets.assignedTechnicianId, me.id),
      eq(tickets.reportedById, me.id),
    );
  }

  private canSee(t: TicketRow | undefined, me: UserRow): boolean {
    if (!t) return false;
    if (me.role !== 'TECHNICIAN') return true;
    return t.assignedTechnicianId === me.id || t.reportedById === me.id;
  }

  private activeAdmins() {
    return this.db
      .select()
      .from(users)
      .where(and(eq(users.role, 'ADMIN'), eq(users.isActive, true)));
  }

  private selectView() {
    return this.db
      .select({
        ticket: tickets,
        reportedByName: reporter.displayName,
        assignedTechnicianName: assignee.displayName,
      })
      .from(tickets)
      .leftJoin(reporter, eq(reporter.id, tickets.reportedById))
      .leftJoin(assignee, eq(assignee.id, tickets.assignedTechnicianId))
      .$dynamic();
  }
}

function toView(row: {
  ticket: TicketRow;
  reportedByName: string | null;
  assignedTechnicianName: string | null;
}): TicketView {
  return {
    ...row.ticket,
    code: `INC-${row.ticket.number}`,
    reportedByName: row.reportedByName,
    assignedTechnicianName: row.assignedTechnicianName,
  };
}

function pick(t: TicketRow) {
  return { title: t.title, description: t.description, priority: t.priority };
}

function noticeData(t: TicketRow) {
  return {
    ticketCode: `INC-${t.number}`,
    title: t.title,
    priority: t.priority,
    assetCode: t.assetCode,
    assetName: t.assetName,
  };
}
