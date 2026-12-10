import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { config } from './config/env';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const requestLogger = new Logger('HTTP');

  if (config.httpRequestLogging) {
    app.use((request, response, next) => {
      const startedAt = Date.now();
      response.on('finish', () => {
        const safePath = request.path.replace(/(\/streams\/[^/]+\/media\/)[^/]+/, '$1[asset]');
        requestLogger.log(`${request.method} ${safePath} ${response.statusCode} ${Date.now() - startedAt}ms`);
      });
      next();
    });
  }

  app.setGlobalPrefix('api');
  app.enableCors({ origin: config.corsOrigins });

  await app.listen(config.port);
  requestLogger.log(`My Streamer API is running at http://localhost:${config.port}/api`);
}

void bootstrap();
