# Gestor de Mantenimiento — Maintenance Service

Microservicio de la plataforma de gestión de mantenimiento de maquinaria industrial (TSY2201, Grupo 17). Cubre RF-02 incidencias, RF-03 bitácoras, RF-04 reportes, RF-06 usuarios y RF-07 mantenimiento preventivo. Es dueño del esquema `maintenance` de PostgreSQL y escucha en el puerto 3002.

**Este repo es solo este servicio.** No se importa código de los otros servicios ni del frontend: lo común (filtro de errores, guard de roles, módulo de base de datos) se mantiene igual en cada servicio. Fuentes de verdad, entorno local completo y decisiones abiertas: repo `plataforma`.

| Repositorio | Qué es |
| --- | --- |
| [gestor-mantenimiento-frontend](https://github.com/jito-jito/gestor-mantenimiento-frontend) | SPA Angular 22, contenedor Nginx |
| [gestor-mantenimiento-asset-service](https://github.com/jito-jito/gestor-mantenimiento-asset-service) | RF-01, RF-08, RF-09, RF-10 · esquema `assets` · puerto 3001 |
| [gestor-mantenimiento-maintenance-service](https://github.com/jito-jito/gestor-mantenimiento-maintenance-service) | RF-02, RF-03, RF-04, RF-06, RF-07 · esquema `maintenance` · puerto 3002 |
| [gestor-mantenimiento-notification-service](https://github.com/jito-jito/gestor-mantenimiento-notification-service) | RF-05 · esquema `notifications` · puerto 3003 |
| [gestor-mantenimiento-plataforma](https://github.com/jito-jito/gestor-mantenimiento-plataforma) | docker-compose, PostgreSQL local, documentos del curso y decisiones de arquitectura |

Los repos están en GitHub con el prefijo `gestor-mantenimiento-`; en el resto de este documento se nombran sin el prefijo. Los 5 se clonan como carpetas hermanas (`gestor_mantenimiento/gestor-mantenimiento-<repo>`). Un cambio de contrato de la API se hace en el servicio dueño y en `frontend` en commits enlazados (mismo mensaje y referencia al issue de Jira).

## Dominio en breve

- **Roles** (App Roles de Entra ID, llegan en el claim `roles` del token): `ADMIN` (administrador de planta), `TECHNICIAN` (técnico) y `AUDITOR` (solo lectura de auditoría y reportes).
- **Requisitos funcionales**: RF-01 activos, RF-02 incidencias (tickets), RF-03 bitácoras, RF-04 reportes y métricas, RF-05 avisos por correo, RF-06 usuarios, RF-07 mantenimiento preventivo, RF-08 repuestos, RF-09 documentación técnica y RF-10 sitios.
- **Incidencia = ticket.** Prioridad `NORMAL | URGENT | EMERGENCY`. Estados: Abierta → Asignada → En curso → Por aprobar → Cerrada, más Cancelada. El rechazo del cierre vuelve a En curso. Cerrada y Cancelada son terminales.
- **Ejecución preventiva**: `PLANNED | IN_PROGRESS | DONE | OVERDUE | CANCELLED`.
- **Entrega de avisos**: `pending | sent | failed | uncertain`, con reenvío manual.
- **Bajas lógicas** en todo: ningún «Eliminar» de la UI borra datos. Se muestra «Dar de baja», «Cancelar» o «Anular», con motivo.
- **Métricas RF-04**: tiempo de respuesta = desde la creación hasta el primer paso a En curso; tiempo de reparación = desde En curso hasta el cierre aprobado.

## Arquitectura del servicio

NestJS 12 (ESM, TypeScript `strict`) con Drizzle ORM 0.45 sobre PostgreSQL 18. Los tres servicios siguen la misma estructura; cada uno es dueño de un esquema y nunca lee el de otro: las referencias entre servicios son ids lógicos y se validan por REST (`/internal/v1/...`, no publicados en APIM).

Estructura (igual en los tres servicios; `asset-service` es la referencia más completa):

```
<nombre>-service/
  src/
    common/        # problem.ts (filtro RFC 9457), request-context.ts (X-Request-Id, RolesGuard, @Roles, @Public)
    db/            # schema.ts (tablas Drizzle del esquema propio), database.module.ts (pool, migraciones al iniciar)
    health/        # /health/live y /health/ready para Container Apps
    <recurso>/     # controller, service y dto por recurso
  drizzle/         # migraciones SQL generadas (no se editan a mano)
  test/            # e2e con Supertest contra PGlite (PostgreSQL en memoria)
```

Reglas:

- **Deny by default:** todo handler declara `@Roles(...)` según la matriz de la sección 4.3 de la arquitectura, o `@Public()` (solo health). Sin decorador, el `RolesGuard` responde 403.
- Cada cambio de un recurso y su fila de historial (`*_history`) se escriben en la misma transacción. El historial es append-only: el código nunca lo actualiza ni lo borra, y la base lo impone: la migración `append_only_history` pone triggers que rechazan UPDATE, DELETE y TRUNCATE en `user_history`, `ticket_history`, `ticket_approvals`, `preventive_history` y `work_log_revisions`. Una corrección de historial no se hace a mano: se agrega una fila nueva.
- Bajas lógicas (`is_active` + motivo) en vez de `DELETE` físico. `DELETE` en la API significa baja, cancelación o anulación.
- Concurrencia optimista: los `PUT` reciben `version` y actualizan con `WHERE version = ?`. Si no hay fila afectada, 409.
- Errores con `ProblemException(status, título en español, detalle)`. El filtro global agrega `requestId` e `instance`.
- Validación con `class-validator` en DTOs. El `ValidationPipe` global usa `whitelist` y `forbidNonWhitelisted`.
- Migraciones: se cambia `src/db/schema.ts` y se corre `npm run db:generate`. El servicio las aplica al iniciar con su propia tabla de control (`drizzle.__migrations_<servicio>`).
- Toda funcionalidad nueva lleva pruebas e2e en `test/` contra PGlite, incluyendo los casos de permisos (403) y de error (400, 404, 409).

## Contrato de la API

- API REST pública vía APIM, con prefijo `/v1`. Rutas por servicio en la sección 7.1 de la arquitectura. Los endpoints `/internal/v1/*` son solo para otros servicios (identidad de servicio) y no se publican en APIM.
- Errores en `application/problem+json` (RFC 9457) con estos códigos: 400 datos inválidos, 401 sin identidad, 403 sin permiso, 404 no existe o no visible, 409 conflicto de versión o duplicado, 422 regla de negocio, 429 rate limit, 503 dependencia no disponible.
- Concurrencia optimista: los `PUT` reciben la `version` que editó el cliente.
- Los comandos reintentables reciben `Idempotency-Key` (pendiente de implementar en el servicio).
- Cada respuesta devuelve el `X-Request-Id` recibido, o uno nuevo, y se guarda en el historial.
- Listados paginados como `{ items, total, limit, offset }`, con `limit` máximo 100.
- Fechas en UTC (ISO 8601). La conversión a `America/Santiago` la hace el frontend.
- Un cambio de contrato se hace aquí primero y luego en `frontend`, en commits enlazados.

## Comandos

Requieren npm 11 (con npm 10 falla la instalación por las dependencias de Vite 8).

- `npm run start:dev`: con recarga en el puerto 3002. Necesita `.env` (copiar de `.env.example`) y PostgreSQL (`docker compose up -d postgres` en el repo `plataforma`)
- `npm test`: unitarias · `npm run test:e2e`: API contra PGlite, sin Docker
- `npm run lint` (oxlint) y `npm run format`
- `npm run db:generate`: nueva migración desde `src/db/schema.ts`
- `npm run build`
