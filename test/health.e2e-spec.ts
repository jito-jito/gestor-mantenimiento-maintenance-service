import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import {
  DATABASE,
  MIGRATION_CONFIG,
  PG_POOL,
} from '../src/db/database.module.js';
import * as schema from '../src/db/schema.js';

describe('maintenance-service (e2e, PostgreSQL in memory)', () => {
  let app: INestApplication<App>;
  let client: PGlite;

  beforeEach(async () => {
    client = new PGlite();
    const db = drizzle(client, { schema });
    await migrate(db, MIGRATION_CONFIG);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PG_POOL)
      .useValue({ end: async () => undefined })
      .overrideProvider(DATABASE)
      .useValue(db)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    await client.close();
  });

  it('applies its migrations and reports the database as up', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
    const ready = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200);
    expect(ready.body).toMatchObject({
      service: 'maintenance-service',
      database: 'up',
    });
  });

  it('answers unknown routes with problem+json', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/anything')
      .expect(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });
});
