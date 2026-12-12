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
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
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
 * AUTH_MODE=entra validates the Bearer access token issued by Microsoft Entra ID: signature
 * (tenant keys), issuer (our tenant only), audience (this API) and expiry. The role comes from
 * the `roles` claim (App Roles) and the user id from `oid`.
 * AUTH_MODE=demo trusts the X-Demo-Role and X-Demo-User headers sent by the frontend's demo
 * login. It is NOT secure and must not be used with real data.
 * Any other value fails closed (401).
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) {
      return true;
    }
    const req = context
      .switchToHttp()
      .getRequest<Request & { actor?: Actor }>();
    const actor = await resolveActor(req);
    if (!actor) {
      throw new ProblemException(
        401,
        'No autenticado',
        'Falta la identidad del usuario o el token no es válido',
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

async function resolveActor(req: Request): Promise<Actor | null> {
  const mode = process.env.AUTH_MODE ?? 'demo';
  if (mode === 'entra') {
    return actorFromEntraToken(req.header('Authorization'));
  }
  if (mode !== 'demo') {
    return null;
  }
  const role = req.header('X-Demo-Role') as Role | undefined;
  const id = req.header('X-Demo-User');
  if (!role || !ROLES.includes(role) || !id) {
    return null;
  }
  return { id: id.slice(0, 100), role };
}

let entraKeys: JWTVerifyGetKey | undefined;

/** Replaces the tenant's signing keys (tests use a local key set). */
export function setEntraKeysForTesting(keys: JWTVerifyGetKey | undefined) {
  entraKeys = keys;
}

/**
 * Validates an Entra ID access token. Accepts v1 and v2 tokens of our tenant
 * (ENTRA_TENANT_ID) for this API (ENTRA_API_AUDIENCE, e.g. api://<client id>, or the client id).
 * A user with several App Roles gets the most privileged one.
 */
async function actorFromEntraToken(
  authorization: string | undefined,
): Promise<Actor | null> {
  const tenantId = process.env.ENTRA_TENANT_ID;
  const audience = process.env.ENTRA_API_AUDIENCE;
  const token = /^Bearer (.+)$/i.exec(authorization ?? '')?.[1];
  if (!tenantId || !audience || !token) {
    return null;
  }
  entraKeys ??= createRemoteJWKSet(
    new URL(
      `https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`,
    ),
  );
  try {
    const { payload } = await jwtVerify(token, entraKeys, {
      issuer: [
        `https://login.microsoftonline.com/${tenantId}/v2.0`,
        `https://sts.windows.net/${tenantId}/`,
      ],
      audience: audience.split(',').map((a) => a.trim()),
      clockTolerance: 60,
    });
    const roles = Array.isArray(payload.roles) ? payload.roles : [];
    const role = ROLES.find((r) => roles.includes(r));
    const id = typeof payload.oid === 'string' ? payload.oid : payload.sub;
    if (!role || !id || payload.tid !== tenantId) {
      return null;
    }
    return { id, role };
  } catch {
    return null;
  }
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
