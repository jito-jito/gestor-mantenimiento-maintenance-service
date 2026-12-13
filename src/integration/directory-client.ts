import { Injectable, Logger } from '@nestjs/common';
import { ProblemException } from '../common/problem.js';
import type { Role } from '../db/schema.js';

/**
 * What happened in Microsoft Entra ID when the platform registered a user:
 * - invited: Entra ID sent an invitation to the e-mail and the role was assigned;
 * - existing: the person was already in the tenant, only the role was assigned;
 * - disabled: no directory integration (demo mode, tests), nothing was done.
 */
export type DirectoryStatus = 'invited' | 'existing' | 'disabled';

export interface DirectoryResult {
  status: DirectoryStatus;
  /** Object id of the person in the tenant; it is the `oid` of their token. */
  oid?: string;
}

/** Microsoft Entra ID as seen from Maintenance (RF-06). */
export interface DirectoryClient {
  /** Invites the e-mail to the tenant (or finds the person) and gives them the App Role. */
  provision(
    email: string,
    displayName: string,
    role: Role,
  ): Promise<DirectoryResult>;
  /** Leaves exactly one App Role of this application on the person. */
  setRole(
    oid: string | null,
    email: string,
    role: Role,
  ): Promise<DirectoryStatus>;
  /**
   * Removes every App Role of this application from the person (deactivation). With
   * «Assignment required» on, Entra ID then refuses their sign-in and their token renewals.
   * The person stays in the tenant: other apps of the organisation are not touched.
   */
  revoke(oid: string | null, email: string): Promise<DirectoryStatus>;
}

export const DIRECTORY_CLIENT = Symbol('DIRECTORY_CLIENT');

/** Without DIRECTORY_PROVIDER=graph the platform keeps working as before. */
export class DisabledDirectoryClient implements DirectoryClient {
  async provision(): Promise<DirectoryResult> {
    return { status: 'disabled' };
  }

  async setRole(): Promise<DirectoryStatus> {
    return 'disabled';
  }

  async revoke(): Promise<DirectoryStatus> {
    return 'disabled';
  }
}

/** Test double: off unless a test turns it on; records the calls and can be told to fail. */
export class FakeDirectoryClient implements DirectoryClient {
  readonly calls: {
    op: string;
    email: string;
    role?: Role;
    oid?: string | null;
  }[] = [];
  enabled = false;
  existing = new Set<string>();
  failing = false;

  async provision(
    email: string,
    _name: string,
    role: Role,
  ): Promise<DirectoryResult> {
    if (!this.enabled) return { status: 'disabled' };
    if (this.failing) throw directoryDown();
    this.calls.push({ op: 'provision', email, role });
    const status = this.existing.has(email) ? 'existing' : 'invited';
    return { status, oid: `oid-${email}` };
  }

  async setRole(
    oid: string | null,
    email: string,
    role: Role,
  ): Promise<DirectoryStatus> {
    if (!this.enabled) return 'disabled';
    if (this.failing) throw directoryDown();
    this.calls.push({ op: 'setRole', email, role, oid });
    return 'existing';
  }

  async revoke(oid: string | null, email: string): Promise<DirectoryStatus> {
    if (!this.enabled) return 'disabled';
    if (this.failing) throw directoryDown();
    this.calls.push({ op: 'revoke', email, oid });
    return 'existing';
  }
}

function directoryDown(detail?: string): ProblemException {
  return new ProblemException(
    503,
    'No se pudo actualizar el usuario en Microsoft Entra ID',
    detail ?? 'No se guardó ningún cambio. Intenta nuevamente en unos minutos.',
  );
}

interface AppRole {
  id: string;
  value: string;
}

interface Assignment {
  id: string;
  principalId: string;
  appRoleId: string;
}

const GRAPH = 'https://graph.microsoft.com/v1.0';
/** Waits before each retry of an assignment to a just-invited guest (about 15 s in total). */
const REPLICATION_WAITS_MS = [1_000, 2_000, 3_000, 4_000, 5_000];
const NOT_YET = Symbol('not replicated yet');

