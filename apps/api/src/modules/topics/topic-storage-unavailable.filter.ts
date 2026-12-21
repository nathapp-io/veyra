import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { JsonResponse } from "@nathapp/nestjs-common";
import { TopicStorageUnavailableError } from "./topic-store";

/**
 * Answers a failed storage call with the stable public 503 body. Only storage
 * calls are translated: a creation listener that throws is a different failure
 * and keeps reaching the application's own error handling.
 */
@Catch(TopicStorageUnavailableError)
export class TopicStorageUnavailableFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: TopicStorageUnavailableError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse();
    this.adapterHost.httpAdapter.reply(
      response,
      JsonResponse.Error(-HttpStatus.SERVICE_UNAVAILABLE, exception.message),
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}
