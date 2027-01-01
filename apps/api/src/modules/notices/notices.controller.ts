import { Body, Controller, Get, Header, HttpCode, Post, Put, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { TopicStorageUnavailableFilter } from "../topics/topic-storage-unavailable.filter";
import { NoticesService } from "./notices.service";

/** Telegram messages about work that waits. Neither secret is ever accepted or shown here. */
@Controller("notices")
@UseFilters(TopicStorageUnavailableFilter)
export class NoticesController {
  constructor(private readonly notices: NoticesService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  async read() {
    return JsonResponse.Ok(await this.notices.read());
  }
  @Put()
  async change(@Body() body: unknown) {
    return JsonResponse.Ok(await this.notices.change(body));
  }
  @Post("test")
  @HttpCode(200)
  async test() {
    return JsonResponse.Ok(await this.notices.test());
  }
}
