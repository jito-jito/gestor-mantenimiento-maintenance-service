import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import {
  DATABASE,
  MIGRATION_CONFIG,
  PG_POOL,
} from '../src/db/database.module.js';
import * as schema from '../src/db/schema.js';
import {
  ASSET_CLIENT,
  FakeAssetClient,
} from '../src/integration/asset-client.js';
import {
  DIRECTORY_CLIENT,
  FakeDirectoryClient,
} from '../src/integration/directory-client.js';
import {
  FakeNotificationClient,
  NOTIFICATION_CLIENT,
} from '../src/integration/notification-client.js';

export const ADMIN = {
  'X-Demo-Role': 'ADMIN',
  'X-Demo-User': 'admin-1',
  'X-Demo-Name': 'Ana Admin',
  'X-Demo-Email': 'ana@planta.cl',
};
export const TECH = {
  'X-Demo-Role': 'TECHNICIAN',
  'X-Demo-User': 'tech-1',
  'X-Demo-Name': 'Luis Técnico',
  'X-Demo-Email': 'luis@planta.cl',
};
export const TECH2 = {
  'X-Demo-Role': 'TECHNICIAN',
  'X-Demo-User': 'tech-2',
  'X-Demo-Name': 'Pedro Técnico',
  'X-Demo-Email': 'pedro@planta.cl',
};
export const AUDITOR = {
  'X-Demo-Role': 'AUDITOR',
  'X-Demo-User': 'auditor-1',
  'X-Demo-Name': 'Carla Auditora',
  'X-Demo-Email': 'carla@planta.cl',
};

/** The whole service on an in-memory PostgreSQL (PGlite) with the real migrations. */
export async function startTestApp(): Promise<{
  app: INestApplication<App>;
  assets: FakeAssetClient;
  notifications: FakeNotificationClient;
  directory: FakeDirectoryClient;
  db: ReturnType<typeof drizzle<typeof schema>>;
  close: () => Promise<void>;
}> {
  process.env.NOTICE_LOOP = 'false';
  const assets = new FakeAssetClient();
  const notifications = new FakeNotificationClient();
  const directory = new FakeDirectoryClient();
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, MIGRATION_CONFIG);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PG_POOL)
    .useValue({ end: async () => undefined })
    .overrideProvider(DATABASE)
    .useValue(db)
    .overrideProvider(ASSET_CLIENT)
    .useValue(assets)
    .overrideProvider(NOTIFICATION_CLIENT)
    .useValue(notifications)
    .overrideProvider(DIRECTORY_CLIENT)
    .useValue(directory)
    .compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  await app.init();
  return {
    app,
    assets,
    notifications,
    directory,
    db,
    close: async () => {
      await app.close();
      await client.close();
    },
  };
}
