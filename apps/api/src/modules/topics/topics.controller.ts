import { Body, Controller, Get, Post } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { TopicsService } from "./topics.service";
import { CreateTopicDto } from "./create-topic.dto";

@Controller("topics")
export class TopicsController {
  constructor(private readonly topics: TopicsService) {}
  @Get() list() {
    return JsonResponse.Ok(this.topics.list());
  }
  @Post() create(@Body() input: CreateTopicDto) {
    return JsonResponse.Ok(this.topics.create(input));
  }
}
