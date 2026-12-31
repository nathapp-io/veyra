import { BadRequestException, Body, Controller, Delete, Get, Header, Param, Post, Put, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { TopicStorageUnavailableFilter } from "../topics/topic-storage-unavailable.filter";
import { TopicsService } from "../topics/topics.service";
import { isUuid } from "../topics/topics.controller";
import { brandInput, brandUpdate } from "./brand-profile";

/** Refusals carry a status only, so no profile text reaches a response or a log. */
@Controller("brands")
@UseFilters(TopicStorageUnavailableFilter)
export class BrandsController {
  constructor(private readonly topics: TopicsService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  async list() {
    return JsonResponse.Ok(await this.topics.listBrands());
  }

  @Post()
  async create(@Body() body: unknown) {
    return JsonResponse.Ok(await this.topics.createBrand(usable(brandInput(body))));
  }

  @Put(":id")
  async save(@Param("id") id: string, @Body() body: unknown) {
    return JsonResponse.Ok(await this.topics.saveBrand(brandId(id), usable(brandUpdate(body))));
  }

  @Delete(":id")
  async remove(@Param("id") id: string) {
    await this.topics.deleteBrand(brandId(id));
    return JsonResponse.Ok(null);
  }
}

function usable<T>(value: T | null): T {
  if (value === null) throw new BadRequestException();
  return value;
}
function brandId(id: string): string {
  if (!isUuid(id)) throw new BadRequestException();
  return id.toLowerCase();
}
