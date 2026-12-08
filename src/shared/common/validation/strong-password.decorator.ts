import { applyDecorators } from '@nestjs/common';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

/**
 * Chính sách mật khẩu khi TẠO / ĐỔI / ĐẶT LẠI mật khẩu (không áp cho đăng nhập để các tài
 * khoản cũ vẫn đăng nhập được): 8-128 ký tự, có ít nhất 1 chữ thường, 1 chữ hoa và 1 chữ số.
 */
export const PASSWORD_POLICY_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/;
export const PASSWORD_POLICY_MESSAGE =
  'Mật khẩu phải có ít nhất 8 ký tự, gồm chữ hoa, chữ thường và chữ số';

export function StrongPassword(): PropertyDecorator {
  return applyDecorators(
    IsString({ message: 'Vui lòng nhập mật khẩu' }),
    MinLength(8, { message: PASSWORD_POLICY_MESSAGE }),
    MaxLength(128, { message: 'Mật khẩu không được vượt quá 128 ký tự' }),
    Matches(/[a-z]/, { message: PASSWORD_POLICY_MESSAGE }),
    Matches(/[A-Z]/, { message: PASSWORD_POLICY_MESSAGE }),
    Matches(/\d/, { message: PASSWORD_POLICY_MESSAGE }),
  );
}
