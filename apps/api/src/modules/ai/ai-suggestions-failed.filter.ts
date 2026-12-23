import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { JsonResponse } from "@nathapp/nestjs-common";
import { AiSuggestionFailedError } from "./ai.service";

@Catch(AiSuggestionFailedError)
export class AiSuggestionFailedFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(_exception: AiSuggestionFailedError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse();
    this.adapterHost.httpAdapter.reply(
      response,
      JsonResponse.Error(-HttpStatus.SERVICE_UNAVAILABLE, "Suggestions unavailable"),
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}
