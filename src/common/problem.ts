import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

/** Error with an RFC 9457 title and optional detail, mapped by ProblemFilter. */
export class ProblemException extends HttpException {
  constructor(
    status: number,
    title: string,
    detail?: string,
    errors?: Record<string, string[]>,
  ) {
    super({ title, detail, errors }, status);
  }
}

const DEFAULT_TITLES: Record<number, string> = {
  400: 'Datos inválidos',
  401: 'No autenticado',
  403: 'No tienes permiso para esta acción',
  404: 'El recurso no existe o no está visible',
  409: 'Conflicto con el estado actual del recurso',
  422: 'La operación no cumple una regla de negocio',
  503: 'Dependencia no disponible',
};

/** Every error leaves the service as application/problem+json with the request id. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const requestId = String(res.getHeader('X-Request-Id') ?? '');

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let title = 'Error interno del servicio';
    let detail: string | undefined;
    let errors: Record<string, string[]> | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      title = DEFAULT_TITLES[status] ?? exception.message;
      if (typeof body === 'object' && body !== null) {
        const b = body as {
          title?: string;
          detail?: string;
          errors?: Record<string, string[]>;
          message?: unknown;
        };
        title = b.title ?? title;
        detail = b.detail;
        errors = b.errors;
        // ValidationPipe returns { message: string[] }.
        if (!b.title && Array.isArray(b.message)) {
          detail = b.message.join('; ');
        }
      }
    } else {
      this.logger.error(
        `Unhandled error on ${req.method} ${req.url} [${requestId}]`,
        exception as Error,
      );
    }

    res
      .status(status)
      .type('application/problem+json')
      .json({
        type: 'about:blank',
        title,
        status,
        detail,
        errors,
        instance: req.originalUrl,
        requestId,
      });
  }
}
