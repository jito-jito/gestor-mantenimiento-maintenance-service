# Gestor de Mantenimiento — Maintenance Service

Incidencias, bitácoras, reportes, usuarios y mantenimiento preventivo (RF-02, RF-03, RF-04, RF-06, RF-07). NestJS 12 + Drizzle ORM sobre PostgreSQL 18. Dueño del esquema `maintenance`; puerto 3002.

## Uso

```bash
cp .env.example .env    # DATABASE_URL apunta al PostgreSQL de docker compose (repo plataforma)
npm install
npm run start:dev       # aplica las migraciones al iniciar
npm test                # unitarias
npm run test:e2e        # API completa contra PostgreSQL en memoria (PGlite), sin Docker
npm run build
```

Health checks: `GET /health/live` y `GET /health/ready` (verifica la base).

## Estado

| RF | Endpoints |
| --- | --- |
| RF-06 usuarios | `GET /v1/users/me`, `GET/POST /v1/users`, `GET/PUT/DELETE /v1/users/{id}` (DELETE = baja lógica) |
| RF-02 incidencias | `GET/POST /v1/tickets`, `GET/PUT/DELETE /v1/tickets/{id}` (DELETE = cancelación), `POST …/{id}/assign`, `…/start`, `…/submit`, `…/approve`, `…/notifications/resend`, `GET …/{id}/history` |
| RF-03 bitácoras | `GET/POST /v1/work-logs`, `GET/PUT/DELETE /v1/work-logs/{id}`, `GET …/{id}/revisions` |
| RF-07 preventivo | `GET/POST /v1/preventive-plans`, `GET/PUT/DELETE /v1/preventive-plans/{id}`, `GET /v1/preventive-executions?from&to`, `GET/PUT /v1/preventive-executions/{id}` |
| RF-04 reportes | `GET /v1/reports/summary?from&to`, `GET/POST /v1/reports`, `GET/PUT/DELETE /v1/reports/{id}`, `GET …/{id}/results` |
| Avisos pendientes | `GET /v1/notice-requests?status=`, `POST /v1/notice-requests/{id}/retry` (ADMIN) |
| Auditoría | `GET /v1/audit/tickets?entity=TICKET|WORK_LOG|PREVENTIVE|USER` (ADMIN y AUDITOR) |

- **Máquina de estados de la incidencia:** OPEN → ASSIGNED → IN_PROGRESS → PENDING_APPROVAL → CLOSED; el rechazo vuelve a IN_PROGRESS; CANCELLED desde cualquier estado no terminal. Cada transición valida estado y `version` y escribe `ticket_history` en la misma transacción.
- **Visibilidad:** el técnico ve las incidencias asignadas a él o reportadas por él (CP-07); el auditor lee todo.
- **Bitácora:** su activo sale de la incidencia o de la ejecución; si se envía un `assetId` distinto, o una incidencia y una ejecución de equipos distintos, responde 422 y no la guarda.
- **Historial de solo inserción:** `user_history`, `ticket_history`, `ticket_approvals`, `preventive_history` y `work_log_revisions` tienen un trigger que rechaza UPDATE, DELETE y TRUNCATE, aunque lo intente el propio servicio o una sesión manual. Solo una migración (DDL explícita del dueño del esquema) podría quitarlo.
- **Activo:** al crear una incidencia, bitácora o plan se valida en Asset Service (`/internal/v1/assets/{id}`, timeout 2 s, circuit breaker). Si Asset no responde: 503 y no se crea nada.
- **Avisos (arquitectura 6.4):** la solicitud se guarda en `notification_requests` con el cambio y se envía a Notification tras el commit. Si falla, un ciclo interno reintenta cada 60 s con espera de 1, 2, 4, 8 y 16 min; luego queda FAILED para reenvío manual.
- **Preventivo sin job:** las ejecuciones se crean al guardar el plan y al consultar el calendario; OVERDUE se calcula al leer. El mismo ciclo pide los avisos de «vence mañana» y «vencida», una vez por ejecución.
- **Usuarios:** un usuario se registra al primer uso (con el rol de su token) o lo registra un admin por correo; la baja es lógica y bloquea su acceso: `ActiveUserGuard` responde 403 en todos los endpoints desde la llamada siguiente, aunque su token de Entra ID siga vigente.

