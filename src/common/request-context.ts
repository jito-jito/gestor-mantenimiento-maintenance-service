import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NestMiddleware,
  SetMetadata,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { ProblemException } from './problem.js';

export type Role = 'ADMIN' | 'TECHNICIAN' | 'AUDITOR';
const ROLES: Role[] = ['ADMIN', 'TECHNICIAN', 'AUDITOR'];

export interface Actor {
  id: string;
  role: Role;
}

/** Keeps the caller's X-Request-Id (or creates one) and returns it in the response. */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.header('X-Request-Id');
    const requestId =
      incoming && incoming.length <= 100 ? incoming : randomUUID();
    res.setHeader('X-Request-Id', requestId);
    next();
  }
}

export const ROLES_KEY = 'roles';
/** Roles allowed to call the handler. Handlers without @Roles are denied (deny by default). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
export const PUBLIC_KEY = 'public';
export const Public = () => SetMetadata(PUBLIC_KEY, true);

/**
 * Resolves the caller and applies role-based access.
 *
 * AUTH_MODE=demo (default until the Entra ID tenant exists) trusts the X-Demo-Role and
 * X-Demo-User headers sent by the frontend's demo login. It is NOT secure and must not
 * be used with real data. AUTH_MODE=entra will validate the Entra ID JWT instead (pending).
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) {
      return true;
    }
    const req = context
      .switchToHttp()
      .getRequest<Request & { actor?: Actor }>();
    const actor = resolveActor(req);
    if (!actor) {
      throw new ProblemException(
        401,
        'No autenticado',
        'Falta la identidad del usuario',
      );
    }
    req.actor = actor;
    const allowed =
      this.reflector.getAllAndOverride<Role[] | undefined>(
        ROLES_KEY,
        targets,
      ) ?? [];
    if (!allowed.includes(actor.role)) {
      throw new ProblemException(403, 'No tienes permiso para esta acción');
    }
    return true;
  }
}

function resolveActor(req: Request): Actor | null {
  const mode = process.env.AUTH_MODE ?? 'demo';
  if (mode !== 'demo') {
    // Entra ID validation is not implemented yet: fail closed.
    return null;
  }
  const role = req.header('X-Demo-Role') as Role | undefined;
  const id = req.header('X-Demo-User');
  if (!role || !ROLES.includes(role) || !id) {
    return null;
  }
  return { id: id.slice(0, 100), role };
}

export const CurrentActor = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Actor => {
    return ctx.switchToHttp().getRequest<Request & { actor: Actor }>().actor;
  },
);

export const RequestId = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string => {
    return String(
      ctx.switchToHttp().getResponse<Response>().getHeader('X-Request-Id') ??
        '',
    );
  },
);
