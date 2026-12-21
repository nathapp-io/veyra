import { createApp } from "./app-wiring";
async function bootstrap() {
  const app = await createApp();
  app.enableShutdownHooks();
  await app.start(8080, "127.0.0.1");
}
void bootstrap();
