import { BadRequestException, Body, Controller, Get, HttpCode, Post, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { createStudioCompletion } from "./studio-writing";
import { planMotion } from "./motion-plan";
import type { MotionPlanRequest, AiSuggestionInput, AiTestInput } from "@veyra/contracts";
import { AiService, PROMPT } from "./ai.service";
import { AiTestFailedFilter } from "./ai-test-failed.filter";
import { AiSuggestionFailedFilter } from "./ai-suggestions-failed.filter";
import { WritingFailedFilter } from "./writing-failed.filter";
import { validateWriting } from "./writing";
import { TopicStorageUnavailableFilter } from "../topics/topic-storage-unavailable.filter";
import { TopicsService } from "../topics/topics.service";

@Controller("ai")
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly topics: TopicsService,
  ) {}

  @Get("options")
  options() {
    return JsonResponse.Ok(this.ai.options());
  }

  @Post("motion-plan")
  @HttpCode(200)
  async motionPlan(@Body() body: MotionPlanRequest) {
    return JsonResponse.Ok(await planMotion(body, this.ai.options().pairs[0], createStudioCompletion(this.ai)));
  }

  @Post("test")
  @HttpCode(200)
  @UseFilters(AiTestFailedFilter)
  async test(@Body() body: unknown) {
    return JsonResponse.Ok(await this.ai.test(testInput(body)));
  }

  @Post("suggest")
  @HttpCode(200)
  @UseFilters(AiSuggestionFailedFilter)
  async suggest(@Body() body: unknown) {
    return JsonResponse.Ok(await this.ai.suggest(suggestionInput(body, this.ai.options().pairs)));
  }

  @Post("draft-post")
  @HttpCode(200)
  @UseFilters(WritingFailedFilter, TopicStorageUnavailableFilter)
  async draftPost(@Body() body: unknown) {
    const input = await validateWriting(
      body,
      this.ai.options().pairs,
      (id) => this.topics.readBrief(id),
    );
    return JsonResponse.Ok(await this.ai.draftPost(input));
  }
}

function suggestionInput(body: unknown, pairs: Array<{ provider: string; modelId: string }>): AiSuggestionInput {
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw new BadRequestException();
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 5 || !["provider", "modelId", "kind", "query", "prompt"].every((key) => keys.includes(key))) throw new BadRequestException();
  const { provider, modelId, kind, query, prompt } = record;
  if (typeof provider !== "string" || typeof modelId !== "string" || typeof query !== "string" || typeof prompt !== "string" || (kind !== "topic" && kind !== "source" && kind !== "claim")) throw new BadRequestException();
  const expected = `Suggest ${kind} ideas as a JSON array of strings. Input: ${query}`;
  if ([...query].length < 1 || [...query].length > 1000 || query.trim().length === 0 || prompt !== expected) throw new BadRequestException();
  if (!pairs.some((pair) => pair.provider === provider && pair.modelId === modelId)) throw new BadRequestException();
  return { provider, modelId, kind, query, prompt };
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
