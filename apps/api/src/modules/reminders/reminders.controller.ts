import { BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, Param, Post, Put, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { InvalidPlan } from "../social/board";
import { authorize } from "../social/social.controller";
import { TopicStorageUnavailableFilter } from "../topics/topic-storage-unavailable.filter";
import { isUuid } from "../topics/topics.controller";
import { RemindersService } from "./reminders.service";

const id = (value: string): string => {
  if (!isUuid(value)) throw new BadRequestException();
  return value.toLowerCase();
};

/** Everything that names an account or a brand needs the social owner key. */
@Controller()
@UseFilters(TopicStorageUnavailableFilter)
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get("social/reminders")
  @Header("Cache-Control", "no-store")
  async view(@Headers("authorization") auth: string | undefined) {
    authorize(auth);
    return JsonResponse.Ok(await this.reminders.view());
  }
  @Post("social/reminders")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async change(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    authorize(auth);
    try {
      return JsonResponse.Ok(await this.reminders.change(body));
    } catch (error) {
      if (error instanceof InvalidPlan) return JsonResponse.Error(422, error.message);
      throw error;
    }
  }
  @Get("reminders/waiting")
  @Header("Cache-Control", "no-store")
  async waiting() {
    return JsonResponse.Ok(await this.reminders.waiting());
  }
  @Get("topics/:id/reminders")
  @Header("Cache-Control", "no-store")
  async topic(@Param("id") topicId: string) {
    return JsonResponse.Ok(await this.reminders.topic(id(topicId)));
  }
  @Put("topics/:id/reminders")
  async skip(@Param("id") topicId: string, @Body() body: unknown) {
    const { skipped, ...rest } = (body ?? {}) as { skipped?: unknown };
    if (typeof skipped !== "boolean" || Object.keys(rest).length > 0) throw new BadRequestException();
    return JsonResponse.Ok(await this.reminders.skip(id(topicId), skipped));
  }
}
