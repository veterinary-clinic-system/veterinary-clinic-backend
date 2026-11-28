import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  PayloadTooLargeException,
  UnauthorizedException,
} from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';

interface CapturedResponse {
  status: number;
  body: Record<string, unknown>;
}

function hostFor(url: string, captured: CapturedResponse): ArgumentsHost {
  const response = {
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: Record<string, unknown>) {
      captured.body = body;
      return this;
    },
  };

  return {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ url }),
    }),
  } as unknown as ArgumentsHost;
}

function run(exception: unknown, url = '/api/v1/test'): CapturedResponse {
  const captured: CapturedResponse = { status: 0, body: {} };
  new AllExceptionsFilter().catch(exception, hostFor(url, captured));
  return captured;
}

describe('AllExceptionsFilter', () => {
  it('luôn trả đủ ba trường của SRS mục 17', () => {
    const { body } = run(new NotFoundException('Không tìm thấy thú cưng'));

    expect(body).toHaveProperty('code');
    expect(body).toHaveProperty('message');
    expect(body).toHaveProperty('timestamp');
    expect(typeof body.timestamp).toBe('string');
    expect(new Date(body.timestamp as string).toString()).not.toBe('Invalid Date');
  });

  it.each([
    [new BadRequestException('x'), HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR'],
    [new ForbiddenException('x'), HttpStatus.FORBIDDEN, 'FORBIDDEN'],
    [new NotFoundException('x'), HttpStatus.NOT_FOUND, 'NOT_FOUND'],
    [new ConflictException('x'), HttpStatus.CONFLICT, 'CONFLICT'],
  ])('suy ra mã lỗi từ mã trạng thái HTTP', (exception, status, code) => {
    const captured = run(exception);
    expect(captured.status).toBe(status);
    expect(captured.body.code).toBe(code);
  });

  it('ưu tiên mã lỗi do service tự đặt', () => {
    const { body } = run(
      new ConflictException({ code: 'SLOT_TAKEN', message: 'Khung giờ vừa bị đặt mất' }),
    );

    expect(body.code).toBe('SLOT_TAKEN');
    expect(body.message).toBe('Khung giờ vừa bị đặt mất');
  });

  it('giữ nguyên mảng lỗi từng trường của ValidationPipe', () => {
    const { body } = run(
      new BadRequestException({
        message: ['phone không hợp lệ', 'startAt phải là ngày ISO 8601'],
      }),
    );

    expect(body.message).toEqual(['phone không hợp lệ', 'startAt phải là ngày ISO 8601']);
  });

  it('giữ lại các trường phụ do ngoại lệ cố ý gửi kèm', () => {
    const { body } = run(
      new HttpException(
        { message: 'Đang chờ thanh toán', redirectUrl: 'https://vnpay.test/pay/abc' },
        HttpStatus.PAYMENT_REQUIRED,
      ),
    );

    expect(body.redirectUrl).toBe('https://vnpay.test/pay/abc');
  });

  it('KHÔNG để lộ nội dung của lỗi ngoài dự kiến', () => {
    const leaky = new Error(
      'insert into "users" ("password_hash") values ($1) - duplicate key value violates unique constraint',
    );
    leaky.stack = 'Error: ...\n  at Repository.insert (/app/node_modules/typeorm/...)';

    const { status, body } = run(leaky);

    expect(status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(body.code).toBe('INTERNAL_ERROR');
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('password_hash');
    expect(serialized).not.toContain('typeorm');
    expect(serialized).not.toContain('node_modules');
  });

  it('ánh xạ PayloadTooLargeException (413 File too large) sang mã PAYLOAD_TOO_LARGE và thông báo tiếng Việt', () => {
    const { status, body } = run(new PayloadTooLargeException('File too large'));

    expect(status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
    expect(body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(body.message).toBe(
      'Tệp hoặc dữ liệu tải lên quá lớn, vui lòng chọn dung lượng nhỏ hơn.',
    );
  });

  it('ánh xạ lỗi entity.too.large của Express sang 413 PAYLOAD_TOO_LARGE tiếng Việt', () => {
    const expressError = Object.assign(new Error('request entity too large'), {
      status: 413,
      type: 'entity.too.large',
    });
    const { status, body } = run(expressError);

    expect(status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
    expect(body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(body.message).toBe(
      'Tệp hoặc dữ liệu tải lên quá lớn, vui lòng chọn dung lượng nhỏ hơn.',
    );
  });

  it.each([
    [
      new BadRequestException('Validation failed (uuid is expected)'),
      'Mã định danh (UUID) không hợp lệ.',
    ],
    [
      new UnauthorizedException('Unauthorized'),
      'Bạn chưa đăng nhập hoặc phiên đăng nhập đã hết hạn.',
    ],
    [new ForbiddenException('Forbidden resource'), 'Bạn không có quyền thực hiện thao tác này.'],
  ])('dịch thông báo mặc định của NestJS sang tiếng Việt', (exception, expectedMessage) => {
    const { body } = run(exception);
    expect(body.message).toBe(expectedMessage);
  });
});
