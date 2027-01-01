import { SyncController } from "./modules/social/sync.controller";
import { ArchiveController } from "./modules/social/archive.controller";
import { DispatchController } from "./modules/social/dispatch";
import { GrantsController } from "./modules/social/grants";
import { SocialController } from "./modules/social/social.controller";
import { Controller, Get, Logger, Module } from "@nestjs/common";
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
import { StudioRunner } from "./modules/topics/studio-runner";
import { StudioChanges } from "./modules/topics/studio-changes";
import { AutomationController } from "./modules/automation/automation.controller";
import { AutomationService, standingOf } from "./modules/automation/automation.service";
import { NoticesController } from "./modules/notices/notices.controller";
import { NoticesService } from "./modules/notices/notices.service";
import { RemindersController } from "./modules/reminders/reminders.controller";
import { RemindersService } from "./modules/reminders/reminders.service";
import { PlannerStorage } from "./modules/social/storage";
import { malformed, telegramClient } from "./modules/notices/telegram-client";
import { StudioReview } from "./modules/topics/studio-review";
import { StudioPackageService } from "./modules/topics/studio-package";
import { StudioController } from "./modules/topics/studio.controller";
import { StudioJobsController } from "./modules/topics/studio-jobs.controller";
import { createStudioCompletion } from "./modules/ai/studio-writing";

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
  controllers: [AutomationController, NoticesController, RemindersController, ArchiveController, SyncController, DispatchController, GrantsController, SocialController, StatusController, AiController, StudioController, StudioJobsController],
  providers: [AiService, {
    provide: StudioReview, inject: [TOPIC_STORE], useFactory: (store: TopicStore) => new StudioReview(store),
  }, {
    provide: StudioPackageService, inject: [TOPIC_STORE], useFactory: (store: TopicStore) => new StudioPackageService(store),
  }, {
    provide: StudioChanges,
    inject: [TOPIC_STORE, StudioPrepareService],
    useFactory: (store: TopicStore, prepare: StudioPrepareService) => new StudioChanges(store, prepare),
  }, {
    provide: StudioRunner,
    inject: [AiService, TOPIC_STORE],
    useFactory: (ai: AiService, store: TopicStore) => new StudioRunner(store, { complete: createStudioCompletion(ai), standing: run => standingOf(store, ai, run, Date.now()) }),
  }, {
    provide: StudioPrepareService,
    inject: [AiService, TOPIC_STORE, StudioRunner],
    useFactory: (ai: AiService, store: TopicStore, runner: StudioRunner) => new StudioPrepareService(ai, store,
      { ...loadStudioPrepareOptions(), workerHeartbeat: runner.workerHeartbeatAt }),
  }, {
    provide: AutomationService,
    inject: [AiService, TOPIC_STORE, StudioPrepareService],
    useFactory: (ai: AiService, store: TopicStore, prepare: StudioPrepareService) => new AutomationService(store, ai, prepare),
  }, {
    provide: RemindersService,
    inject: [AiService, TOPIC_STORE],
    useFactory: (ai: AiService, store: TopicStore) => {
      const board = new PlannerStorage(process.env.VEYRA_DATABASE_URL);
      return new RemindersService(store, board, ai, { complete: createStudioCompletion(ai), enabled: board.durable && !!process.env.VEYRA_SOCIAL_OWNER_KEY });
    },
  }, {
    provide: NoticesService,
    inject: [AiService, TOPIC_STORE, RemindersService],
    useFactory: (ai: AiService, store: TopicStore, reminders: RemindersService) => {
      for (const name of malformed(process.env)) new Logger(NoticesService.name).warn(`${name} is not usable; Telegram notices stay off`);
      return new NoticesService(store, ai, telegramClient(process.env), { social: () => reminders.notices() });
    },
  }],
})
export class AppModule {
  static register() {
    return { module: AppModule, imports: [TopicsModule.register()] };
  }
}
