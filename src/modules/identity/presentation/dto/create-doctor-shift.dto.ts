import { IsIn, IsInt, Matches } from 'class-validator';

export class CreateDoctorShiftDto {
  @IsInt()
  @IsIn([1, 2, 3, 4, 5], {
    message: 'Ngày làm việc phải từ Thứ 2 (1) đến Thứ 6 (5) - phòng khám nghỉ Thứ 7 và Chủ nhật',
  })
  dayOfWeek: number;

  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Giờ bắt đầu phải theo định dạng HH:mm' })
  startTime: string;

  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Giờ kết thúc phải theo định dạng HH:mm' })
  endTime: string;
}
