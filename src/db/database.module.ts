import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.js';

export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

/** Injection token for the Drizzle database. Tests replace it with an in-memory PGlite database. */
export const DATABASE = Symbol('DATABASE');
export const PG_POOL = Symbol('PG_POOL');

/**
 * Each service keeps its own migrations journal, so the three services can share one
 * PostgreSQL instance without mixing their migration history.
 */
export const MIGRATION_CONFIG = {
  migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
  migrationsSchema: 'drizzle',
  migrationsTable: '__migrations_maintenance_service',
};

@Injectable()
class PoolCloser implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      useFactory: () => {
        const connectionString = process.env.DATABASE_URL;
        if (!connectionString) {
          throw new Error('DATABASE_URL is required (see .env.example)');
        }
        return new Pool({
          connectionString,
          max: Number(process.env.DATABASE_POOL_MAX ?? 10),
          ssl:
            process.env.DATABASE_SSL === 'true'
              ? { rejectUnauthorized: true }
              : undefined,
        });
      },
    },
    {
      provide: DATABASE,
      inject: [PG_POOL],
      useFactory: async (pool: Pool) => {
        const db = drizzle(pool, { schema });
        if (process.env.RUN_MIGRATIONS !== 'false') {
          await migrate(db, MIGRATION_CONFIG);
          new Logger('Database').log('Migrations applied');
        }
        return db;
      },
    },
    PoolCloser,
  ],
  exports: [DATABASE],
})
export class DatabaseModule {}
