import { ValidationError } from '@nestjs/common';
import { formatValidationErrors, translateDefaultMessage } from './validation-error.formatter';

function error(property: string, constraints: Record<string, string>): ValidationError {
  return { property, constraints } as ValidationError;
}

function messagesOf(errors: ValidationError[]): string[] {
  const response = formatValidationErrors(errors).getResponse();
  return (response as { message: string[] }).message;
}

describe('formatValidationErrors', () => {
  it('một thông điệp cho mỗi trường', () => {
    const messages = messagesOf([
      error('phone', { isPhoneNumber: 'Số điện thoại không đúng định dạng' }),
      error('fullName', { isNotEmpty: 'Vui lòng nhập họ tên' }),
    ]);

    expect(messages).toEqual(['Số điện thoại không đúng định dạng', 'Vui lòng nhập họ tên']);
  });

  it('trường bỏ trống báo "thiếu giá trị" chứ không báo giới hạn độ dài', () => {
    const messages = messagesOf([
      error('note', {
        maxLength: 'note must be shorter than or equal to 500 characters',
        isString: 'note must be a string',
      }),
    ]);

    expect(messages).toEqual(['Giá trị phải là chuỗi ký tự.']);
  });

  it('ưu tiên isNotEmpty hơn mọi luật khác', () => {
    const messages = messagesOf([
      error('reason', {
        maxLength: 'reason quá dài',
        minLength: 'reason quá ngắn',
        isString: 'reason phải là chuỗi',
        isNotEmpty: 'Phải nêu lý do',
      }),
    ]);

    expect(messages).toEqual(['Phải nêu lý do']);
  });

  it('không phụ thuộc vào thứ tự khai báo decorator', () => {
    const a = messagesOf([error('x', { isNotEmpty: 'thiếu', maxLength: 'quá dài' })]);
    const b = messagesOf([error('x', { maxLength: 'quá dài', isNotEmpty: 'thiếu' })]);

    expect(a).toEqual(b);
    expect(a).toEqual(['thiếu']);
  });

  it('đi vào DTO lồng nhau', () => {
    const parent = {
      property: 'newPet',
      constraints: undefined,
      children: [error('breedId', { isUuid: 'breedId phải là UUID' })],
    } as unknown as ValidationError;

    expect(messagesOf([parent])).toEqual(['breedId phải là UUID']);
  });

  it('luật lạ vẫn được báo khi nó là luật duy nhất', () => {
    const messages = messagesOf([error('code', { customRule: 'Mã hàng đã tồn tại' })]);
    expect(messages).toEqual(['Mã hàng đã tồn tại']);
  });

  it.each([
    ['phone must be a valid phone number', 'Số điện thoại không đúng định dạng.'],
    ['name must be a string', 'Giá trị phải là chuỗi ký tự.'],
    ['quantity must be an integer number', 'Giá trị phải là số nguyên.'],
    [
      'price must be a number conforming to the specified constraints',
      'Giá trị phải là số hợp lệ.',
    ],
    ['active must be a boolean value', 'Giá trị phải là kiểu đúng/sai.'],
    [
      'status must be one of the following values: DRAFT, COMPLETED',
      'Giá trị không nằm trong danh sách cho phép.',
    ],
    ['property status should not exist', 'Dữ liệu gửi lên có trường không hợp lệ.'],
    ['each value in ids must be a UUID', 'Danh sách chứa mã định danh không hợp lệ.'],
  ])('dịch mẫu class-validator mặc định "%s" sang tiếng Việt', (english, expected) => {
    expect(translateDefaultMessage(english)).toBe(expected);
  });
});
