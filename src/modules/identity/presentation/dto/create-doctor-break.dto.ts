import { IsDateString, IsOptional, IsString, Matches } from 'class-validator';

export class CreateDoctorBreakDto {
  @IsDateString()
  date: string;

  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Giờ bắt đầu phải theo định dạng HH:mm' })
  startTime: string;

  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Giờ kết thúc phải theo định dạng HH:mm' })
  endTime: string;

  @IsOptional()
  @IsString()
  reason?: string;
}
