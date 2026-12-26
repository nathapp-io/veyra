import { Controller, Get, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { LoggingModule } from "@nathapp/nestjs-logging";
import { EventBusModule } from "@nathapp/nestjs-event-bus";
import { JsonResponse } from "@nathapp/nestjs-common";
import security from "./config/security";
import { TopicsModule } from "./modules/topics/topics.module";
import { AiController } from "./modules/ai/ai.controller";
import { AiService } from "./modules/ai/ai.service";
import { StudioPrepareService, loadStudioPrepareOptions } from "./modules/topics/studio-prepare";
import { TOPIC_STORE, type TopicStore } from "./modules/topics/topic-store";

@Controller()
class StatusController {
  @Get("liveness") live() {
    return JsonResponse.Ok({ status: "ok" });
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [security] }),
    LoggingModule.register({
      type: "pino",
      level: "info",
      console: { enabled: true, json: true, prettyPrint: false },
      autoLogging: { enabled: false, request: false, response: false },
    }),
    EventBusModule.register({ enableBridge: false }),
  ],
  controllers: [StatusController, AiController],
  providers: [AiService, {
    provide: StudioPrepareService,
    inject: [AiService, TOPIC_STORE],
    useFactory: (ai: AiService, store: TopicStore) => new StudioPrepareService(ai, store, loadStudioPrepareOptions()),
  }],
})
export class AppModule {
  static register() {
    return { module: AppModule, imports: [TopicsModule.register()] };
  }
}
