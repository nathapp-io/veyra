import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { JsonResponse } from "@nathapp/nestjs-common";
import { AiDraftPostFailedError } from "./ai.service";

/**
 * Answers an admitted writing failure with the fixed public 503 envelope. The
 * response carries the required data field and no provider, prompt, completion
 * or SDK detail; other exceptions keep reaching the application's own error
 * handling.
 */
@Catch(AiDraftPostFailedError)
export class WritingFailedFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(_exception: AiDraftPostFailedError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse();
    this.adapterHost.httpAdapter.reply(
      response,
      new JsonResponse(-HttpStatus.SERVICE_UNAVAILABLE, "Writing unavailable"),
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}
