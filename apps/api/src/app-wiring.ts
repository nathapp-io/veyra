import "reflect-metadata";
import { AppFactory } from "@nathapp/nestjs-app";
import { Logger } from "@nathapp/nestjs-logging";
import { AppModule } from "./app.module";

export async function createApp() {
  const app = await AppFactory.createFastifyApp(AppModule.register(), {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  app
    .useAppGlobalPrefix()
    .configureTrustProxy({ enabled: false })
    .useAppGlobalPipes()
    .useAppGlobalFilters();
  await app.useServerSecurityConfig();
  await app.ready();
  return app;
}
