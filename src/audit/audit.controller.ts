import { Controller, Get, Inject, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { count, desc, eq } from 'drizzle-orm';
import { Roles } from '../common/request-context.js';
import { DATABASE, type Database } from '../db/database.module.js';
import {
  preventiveHistory,
  ticketHistory,
  userHistory,
  workLogRevisions,
} from '../db/schema.js';

const ENTITIES = ['TICKET', 'WORK_LOG', 'PREVENTIVE', 'USER'] as const;
type Entity = (typeof ENTITIES)[number];

class AuditQuery {
  @IsOptional()
  @IsIn(ENTITIES)
  entity?: Entity;

  @IsOptional()
  @IsUUID()
  entityId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 50;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number = 0;
}

interface AuditEntry {
  id: string;
  entity: Entity;
  entityId: string;
  action: string;
  changeData: unknown;
  actorId: string;
  requestId: string | null;
  occurredAt: Date;
}

/**
 * Audit trail of the `maintenance` schema (tickets, work logs, preventive plans and users),
 * newest first. Read only: ADMIN and AUDITOR (section 4.3).
 */
@Controller('v1/audit')
export class AuditController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get('tickets')
  @Roles('ADMIN', 'AUDITOR')
  async list(@Query() q: AuditQuery) {
    const take = q.limit + q.offset;
    const wanted = (e: Entity) => !q.entity || q.entity === e;
    const sources: Array<Promise<{ items: AuditEntry[]; total: number }>> = [];

    if (wanted('TICKET')) {
      const where = q.entityId
        ? eq(ticketHistory.ticketId, q.entityId)
        : undefined;
      sources.push(
        Promise.all([
          this.db
            .select()
            .from(ticketHistory)
            .where(where)
            .orderBy(desc(ticketHistory.occurredAt))
            .limit(take),
          this.db.select({ n: count() }).from(ticketHistory).where(where),
        ]).then(([rows, [{ n }]]) => ({
          items: rows.map((r) => ({
            id: r.id,
            entity: 'TICKET' as const,
            entityId: r.ticketId,
            action:
              r.toStatus && r.fromStatus !== r.toStatus
                ? `${r.action} ${r.fromStatus ?? ''}→${r.toStatus}`
                : r.action,
            changeData: r.changeData,
            actorId: r.actorId,
            requestId: r.requestId,
            occurredAt: r.occurredAt,
          })),
          total: n,
        })),
      );
    }
    if (wanted('WORK_LOG')) {
      const where = q.entityId
        ? eq(workLogRevisions.workLogId, q.entityId)
        : undefined;
      sources.push(
        Promise.all([
          this.db
            .select()
            .from(workLogRevisions)
            .where(where)
            .orderBy(desc(workLogRevisions.occurredAt))
            .limit(take),
          this.db.select({ n: count() }).from(workLogRevisions).where(where),
        ]).then(([rows, [{ n }]]) => ({
          items: rows.map((r) => ({
            id: r.id,
            entity: 'WORK_LOG' as const,
            entityId: r.workLogId,
            action: `${r.operation} (revisión ${r.revision})`,
            changeData: r.changeData,
            actorId: r.actorId,
            requestId: r.requestId,
            occurredAt: r.occurredAt,
          })),
          total: n,
        })),
      );
    }
    if (wanted('PREVENTIVE')) {
      const where = q.entityId
        ? eq(preventiveHistory.planId, q.entityId)
        : undefined;
      sources.push(
        Promise.all([
          this.db
            .select()
            .from(preventiveHistory)
            .where(where)
            .orderBy(desc(preventiveHistory.occurredAt))
            .limit(take),
          this.db.select({ n: count() }).from(preventiveHistory).where(where),
        ]).then(([rows, [{ n }]]) => ({
          items: rows.map((r) => ({
            id: r.id,
            entity: 'PREVENTIVE' as const,
            entityId: r.planId,
            action: r.action,
            changeData: r.changeData,
            actorId: r.actorId,
            requestId: r.requestId,
            occurredAt: r.occurredAt,
          })),
          total: n,
        })),
      );
    }
    if (wanted('USER')) {
      const where = q.entityId ? eq(userHistory.userId, q.entityId) : undefined;
      sources.push(
        Promise.all([
          this.db
            .select()
            .from(userHistory)
            .where(where)
            .orderBy(desc(userHistory.occurredAt))
            .limit(take),
          this.db.select({ n: count() }).from(userHistory).where(where),
        ]).then(([rows, [{ n }]]) => ({
          items: rows.map((r) => ({
            id: r.id,
            entity: 'USER' as const,
            entityId: r.userId,
            action: r.operation,
            changeData: r.changeData,
            actorId: r.actorId,
            requestId: r.requestId,
            occurredAt: r.occurredAt,
          })),
          total: n,
        })),
      );
    }
    const results = await Promise.all(sources);
    const items = results
      .flatMap((r) => r.items)
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
      .slice(q.offset, q.offset + q.limit);
    const total = results.reduce((sum, r) => sum + r.total, 0);
    return { items, total, limit: q.limit, offset: q.offset };
  }
}
