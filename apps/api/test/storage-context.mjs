import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";

export async function openStorage(databaseUrl, cleanup, options = {}) {
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl }, options),
    { logger: false, abortOnError: false },
  );
  cleanup.defer(() => app.close());
  return app.get(TOPIC_STORE);
}
