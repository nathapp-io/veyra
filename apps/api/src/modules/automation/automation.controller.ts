import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { TopicStorageUnavailableFilter } from "../topics/topic-storage-unavailable.filter";
import { isUuid } from "../topics/topics.controller";
import { AutomationService } from "./automation.service";

const id = (value: string): string => {
  if (!isUuid(value)) throw new BadRequestException();
  return value.toLowerCase();
};

/** What Veyra may do by itself. Every answer is the state after the change. */
@Controller()
@UseFilters(TopicStorageUnavailableFilter)
export class AutomationController {
  constructor(private readonly automation: AutomationService) {}

  @Get("automation")
  @Header("Cache-Control", "no-store")
  async list() {
    return JsonResponse.Ok(await this.automation.list());
  }
  @Delete("automation")
  async stopAll() {
    return JsonResponse.Ok(await this.automation.stopAll());
  }
  @Get("automation/terms")
  @Header("Cache-Control", "no-store")
  terms() {
    return JsonResponse.Ok(this.automation.terms());
  }
  @Put("brands/:id/automation")
  async agree(@Param("id") brandId: string, @Body() body: unknown) {
    return JsonResponse.Ok(await this.automation.agree(id(brandId), body));
  }
  @Delete("brands/:id/automation")
  async off(@Param("id") brandId: string) {
    return JsonResponse.Ok(await this.automation.off(id(brandId)));
  }
  @Post("brands/:id/automation/continue")
  @HttpCode(200)
  async resume(@Param("id") brandId: string) {
    return JsonResponse.Ok(await this.automation.resume(id(brandId)));
  }
  @Get("topics/:id/automation")
  @Header("Cache-Control", "no-store")
  async pick(@Param("id") topicId: string) {
    return JsonResponse.Ok(await this.automation.pick(id(topicId)));
  }
  @Put("topics/:id/automation")
  async setPick(@Param("id") topicId: string, @Body() body: unknown) {
    const { picked, ...rest } = (body ?? {}) as { picked?: unknown };
    if (typeof picked !== "boolean" || Object.keys(rest).length > 0) throw new BadRequestException();
    return JsonResponse.Ok(await this.automation.setPick(id(topicId), picked));
  }
}
