import "reflect-metadata";
import { AppFactory } from "@nathapp/nestjs-app";
import { Logger } from "@nathapp/nestjs-logging";
import { AppModule } from "./app.module";
import { refuseForeignHost } from "./config/host-guard";
import { BACKUP_MEDIA_TYPE } from "./modules/backup/backup-media-type";
import { refuseBackupMediaType, refuseBackupOrigin } from "./modules/backup/backup-origin";

const MEDIA_WIRE_LIMIT = 16777216;
/** Six mebibytes: a 4 MiB recording as canonical base64 plus its JSON envelope. */
const NARRATION_FINISH_WIRE_LIMIT = 6291456;
/** Ninety mebibytes: a 64 MiB MP4 and 64 KiB captions as canonical base64 JSON. */
const PREVIEW_FINISH_WIRE_LIMIT = 94371840;
/** Sixteen mebibytes: a 10 MiB clip as canonical base64 plus its JSON envelope. */
const MOTION_FINISH_WIRE_LIMIT = 16777216;

/** The one route of each kind that may carry a wire body over the default limit. */
const WIRE_LIMITS: Readonly<Record<string, number>> = {
  // One 1 MiB video chunk expands to ~1.34 MiB in the JSON envelope.
  "/social/upload": 2 * 1024 * 1024,
  "/social/archive": 16 * 1024 * 1024,
  // The media import POST may carry a 16 MiB JSON wire body.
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
  "/studio-jobs/finish": PREVIEW_FINISH_WIRE_LIMIT,
};

export async function createApp() {
  const app = await AppFactory.createFastifyApp(AppModule.register(), {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  const fastify = app.getHttpAdapter().getInstance();
  // First of all hooks: nothing answers a request that names another host.
  refuseForeignHost(fastify);
  // A browser origin is refused on the backup routes before Fastify parses
  // the content type or the body, so no 415 or 400 can answer in its place.
  refuseBackupOrigin(fastify);
  // A restore of any other media type is refused just as early, so a body
  // Fastify would refuse as malformed JSON (400) or as too large (413)
  // answers 415 in its place.
  refuseBackupMediaType(fastify);
  fastify.addHook("onRoute", (route: { method: string | string[]; url: string; bodyLimit?: number }) => {
    if (route.method !== "POST") return;
    const limit = WIRE_LIMITS[route.url];
    if (limit !== undefined) route.bodyLimit = limit;
  });
  // A backup archive reaches its controller as the request's own stream: the
  // route pipes it and never collects it, so no body limit applies. WIRE_LIMITS
  // stays the table of JSON bodies it is.
  fastify.addContentTypeParser(
    BACKUP_MEDIA_TYPE,
    (_request: unknown, payload: unknown, done: (error: null, body: unknown) => void) => {
      done(null, payload);
    },
  );
  app
    .useAppGlobalPrefix()
    .configureTrustProxy({ enabled: false })
    .useAppGlobalPipes()
    .useAppGlobalFilters();
  await app.useServerSecurityConfig();
  await app.ready();
  return app;
}
