import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  if (process.env.CORS_ORIGIN) {
    app.enableCors({
      origin: process.env.CORS_ORIGIN.split(','),
      exposedHeaders: ['X-Request-Id'],
    });
  }
  await app.listen(Number(process.env.PORT ?? 3002));
}
await bootstrap();
