import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { JsonResponse } from "@nathapp/nestjs-common";
import { AiTestFailedError } from "./ai.service";

/**
 * Answers an admitted-probe failure with the fixed public 503 body. Provider
 * exceptions, diagnostics and output never reach the global filter or logs.
 */
@Catch(AiTestFailedError)
export class AiTestFailedFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(_exception: AiTestFailedError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse();
    this.adapterHost.httpAdapter.reply(
      response,
      JsonResponse.Error(-HttpStatus.SERVICE_UNAVAILABLE, "Connection test failed"),
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}
