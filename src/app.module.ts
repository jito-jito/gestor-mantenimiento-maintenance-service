import {
  MiddlewareConsumer,
  Module,
  NestModule,
  ValidationPipe,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { ProblemFilter } from './common/problem.js';
import { RequestIdMiddleware, RolesGuard } from './common/request-context.js';
import { ActiveUserGuard } from './users/active-user.guard.js';
import { DatabaseModule } from './db/database.module.js';
import { HealthController } from './health/health.controller.js';
import { ASSET_CLIENT, HttpAssetClient } from './integration/asset-client.js';
import {
  DIRECTORY_CLIENT,
  directoryClientFactory,
} from './integration/directory-client.js';
import {
  HttpNotificationClient,
  NOTIFICATION_CLIENT,
} from './integration/notification-client.js';
import { NoticeOutboxService } from './notices/notice-outbox.service.js';
import { NoticesController } from './notices/notices.controller.js';
import { PreventiveController } from './preventive/preventive.controller.js';
import { PreventiveService } from './preventive/preventive.service.js';
import { TicketsController } from './tickets/tickets.controller.js';
import { TicketsService } from './tickets/tickets.service.js';
import { WorkLogsController } from './work-logs/work-logs.controller.js';
import { WorkLogsService } from './work-logs/work-logs.service.js';
import { ReportsController } from './reports/reports.controller.js';
import { ReportsService } from './reports/reports.service.js';
import { AuditController } from './audit/audit.controller.js';
import { UsersController } from './users/users.controller.js';
import { UsersService } from './users/users.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [
    HealthController,
    UsersController,
    NoticesController,
    TicketsController,
    PreventiveController,
    WorkLogsController,
    ReportsController,
    AuditController,
  ],
  providers: [
    UsersService,
    NoticeOutboxService,
    TicketsService,
    PreventiveService,
    WorkLogsService,
    ReportsService,
    { provide: ASSET_CLIENT, useClass: HttpAssetClient },
    { provide: NOTIFICATION_CLIENT, useClass: HttpNotificationClient },
    { provide: DIRECTORY_CLIENT, useFactory: directoryClientFactory },
    { provide: APP_GUARD, useClass: RolesGuard },
    // After RolesGuard, which sets req.actor.
    { provide: APP_GUARD, useClass: ActiveUserGuard },
    { provide: APP_FILTER, useClass: ProblemFilter },
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*path');
  }
}
