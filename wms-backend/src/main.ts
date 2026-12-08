import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { jwtRefreshSecret, jwtSecret } from './common/secrets';
import { StorageSnapshotService } from './storage/storage-snapshot.service';

async function bootstrap() {
  // Fail fast with a clear message before any DI wiring or port binding.
  jwtSecret();
  jwtRefreshSecret();

  const app = await NestFactory.create(AppModule);

  app.setGlobalPrefix('api/v1');

  // Allowed browser origins. The API binds to localhost by default (see below),
  // so these only matter when the frontend is served from a different origin.
  // EXTRA_CORS_ORIGINS (comma-separated) extends the list for non-local deployments.
  const corsOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173'];
  if (process.env.EXTRA_CORS_ORIGINS) {
    corsOrigins.push(
      ...process.env.EXTRA_CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    );
  }
  app.enableCors({
    origin: corsOrigins,
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: false,
    }),
  );

  if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_SWAGGER === 'true') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('WMS Backend API')
      .setDescription('WMS 后端接口文档')
      .setVersion('1.0.0')
      .addBearerAuth()
      .addApiKey({ type: 'apiKey', name: 'X-API-Key', in: 'header', description: '机器身份 API Key' }, 'api-key')
      .build();

    const doc = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, doc);
  }

  // Bind to loopback unless explicitly told otherwise. Nest's default is every
  // interface, which on a publicly-addressed host exposes the API (and the
  // commercial rate cards behind it) to the network. Serving other machines is a
  // deliberate act: set HOST=0.0.0.0 and put TLS/authz at the edge.
  const host = process.env.HOST ?? '127.0.0.1';
  await app.listen(Number(process.env.PORT ?? 3001), host);
  console.log(`WMS API listening on http://${host}:${process.env.PORT ?? 3001}/api/v1`);

  // Storage billing needs one stock snapshot per day; SNAPSHOT_JOB=off disables it.
  if (process.env.SNAPSHOT_JOB !== 'off') app.get(StorageSnapshotService).startSchedule();
}

void bootstrap();