/**
 * Microsoft Graph with the client credentials of a separate app registration
 * ("Gestor Mantenimiento Directorio") that holds the application permissions
 * User.Invite.All, User.Read.All, Application.Read.All and AppRoleAssignment.ReadWrite.All.
 * The secret comes from SSM Parameter Store through the instance .env, never from the repo.
 */
@Injectable()
export class GraphDirectoryClient implements DirectoryClient {
  private readonly logger = new Logger(GraphDirectoryClient.name);
  private token?: { value: string; expiresAt: number };
  private servicePrincipal?: { id: string; roles: AppRole[] };

  private readonly tenantId = required('ENTRA_TENANT_ID');
  private readonly clientId = required('DIRECTORY_CLIENT_ID');
  private readonly clientSecret = required('DIRECTORY_CLIENT_SECRET');
  /** Client id of the platform's own registration, whose App Roles are assigned. */
  private readonly appId = required('ENTRA_APP_ID');
  private readonly redirectUrl = required('INVITE_REDIRECT_URL');

  async provision(
    email: string,
    displayName: string,
    role: Role,
  ): Promise<DirectoryResult> {
    const found = await this.findUser(email);
    let oid = found;
    let status: DirectoryStatus = 'existing';
    if (!oid) {
      const invitation = await this.graph<{ invitedUser: { id: string } }>(
        'POST',
        '/invitations',
        {
          invitedUserEmailAddress: email,
          invitedUserDisplayName: displayName,
          inviteRedirectUrl: this.redirectUrl,
          sendInvitationMessage: true,
          invitedUserMessageInfo: {
            customizedMessageBody:
              'Te dieron acceso a la Plataforma de Gestión de Mantenimiento. Acepta la invitación para ingresar.',
          },
        },
      );
      oid = invitation.invitedUser.id;
      status = 'invited';
    }
    await this.assign(oid, role);
    return { status, oid };
  }

  async setRole(
    oid: string | null,
    email: string,
    role: Role,
  ): Promise<DirectoryStatus> {
    const id = oid ?? (await this.findUser(email));
    if (!id) return 'disabled';
    await this.assign(id, role);
    return 'existing';
  }

  async revoke(oid: string | null, email: string): Promise<DirectoryStatus> {
    // A user registered before the integration may have no oid yet: look them up by e-mail.
    const id = oid ?? (await this.findUser(email));
    if (!id) return 'disabled';
    const sp = await this.loadServicePrincipal();
    for (const a of await this.assignmentsOf(sp.id, id)) {
      await this.graph(
        'DELETE',
        `/servicePrincipals/${sp.id}/appRoleAssignedTo/${a.id}`,
      );
    }
    return 'existing';
  }

  /** Removes this application's other roles from the person and adds the requested one. */
  private async assign(oid: string, role: Role): Promise<void> {
    const sp = await this.loadServicePrincipal();
    const target = sp.roles.find((r) => r.value === role);
    if (!target)
      throw directoryDown(
        `El rol ${role} no existe en el registro de la aplicación.`,
      );
    const mine = await this.assignmentsOf(sp.id, oid);
    for (const a of mine.filter((a) => a.appRoleId !== target.id)) {
      await this.graph(
        'DELETE',
        `/servicePrincipals/${sp.id}/appRoleAssignedTo/${a.id}`,
      );
    }
    if (!mine.some((a) => a.appRoleId === target.id)) {
      // A guest just invited takes some seconds to replicate inside Entra ID: until then Graph
      // answers 400 "Not a valid reference update" (or 404), so the assignment is retried.
      await this.graph(
        'POST',
        `/servicePrincipals/${sp.id}/appRoleAssignedTo`,
        {
          principalId: oid,
          resourceId: sp.id,
          appRoleId: target.id,
        },
        REPLICATION_WAITS_MS,
      );
    }
  }

  /** The person's App Role assignments on this application. */
  private async assignmentsOf(
    servicePrincipalId: string,
    oid: string,
  ): Promise<Assignment[]> {
    const current = await this.graph<{ value: Assignment[] }>(
      'GET',
      `/servicePrincipals/${servicePrincipalId}/appRoleAssignedTo?$top=999`,
    );
    return current.value.filter((a) => a.principalId === oid);
  }

