import { BadRequestException, Body, Controller, Get, HttpCode, Post, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import type { AiTestInput } from "@veyra/contracts";
import { AiService, PROMPT } from "./ai.service";
import { AiTestFailedFilter } from "./ai-test-failed.filter";

@Controller("ai")
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Get("options")
  options() {
    return JsonResponse.Ok(this.ai.options());
  }

  @Post("test")
  @HttpCode(200)
  @UseFilters(AiTestFailedFilter)
  async test(@Body() body: unknown) {
    return JsonResponse.Ok(await this.ai.test(testInput(body)));
  }
}

function testInput(body: unknown): AiTestInput {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new BadRequestException();
  }
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (
    keys.length !== 3 ||
    !keys.includes("provider") ||
    !keys.includes("modelId") ||
    !keys.includes("prompt")
  ) {
    throw new BadRequestException();
  }
  const { provider, modelId, prompt } = record;
  if (typeof provider !== "string" || typeof modelId !== "string" || prompt !== PROMPT) {
    throw new BadRequestException();
  }
  return { provider, modelId, prompt: PROMPT };
}
