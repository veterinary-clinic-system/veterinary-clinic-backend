import { IsDateString, IsOptional, IsString, Matches } from 'class-validator';

export class UpdateDoctorBreakDto {
  @IsOptional()
  @IsDateString({}, { message: 'Ngày nghỉ không hợp lệ' })
  date?: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Giờ bắt đầu phải theo định dạng HH:mm' })
  startTime?: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Giờ kết thúc phải theo định dạng HH:mm' })
  endTime?: string;

  @IsOptional()
  @IsString({ message: 'Lý do nghỉ phải là chuỗi ký tự' })
  reason?: string | null;
}
