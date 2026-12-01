import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsPhoneNumber,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

const BRANCH_IMAGE_URL_PATTERN = /^(https?:\/\/[^\s]+|\/images\/(?!.*\.\.)[^\s]+)$/;

export class UpdateBranchDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  branchName?: string;

  @IsOptional()
  @IsPhoneNumber('VN')
  phone?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  @MinLength(5)
  address?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  })
  @IsString({ message: 'Đường dẫn ảnh chi nhánh phải là chuỗi hợp lệ' })
  @MaxLength(2048, { message: 'Đường dẫn ảnh chi nhánh không được vượt quá 2048 ký tự' })
  @Matches(BRANCH_IMAGE_URL_PATTERN, {
    message: 'Đường dẫn ảnh chi nhánh phải là URL HTTP(S) hợp lệ hoặc đường dẫn nội bộ /images/...',
  })
  imageUrl?: string | null;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