  /** A member or guest whose mail or user name is the e-mail. */
  private async findUser(email: string): Promise<string | undefined> {
    const value = email.replaceAll("'", "''");
    const filter = encodeURIComponent(
      `mail eq '${value}' or userPrincipalName eq '${value}'`,
    );
    const result = await this.graph<{ value: { id: string }[] }>(
      'GET',
      `/users?$filter=${filter}&$select=id`,
    );
    return result.value[0]?.id;
  }

  private async loadServicePrincipal(): Promise<{
    id: string;
    roles: AppRole[];
  }> {
    if (!this.servicePrincipal) {
      const sp = await this.graph<{ id: string; appRoles: AppRole[] }>(
        'GET',
        `/servicePrincipals(appId='${this.appId}')?$select=id,appRoles`,
      );
      this.servicePrincipal = { id: sp.id, roles: sp.appRoles };
    }
    return this.servicePrincipal;
  }

  private async graph<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    replicationWaitsMs: readonly number[] = [],
  ): Promise<T> {
    for (const wait of replicationWaitsMs) {
      const result = await this.send<T>(method, path, body, true);
      if (result !== NOT_YET) return result;
      this.logger.log(
        `Graph ${method} ${path.split('?')[0]}: principal not replicated yet, retrying in ${wait} ms`,
      );
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    return (await this.send<T>(method, path, body, false)) as T;
  }

  /** One call; with `tolerateReplication`, a "not replicated yet" answer returns NOT_YET. */
  private async send<T>(
    method: string,
    path: string,
    body: unknown,
    tolerateReplication: boolean,
  ): Promise<T | typeof NOT_YET> {
    let response: Response;
    try {
      response = await fetch(`${GRAPH}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${await this.accessToken()}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      if (error instanceof ProblemException) throw error;
      this.logger.warn(
        `Graph ${method} ${path.split('?')[0]} failed: ${String(error)}`,
      );
      throw directoryDown();
    }
    if (!response.ok) {
      const text = await response.text();
      if (
        tolerateReplication &&
        (response.status === 404 ||
          (response.status === 400 && text.includes('Not a valid reference')))
      ) {
        return NOT_YET;
      }
      this.logger.error(
        `Graph ${method} ${path.split('?')[0]} → ${response.status} ${text.slice(0, 300)}`,
      );
      throw directoryDown(
        response.status === 403
          ? 'La aplicación no tiene permisos en Microsoft Graph (falta el consentimiento del administrador).'
          : undefined,
      );
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000)
      return this.token.value;
    let response: Response;
    try {
      response = await fetch(
        `https://login.microsoftonline.com/${this.tenantId}/oauth2/v2.0/token`,
        {
          method: 'POST',
          body: new URLSearchParams({
            client_id: this.clientId,
            client_secret: this.clientSecret,
            scope: 'https://graph.microsoft.com/.default',
            grant_type: 'client_credentials',
          }),
          signal: AbortSignal.timeout(10_000),
        },
      );
    } catch (error) {
      this.logger.warn(`Entra ID token request failed: ${String(error)}`);
      throw directoryDown();
    }
    if (!response.ok) {
      this.logger.error(`Entra ID token request → ${response.status}`);
      throw directoryDown(
        'Las credenciales de la integración con Entra ID no son válidas.',
      );
    }
    const json = (await response.json()) as {
      access_token: string;
      expires_in: number;
    };
    this.token = {
      value: json.access_token,
      expiresAt: Date.now() + json.expires_in * 1000,
    };
    return this.token.value;
  }
}

function required(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is required when DIRECTORY_PROVIDER=graph`);
  return value;
}

/** DIRECTORY_PROVIDER=graph turns the integration on; anything else leaves it off. */
export function directoryClientFactory(): DirectoryClient {
  return process.env.DIRECTORY_PROVIDER === 'graph'
    ? new GraphDirectoryClient()
    : new DisabledDirectoryClient();
}
