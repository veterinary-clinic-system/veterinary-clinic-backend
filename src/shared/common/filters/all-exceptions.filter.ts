import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

const CODE_BY_STATUS: Record<number, string> = {
  [HttpStatus.BAD_REQUEST]: 'VALIDATION_ERROR',
  [HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
  [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
  [HttpStatus.CONFLICT]: 'CONFLICT',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'PAYLOAD_TOO_LARGE',
  [HttpStatus.UNPROCESSABLE_ENTITY]: 'UNPROCESSABLE',
  [HttpStatus.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'SERVICE_UNAVAILABLE',
};

const FALLBACK_CODE = 'INTERNAL_ERROR';
const PAYLOAD_TOO_LARGE_MESSAGE =
  'Tệp hoặc dữ liệu tải lên quá lớn, vui lòng chọn dung lượng nhỏ hơn.';

const RESERVED_BODY_KEYS = new Set(['statusCode', 'error', 'message', 'code']);

function isPayloadTooLargeLike(exception: unknown): boolean {
  if (typeof exception !== 'object' || exception === null) {
    return false;
  }
  const err = exception as Record<string, unknown>;
  return (
    err.status === HttpStatus.PAYLOAD_TOO_LARGE ||
    err.statusCode === HttpStatus.PAYLOAD_TOO_LARGE ||
    err.type === 'entity.too.large' ||
    err.code === 'LIMIT_FILE_SIZE'
  );
}

function translateFrameworkMessage(message: string, status: number): string {
  const trimmed = message.trim();
  if (trimmed.includes('Too Many Requests')) {
    return 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.';
  }
  if (
    status === HttpStatus.PAYLOAD_TOO_LARGE &&
    /^(file too large|payload too large|request entity too large)$/i.test(trimmed)
  ) {
    return PAYLOAD_TOO_LARGE_MESSAGE;
  }
  if (/^file too large$/i.test(trimmed)) {
    return PAYLOAD_TOO_LARGE_MESSAGE;
  }
  if (/^Validation failed \(uuid.*expected\)$/i.test(trimmed)) {
    return 'Mã định danh (UUID) không hợp lệ.';
  }
  if (/^Validation failed \(numeric string is expected\)$/i.test(trimmed)) {
    return 'Tham số phải là số hợp lệ.';
  }
  if (/^Validation failed \(boolean string is expected\)$/i.test(trimmed)) {
    return 'Tham số phải là kiểu đúng/sai.';
  }
  if (/^Unauthorized$/i.test(trimmed)) {
    return 'Bạn chưa đăng nhập hoặc phiên đăng nhập đã hết hạn.';
  }
  if (/^Forbidden resource$/i.test(trimmed)) {
    return 'Bạn không có quyền thực hiện thao tác này.';
  }
  if (/^Bad Request$/i.test(trimmed)) {
    return 'Yêu cầu không hợp lệ.';
  }
  if (/^Not Found$/i.test(trimmed)) {
    return 'Không tìm thấy tài nguyên yêu cầu.';
  }
  if (/^Cannot (GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD) /i.test(trimmed)) {
    return 'Đường dẫn API không tồn tại.';
  }
  return message;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const isHttpException = exception instanceof HttpException;
    const isBodyTooLarge = !isHttpException && isPayloadTooLargeLike(exception);
    const status = isHttpException
      ? exception.getStatus()
      : isBodyTooLarge
        ? HttpStatus.PAYLOAD_TOO_LARGE
        : HttpStatus.INTERNAL_SERVER_ERROR;

    if (!isHttpException && !isBodyTooLarge) {
      this.logger.error(exception instanceof Error ? exception.stack : exception);
    }

    response.status(status).json({
      code: this.resolveCode(exception, status),
      message: isBodyTooLarge
        ? PAYLOAD_TOO_LARGE_MESSAGE
        : this.resolveMessage(exception, isHttpException, status),
      timestamp: new Date().toISOString(),
      path: request.url,
      ...this.extraFields(exception, isHttpException),
    });
  }

  private extraFields(exception: unknown, isHttpException: boolean): Record<string, unknown> {
    if (!isHttpException) {
      return {};
    }

    const body = (exception as HttpException).getResponse();
    if (typeof body !== 'object' || body === null) {
      return {};
    }

    return Object.fromEntries(
      Object.entries(body as Record<string, unknown>).filter(
        ([key]) => !RESERVED_BODY_KEYS.has(key),
      ),
    );
  }

  private resolveCode(exception: unknown, status: number): string {
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      if (typeof body === 'object' && body !== null) {
        const code = (body as Record<string, unknown>).code;
        if (typeof code === 'string') {
          return code;
        }
      }
    }
    return CODE_BY_STATUS[status] ?? FALLBACK_CODE;
  }

  private resolveMessage(
    exception: unknown,
    isHttpException: boolean,
    status: number,
  ): string | string[] {
    if (!isHttpException) {
      return 'Đã xảy ra lỗi hệ thống, vui lòng thử lại.';
    }

    const httpException = exception as HttpException;
    const body = httpException.getResponse();

    if (typeof body === 'string') {
      return translateFrameworkMessage(body, status);
    }
    if (typeof body === 'object' && body !== null) {
      const message = (body as Record<string, unknown>).message;
      if (typeof message === 'string') {
        return translateFrameworkMessage(message, status);
      }
      if (Array.isArray(message)) {
        return (message as string[]).map((item) =>
          typeof item === 'string' ? translateFrameworkMessage(item, status) : item,
        );
      }
    }
    return translateFrameworkMessage(httpException.message, status);
  }
}
