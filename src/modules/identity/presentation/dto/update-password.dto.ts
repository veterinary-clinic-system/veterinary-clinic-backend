import { IsString } from 'class-validator';
import { StrongPassword } from '@/shared/common/validation/strong-password.decorator';

export class UpdatePasswordDto {
  @IsString()
  currentPassword: string;

  @StrongPassword()
  newPassword: string;
}
