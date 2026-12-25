import "reflect-metadata";
import { AppFactory } from "@nathapp/nestjs-app";
import { Logger } from "@nathapp/nestjs-logging";
import { AppModule } from "./app.module";

const MEDIA_WIRE_LIMIT = 16777216;
/** Six mebibytes: a 4 MiB recording as canonical base64 plus its JSON envelope. */
const NARRATION_FINISH_WIRE_LIMIT = 6291456;
/** Ninety mebibytes: a 64 MiB MP4 and 64 KiB captions as canonical base64 JSON. */
const PREVIEW_FINISH_WIRE_LIMIT = 94371840;
/** Sixteen mebibytes: a 10 MiB clip as canonical base64 plus its JSON envelope. */
const MOTION_FINISH_WIRE_LIMIT = 16777216;

/** The one route of each kind that may carry a wire body over the default limit. */
const WIRE_LIMITS: Readonly<Record<string, number>> = {
  // Only the media import POST may carry a 16 MiB JSON wire body.
  "/topics/:id/media": MEDIA_WIRE_LIMIT,
  // Only the narration finish POST may carry a 6 MiB JSON wire body: it is
  // where a worker reports a complete recording, and a recording is up to
  // 4 MiB decoded.
  "/narration-jobs/:takeId/finish": NARRATION_FINISH_WIRE_LIMIT,
  // Only the preview finish POST may carry a 90 MiB JSON wire body: it is
  // where the worker reports the preview's MP4 and captions, up to 64 MiB and
  // 64 KiB decoded.
  "/preview-jobs/:jobId/finish": PREVIEW_FINISH_WIRE_LIMIT,
  // Only the motion finish POST may carry a 16 MiB JSON wire body: it is
  // where a worker reports a clip of up to 10 MiB decoded.
  "/motion-jobs/:jobId/finish": MOTION_FINISH_WIRE_LIMIT,
};

export async function createApp() {
  const app = await AppFactory.createFastifyApp(AppModule.register(), {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  app.getHttpAdapter().getInstance().addHook("onRoute", (route: { method: string | string[]; url: string; bodyLimit?: number }) => {
    if (route.method !== "POST") return;
    const limit = WIRE_LIMITS[route.url];
    if (limit !== undefined) route.bodyLimit = limit;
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
