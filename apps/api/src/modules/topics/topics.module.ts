import { BrandsController } from "../brands/brands.controller";
import { Module } from "@nestjs/common";
import { TopicsController } from "./topics.controller";
import { RenderWorkerController } from "./render-worker.controller";
import { NarrationController, NarrationJobsController } from "./narration.controller";
import { PreviewController, PreviewJobsController } from "./preview.controller";
import { MotionController, MotionJobsController } from "./motion.controller";
import { BackupController } from "../backup/backup.controller";
import { TopicsService } from "./topics.service";
import topicsConfig from "../../config/topics";
import { TopicStorageModule } from "./topic-storage.module";

@Module({
  controllers: [TopicsController, BrandsController, RenderWorkerController, NarrationController, NarrationJobsController, PreviewController, PreviewJobsController, MotionController, MotionJobsController, BackupController],
  providers: [TopicsService],
  exports: [TopicsService, TopicStorageModule],
})
export class TopicsModule {
  static register() {
    return {
      module: TopicsModule,
      imports: [TopicStorageModule.register(topicsConfig())],
    };
  }
}
