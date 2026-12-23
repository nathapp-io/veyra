import { Module } from "@nestjs/common";
import { TopicsController } from "./topics.controller";
import { RenderWorkerController } from "./render-worker.controller";
import { TopicsService } from "./topics.service";
import topicsConfig from "../../config/topics";
import { TopicStorageModule } from "./topic-storage.module";

@Module({
  controllers: [TopicsController, RenderWorkerController],
  providers: [TopicsService],
  exports: [TopicsService],
})
export class TopicsModule {
  static register() {
    return {
      module: TopicsModule,
      imports: [TopicStorageModule.register(topicsConfig())],
    };
  }
}
