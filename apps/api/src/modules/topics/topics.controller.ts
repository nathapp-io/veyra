import { Body, Controller, Get, Post, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { TopicsService } from "./topics.service";
import { CreateTopicDto } from "./create-topic.dto";
import { TopicStorageUnavailableFilter } from "./topic-storage-unavailable.filter";

@Controller("topics")
@UseFilters(TopicStorageUnavailableFilter)
export class TopicsController {
  constructor(private readonly topics: TopicsService) {}

  @Get()
  async list() {
    return JsonResponse.Ok(await this.topics.list());
  }

  @Post()
  async create(@Body() input: CreateTopicDto) {
    return JsonResponse.Ok(await this.topics.create(input));
  }
}
