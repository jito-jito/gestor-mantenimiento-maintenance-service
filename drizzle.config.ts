import { defineConfig } from 'drizzle-kit';

// `npm run db:generate` writes a new SQL migration to ./drizzle from src/db/schema.ts.
// Migrations are applied by the service at startup (src/db/database.module.ts).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  schemaFilter: ['maintenance'],
});
