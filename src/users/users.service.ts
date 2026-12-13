import { Inject, Injectable } from '@nestjs/common';
import { and, count, eq, ilike, or, type SQL } from 'drizzle-orm';
import {
  isUniqueViolation,
  likeTerm,
  type Page,
} from '../common/db-helpers.js';
import { ProblemException } from '../common/problem.js';
import type { Actor } from '../common/request-context.js';
import { DATABASE, type Database } from '../db/database.module.js';
import { userHistory, users, type UserRow } from '../db/schema.js';
import {
  DIRECTORY_CLIENT,
  type DirectoryClient,
  type DirectoryStatus,
} from '../integration/directory-client.js';
import type {
  CreateUserDto,
  ListUsersQuery,
  UpdateUserDto,
} from './users.dto.js';

/**
 * RF-06: users of the platform. Entra ID authenticates and its App Roles authorize; this
 * table keeps who they are inside the domain (author of tickets and work logs, assignable
 * technicians) and the logical deactivation, which keeps their authorship.
 *
 * A user appears here when an admin registers their e-mail, or the first time they use the
 * API (just in time, with the role of their token). A deactivated user gets 403.
 *
 * With the directory integration on, registering a user also invites the e-mail to the
 * tenant and assigns the App Role, a role change moves the App Role and a deactivation
 * removes it (Entra ID then refuses their sign-in), so the admin manages access from the
 * platform. Entra ID is updated first: if it fails, nothing is saved. ActiveUserGuard
 * rejects a deactivated user on every endpoint at once, before their token expires.
 */
