import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { AuthService } from './auth/auth.service';
import { jwtRefreshSecret, jwtSecret } from './common/secrets';
import { resolveWorkerMode } from './common/worker-mode';
import { bootstrapWorker } from './worker';

async function bootstrap() {
  const workerMode = resolveWorkerMode();
  if (workerMode === 'worker') {
    await bootstrapWorker();
    return;
  }

  // Fail fast with a clear message before any DI wiring or port binding.
  jwtSecret();
  jwtRefreshSecret();

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // PRD-401: App-level HTTP security headers (defense-in-depth even without Caddy/Nginx)
  // and graceful shutdown hooks for zero-drop SIGTERM draining during upgrades.
  app.disable('x-powered-by');
  app.use((req: any, res: any, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), serial=(self), geolocation=()');
    if (req.secure || req.headers?.['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });
  app.enableShutdownHooks();
  // Allow up to 2MB base64-encoded shipping labels (~2.7MB JSON payload) while bounding DoS surface.
  // Also preserve rawBody buffer for external HMAC-SHA256 webhook verification (e.g. Shopify).
  app.useBodyParser('json', {
    limit: '4mb',
    verify: (req: any, _res: unknown, buf: Buffer) => {
      req.rawBody = buf;
    },
  });

  // Behind Nginx / Caddy / Cloudflare Tunnel (docker-compose.prod.yml), Express must
  // trust the reverse proxy hop so ThrottlerGuard keys by real client IP instead of
  // sharing one 100 req/min bucket across all users behind the Nginx container IP.
  const trustProxyRaw = process.env.TRUST_PROXY?.trim();
  const trustProxyValue =
    trustProxyRaw === undefined || trustProxyRaw === ''
      ? 1
      : trustProxyRaw === 'false' || trustProxyRaw === '0'
        ? false
        : /^\d+$/.test(trustProxyRaw)
          ? Number(trustProxyRaw)
          : trustProxyRaw;
  app.getHttpAdapter().getInstance().set('trust proxy', trustProxyValue);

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
    exposedHeaders: ['Content-Disposition', 'Content-Type', 'X-Request-Id'],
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

  // Initialize the first SUPER_ADMIN from BOOTSTRAP_ADMIN_EMAIL / PASSWORD if the DB has none.
  await app.get(AuthService).ensureBootstrapAdmin();

  // Bind to loopback unless explicitly told otherwise. Nest's default is every
  // interface, which on a publicly-addressed host exposes the API (and the
  // commercial rate cards behind it) to the network. Serving other machines is a
  // deliberate act: set HOST=0.0.0.0 and put TLS/authz at the edge.
  const host = process.env.HOST ?? '127.0.0.1';
  await app.listen(Number(process.env.PORT ?? 3001), host);
  console.log(`WMS API listening on http://${host}:${process.env.PORT ?? 3001}/api/v1 (WORKER_MODE=${workerMode})`);
  // S3-T1: Daily storage.snapshot is now orchestrated by ScheduledJobsService under Postgres JobLock.
}

void bootstrap();