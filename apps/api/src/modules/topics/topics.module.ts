import { Module } from "@nestjs/common";
import { TopicsController } from "./topics.controller";
import { TopicsService } from "./topics.service";
import { TopicStoreProvider } from "./topic-store.provider";

@Module({
  controllers: [TopicsController],
  providers: [TopicsService, TopicStoreProvider],
})
export class TopicsModule {}
