import {
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { and, eq, isNull, or } from 'drizzle-orm';
import type { Request } from 'express';
import { ProblemException } from '../common/problem.js';
import type { Actor } from '../common/request-context.js';
import { DATABASE, type Database } from '../db/database.module.js';
import { users } from '../db/schema.js';

/**
 * Runs after RolesGuard on every user call: a user deactivated in the platform (RF-06) gets
 * 403 on every endpoint, not only on /users/me, even while their Entra ID token is still valid.
 * The user is found by token oid or, if never linked yet, by e-mail. Someone not registered
 * yet passes: UsersService.current registers them on first use.
 */
@Injectable()
export class ActiveUserGuard implements CanActivate {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { actor } = context
      .switchToHttp()
      .getRequest<Request & { actor?: Actor }>();
    if (!actor) return true; // public, health or service-to-service route
    const email = actor.email?.toLowerCase();
    const [row] = await this.db
      .select({ isActive: users.isActive })
      .from(users)
      .where(
        or(
          eq(users.entraOid, actor.id),
          email
            ? and(isNull(users.entraOid), eq(users.email, email))
            : undefined,
        ),
      )
      .limit(1);
    if (row && !row.isActive) {
      throw new ProblemException(
        403,
        'Tu usuario fue dado de baja en la plataforma',
      );
    }
    return true;
  }
}
