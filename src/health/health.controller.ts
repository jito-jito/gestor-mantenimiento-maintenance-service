import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Public } from '../common/request-context.js';
import { DATABASE, type Database } from '../db/database.module.js';

/** Liveness and readiness probes for Azure Container Apps. */
@Controller('health')
@Public()
export class HealthController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get('live')
  live() {
    return { status: 'ok', service: 'maintenance-service' };
  }

  @Get('ready')
  async ready() {
    try {
      await this.db.execute(sql`select 1`);
      return { status: 'ok', service: 'maintenance-service', database: 'up' };
    } catch {
      throw new ServiceUnavailableException({
        title: 'Base de datos no disponible',
      });
    }
  }
}
