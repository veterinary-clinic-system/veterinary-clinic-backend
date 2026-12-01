import { ValidationOptions, registerDecorator } from 'class-validator';
import { PET_NAME_MAX_LENGTH } from './pet-limits';

const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const ALLOWED_PET_NAME_CHARS = /^[\p{L}\p{M}\p{N} .'\-()]+$/u;
const FORBIDDEN_MARKUP_OR_SQL_PATTERN =
  /(?:--|[<>;=]|\/\*|\*\/|'\s*(?:or|and|union|select|drop|delete|insert|update)\b)/i;

export const PET_NAME_INVALID_MESSAGE =
  "Tên thú cưng chỉ được chứa chữ cái, số, khoảng trắng và các ký tự - . ' ( ), phải có ít nhất 1 chữ cái hoặc chữ số và không chứa thẻ HTML hay ký tự SQL";

export function isValidPetName(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > PET_NAME_MAX_LENGTH) return false;
  if (!HAS_LETTER_OR_DIGIT.test(trimmed)) return false;
  if (!ALLOWED_PET_NAME_CHARS.test(trimmed)) return false;
  if (FORBIDDEN_MARKUP_OR_SQL_PATTERN.test(trimmed)) return false;
  return true;
}

export function IsValidPetName(options?: ValidationOptions): PropertyDecorator {
  return (object, propertyName) => {
    registerDecorator({
      name: 'isValidPetName',
      target: object.constructor,
      propertyName: propertyName as string,
      options: {
        message: PET_NAME_INVALID_MESSAGE,
        ...options,
      },
      validator: {
        validate: (value: unknown) => {
          // Để @IsString / @IsNotEmpty báo đúng lỗi rỗng, chỉ kiểm nội dung khi có ký tự.
          if (typeof value !== 'string' || value.trim().length === 0) return true;
          if (value.trim().length > PET_NAME_MAX_LENGTH) return true;
          return isValidPetName(value);
        },
      },
    });
  };
}
