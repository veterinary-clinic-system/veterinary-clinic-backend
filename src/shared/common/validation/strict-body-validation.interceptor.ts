import {
  CallHandler,
  ExecutionContext,
  NestInterceptor,
  Type,
  UseInterceptors,
  ValidationPipe,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { formatValidationErrors } from './validation-error.formatter';

/**
 * Chặn tuyệt đối các trường không có trong DTO (`forbidNonWhitelisted: true`) ở cấp handler.
 *
 * Trong NestJS, global ValidationPipe (đặt `whitelist: true` ở `main.ts`) chạy TRƯỚC method pipe
 * nên `@UsePipes(new ValidationPipe({ forbidNonWhitelisted: true }))` ở handler sẽ nhận body đã bị
 * global pipe cắt sạch trường thừa và không bao giờ ném 400. Chạy trong Interceptor đảm bảo kiểm
 * tra `request.body` nguyên bản trước khi global pipe chạy, mà không phải bật `forbidNonWhitelisted`
 * toàn cục (tránh làm vỡ các client cũ gửi thêm trường ở những endpoint khác).
 */
export class StrictBodyValidationInterceptor implements NestInterceptor {
  private readonly pipe: ValidationPipe;

  constructor(private readonly dtoClass: Type<unknown>) {
    this.pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
      exceptionFactory: formatValidationErrors,
    });
  }

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const request = context.switchToHttp().getRequest<{ body?: unknown }>();
    await this.pipe.transform(request.body, {
      type: 'body',
      metatype: this.dtoClass,
    });
    return next.handle();
  }
}

export function StrictBodyValidation(dtoClass: Type<unknown>): MethodDecorator {
  return UseInterceptors(new StrictBodyValidationInterceptor(dtoClass));
}
