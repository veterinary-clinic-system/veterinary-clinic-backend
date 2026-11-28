import { IsBoolean, IsOptional, Matches } from 'class-validator';

export class UpdateDoctorShiftDto {
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Giờ bắt đầu phải theo định dạng HH:mm' })
  startTime?: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Giờ kết thúc phải theo định dạng HH:mm' })
  endTime?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
