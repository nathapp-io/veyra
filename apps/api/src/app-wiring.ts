import "reflect-metadata";
import { AppFactory } from "@nathapp/nestjs-app";
import { Logger } from "@nathapp/nestjs-logging";
import { AppModule } from "./app.module";

const MEDIA_WIRE_LIMIT = 16777216;

export async function createApp() {
  const app = await AppFactory.createFastifyApp(AppModule.register(), {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  // Only the media import POST may carry a 16 MiB JSON wire body.
  app.getHttpAdapter().getInstance().addHook("onRoute", (route: { method: string | string[]; url: string; bodyLimit?: number }) => {
    if (route.method === "POST" && route.url === "/topics/:id/media") route.bodyLimit = MEDIA_WIRE_LIMIT;
  });
  app
    .useAppGlobalPrefix()
    .configureTrustProxy({ enabled: false })
    .useAppGlobalPipes()
    .useAppGlobalFilters();
  await app.useServerSecurityConfig();
  await app.ready();
  return app;
}