## Seguridad

Con `AUTH_MODE=demo` el servicio confía en los headers `X-Demo-Role` y `X-Demo-User` del ingreso de demostración. **No es seguro**: no se usa con datos reales. Con `AUTH_MODE=entra` valida el access token de Entra ID (`Authorization: Bearer`): firma con las claves del tenant, emisor (`ENTRA_TENANT_ID`), audiencia (`ENTRA_API_AUDIENCE`) y vencimiento; el rol sale del claim `roles` y el usuario de `oid`. Sin token válido responde 401.

### Usuarios conectados con Entra ID (RF-06)

Con `DIRECTORY_PROVIDER=graph`, registrar un usuario en la plataforma (`POST /v1/users`) también lo da de alta en Entra ID:

1. Busca en el tenant a alguien con ese correo. Si no existe, Entra ID le envía una **invitación por correo** (cuenta invitada; entra con su propio correo y nadie maneja contraseñas).
2. Le asigna el App Role elegido (ADMIN, TECHNICIAN o AUDITOR) en la aplicación «Gestor Mantenimiento SPA».
3. Guarda el usuario con su `entra_oid`, así queda enlazado cuando inicia sesión. La respuesta trae `directory`: `invited`, `existing` o `disabled`.

Cambiar el rol (`PUT /v1/users/:id`) mueve el App Role en Entra ID. Entra ID se actualiza primero: si no responde, la API devuelve 503 y no guarda nada. La baja (`DELETE`) le quita todos los App Roles de esta aplicación en Entra ID (con «Asignación requerida», ya no puede iniciar sesión ni renovar su token); también va primero y, si Entra ID no responde, el usuario sigue activo. Un usuario creado antes de la integración se busca por correo.

**Consistencia entre Entra ID y la base (H03).** Microsoft Graph y PostgreSQL no comparten una transacción, así que el servicio ordena los pasos para que una falla deje un estado conocido:

- **Alta:** primero Entra ID (invitación y rol) y después la fila en la base. Si Entra ID falla, 503 y no se guarda nada. Si la base fallara justo después, la persona queda invitada y con rol, pero sin fila: al volver a crearla, Graph la encuentra (`existing`) y no la invita de nuevo, y si inicia sesión antes, la API la registra con el rol de su token.
- **Cambio de rol:** primero Entra ID, después la base. Si la base fallara después, Entra ID ya tiene el rol nuevo; como el rol del token es el que autoriza y en cada ingreso se copia a la base (`UsersService.current`), la base se pone al día en el siguiente uso de esa persona.
- **Baja:** primero se quita el rol en Entra ID, después la base. Si la base fallara después, la persona ya no puede entrar y la baja se reintenta desde la pantalla; mientras tanto el usuario figura activo pero sin acceso.
- **Cuándo rige un cambio:** el rol nuevo o la baja aplican en Entra ID de inmediato, pero el token que la persona ya tiene dura hasta una hora. Maintenance corta a un usuario dado de baja en la llamada siguiente; Asset y Notification lo cortan cuando su token vence.

No se agregó una cola de compensación: el orden elegido nunca deja a alguien con más acceso del que la plataforma registra, y los casos de diferencia se corrigen solos o con un reintento.

Usa un registro aparte, «Gestor Mantenimiento Directorio», con credenciales de cliente y los permisos de aplicación de Microsoft Graph `User.Invite.All`, `User.Read.All`, `Application.Read.All` y `AppRoleAssignment.ReadWrite.All` (con consentimiento del administrador). El secreto va en SSM Parameter Store, nunca en el repo. Sin la variable, el servicio funciona como antes.

## Requisitos

Node.js 24 o superior con **npm 11** (con npm 10 la instalación falla por las dependencias de Vite 8).

Entorno completo, documentos y decisiones del proyecto: repo `plataforma`. Reglas de código para agentes: `CLAUDE.md`.
