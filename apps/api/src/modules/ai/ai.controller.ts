import { Controller, Get } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { AiService } from "./ai.service";

@Controller("ai")
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Get("options")
  options() {
    return JsonResponse.Ok(this.ai.options());
  }
}