@Injectable()
export class UsersService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(DIRECTORY_CLIENT) private readonly directory: DirectoryClient,
  ) {}

  /** The domain user behind the caller; creates or links it on the first call. */
  async current(actor: Actor): Promise<UserRow> {
    const [byOid] = await this.db
      .select()
      .from(users)
      .where(eq(users.entraOid, actor.id));
    let user = byOid;
    if (!user) {
      const email = (actor.email ?? `${actor.id}@sin-correo.local`)
        .toLowerCase()
        .slice(0, 254);
      const [byEmail] = await this.db
        .select()
        .from(users)
        .where(eq(users.email, email));
      if (byEmail && !byEmail.entraOid) {
        [user] = await this.db
          .update(users)
          .set({ entraOid: actor.id, updatedAt: new Date() })
          .where(eq(users.id, byEmail.id))
          .returning();
      } else {
        user = await this.db.transaction(async (tx) => {
          const [created] = await tx
            .insert(users)
            .values({
              entraOid: actor.id,
              email: byEmail ? `${actor.id}@sin-correo.local` : email,
              displayName: actor.name ?? actor.email ?? actor.id,
              role: actor.role,
            })
            .onConflictDoNothing()
            .returning();
          if (!created) {
            const [again] = await tx
              .select()
              .from(users)
              .where(eq(users.entraOid, actor.id));
            return again;
          }
          await tx.insert(userHistory).values({
            userId: created.id,
            operation: 'CREATE',
            changeData: { after: created, source: 'first sign-in' },
            actorId: actor.id,
          });
          return created;
        });
      }
    }
    if (!user.isActive) {
      throw new ProblemException(
        403,
        'Tu usuario fue dado de baja en la plataforma',
      );
    }
    if (user.role !== actor.role) {
      // The token's App Role is the source of truth for authorization; keep the copy in sync.
      [user] = await this.db
        .update(users)
        .set({ role: actor.role, updatedAt: new Date() })
        .where(eq(users.id, user.id))
        .returning();
    }
    return user;
  }

  async list(query: ListUsersQuery): Promise<Page<UserRow>> {
    const filters: SQL[] = [];
    if (!query.includeInactive) filters.push(eq(users.isActive, true));
    if (query.role) filters.push(eq(users.role, query.role));
    if (query.q) {
      const term = likeTerm(query.q);
      filters.push(
        or(ilike(users.displayName, term), ilike(users.email, term))!,
      );
    }
    const where = filters.length ? and(...filters) : undefined;
    const [items, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(users)
        .where(where)
        .orderBy(users.displayName)
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(users).where(where),
    ]);
    return { items, total, limit: query.limit, offset: query.offset };
  }

  async get(id: string): Promise<UserRow> {
    const [row] = await this.db.select().from(users).where(eq(users.id, id));
    if (!row) throw new ProblemException(404, 'El usuario no existe');
    return row;
  }

  /** Active user with the given role, or 422 (used to assign tickets and plans). */
  async requireActive(id: string, role: UserRow['role']): Promise<UserRow> {
    const [row] = await this.db.select().from(users).where(eq(users.id, id));
    if (!row || !row.isActive || row.role !== role) {
      throw new ProblemException(
        422,
        role === 'TECHNICIAN'
          ? 'El técnico no existe, no está activo o no tiene el rol de técnico'
          : 'El usuario no existe o no está activo',
      );
    }
    return row;
  }

  async create(
    dto: CreateUserDto,
    actor: Actor,
    requestId: string,
  ): Promise<UserRow & { directory: DirectoryStatus }> {
    const [taken] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, dto.email));
    if (taken)
      throw new ProblemException(409, 'Ya existe un usuario con ese correo');
    const directory = await this.directory.provision(
      dto.email,
      dto.displayName,
      dto.role,
    );
    try {
      const row = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(users)
          .values({
            email: dto.email,
            displayName: dto.displayName,
            role: dto.role,
            entraOid: directory.oid,
          })
          .returning();
        await tx.insert(userHistory).values({
          userId: row.id,
          operation: 'CREATE',
          changeData: { after: row, directory: directory.status },
          actorId: actor.id,
          requestId,
        });
        return row;
      });
      return { ...row, directory: directory.status };
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ProblemException(
          409,
          'Ya existe un usuario con ese correo o esa cuenta de Entra ID',
        );
      }
      throw error;
    }
  }

  async update(
    id: string,
    dto: UpdateUserDto,
    actor: Actor,
    requestId: string,
  ) {
    const [current] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, id));
    if (!current || !current.isActive) {
      throw new ProblemException(
        404,
        'El usuario no existe o fue dado de baja',
      );
    }
    if (current.version !== dto.version) {
      throw new ProblemException(
        409,
        'Otra persona modificó este usuario',
        `La versión enviada (${dto.version}) no es la actual (${current.version}).`,
      );
    }
    if (current.role !== dto.role) {
      // The App Role is what the token carries, so it moves first.
      await this.directory.setRole(current.entraOid, current.email, dto.role);
    }
    return this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(users).where(eq(users.id, id));
      if (!before || !before.isActive) {
        throw new ProblemException(
          404,
          'El usuario no existe o fue dado de baja',
        );
      }
      const [after] = await tx
        .update(users)
        .set({
          displayName: dto.displayName,
          role: dto.role,
          version: before.version + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(users.id, id), eq(users.version, dto.version)))
        .returning();
      if (!after) {
        throw new ProblemException(
          409,
          'Otra persona modificó este usuario',
          `La versión enviada (${dto.version}) no es la actual (${before.version}).`,
        );
      }
      await tx.insert(userHistory).values({
        userId: id,
        operation: 'UPDATE',
        changeData: { before, after },
        actorId: actor.id,
        requestId,
      });
      return after;
    });
  }

  async deactivate(
    id: string,
    reason: string,
    actor: Actor,
    requestId: string,
  ) {
    const me = await this.current(actor);
    if (me.id === id) {
      throw new ProblemException(422, 'No puedes darte de baja a ti mismo');
    }
    const [target] = await this.db.select().from(users).where(eq(users.id, id));
    if (!target || !target.isActive) {
      throw new ProblemException(
        404,
        'El usuario no existe o ya fue dado de baja',
      );
    }
    // Access is cut in Entra ID first: if that fails the user stays active and nothing changes.
    const directory = await this.directory.revoke(
      target.entraOid,
      target.email,
    );
    await this.db.transaction(async (tx) => {
      const [after] = await tx
        .update(users)
        .set({
          isActive: false,
          deactivationReason: reason,
          updatedAt: new Date(),
        })
        .where(and(eq(users.id, id), eq(users.isActive, true)))
        .returning();
      if (!after)
        throw new ProblemException(
          404,
          'El usuario no existe o ya fue dado de baja',
        );
      await tx.insert(userHistory).values({
        userId: id,
        operation: 'DEACTIVATE',
        changeData: { reason, directory },
        actorId: actor.id,
        requestId,
      });
    });
  }
}
