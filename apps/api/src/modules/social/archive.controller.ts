import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  Post,
  ServiceUnavailableException,
} from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { authorize } from "./social.controller";
import { PlannerStorage } from "./storage";
import { boundIdentity } from "./grants";
import { archive, recover } from "./archive";

@Controller("social/archive")
export class ArchiveController {
  private store = new PlannerStorage(process.env.VEYRA_DATABASE_URL);
  async onModuleDestroy() {
    await this.store.close();
  }
  private guard(headers: Record<string, string>) {
    authorize(headers.authorization);
    if (!this.store.durable || !process.env.VEYRA_SOCIAL_OWNER_KEY)
      throw new ServiceUnavailableException();
    if ("origin" in headers || "sec-fetch-site" in headers)
      throw new ForbiddenException();
  }
  @Get()
  @Header("Cache-Control", "no-store")
  async create(@Headers() headers: Record<string, string>) {
    this.guard(headers);
    const board = await this.store.read();
    try {
      const configured =
        process.env.VEYRA_SOCIAL_GRANTS_FILE !== undefined ||
        process.env.VEYRA_SOCIAL_GRANTS_KEY !== undefined;
      return JsonResponse.Ok(
        archive(board, (a) =>
          configured && a.network !== "tiktok" ? boundIdentity(a) : undefined,
        ),
      );
    } catch {
      throw new ServiceUnavailableException();
    }
  }
  @Post()
  @HttpCode(200)
  async restore(
    @Headers() headers: Record<string, string>,
    @Body() body: unknown,
  ) {
    this.guard(headers);
    const env = process.env;
    if (
      env.VEYRA_SOCIAL_LIVE === "yes" ||
      env.VEYRA_SOCIAL_RENEW === "1" ||
      env.VEYRA_SOCIAL_SYNC === "1"
    )
      throw new ConflictException();
    const old = await this.store.read();
    if (
      old.version ||
      old.brands.length ||
      old.accounts.length ||
      old.posts.length ||
      old.inbox.length ||
      old.ideas?.length ||
      old.experiments?.length ||
      old.groups?.length ||
      old.charges?.length
    )
      throw new ConflictException();
    let board;
    try {
      board = recover(body);
    } catch {
      throw new BadRequestException();
    }
    await this.store.save(board, old);
    return JsonResponse.Ok({ version: board.version });
  }
}
