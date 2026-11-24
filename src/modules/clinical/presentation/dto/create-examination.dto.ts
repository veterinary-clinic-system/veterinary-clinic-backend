import { IsArray, IsNumber, IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';

export class CreateExaminationDto {
  @IsUUID()
  appointmentId: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  diseaseGroups?: string[];

  @IsOptional()
  @IsString()
  diagnosisText?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 }, { message: 'Nhiệt độ phải là số hợp lệ' })
  @Min(30, { message: 'Nhiệt độ phải từ 30°C trở lên' })
  @Max(45, { message: 'Nhiệt độ không được vượt quá 45°C' })
  temperatureCelsius?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Cân nặng phải là số hợp lệ' })
  @Min(0.05, { message: 'Cân nặng phải từ 0.05 kg trở lên' })
  @Max(200, { message: 'Cân nặng không được vượt quá 200 kg' })
  weightKg?: number;

  @IsOptional()
  @IsInt({ message: 'Nhịp tim phải là số nguyên' })
  @Min(10, { message: 'Nhịp tim phải từ 10 nhịp/phút trở lên' })
  @Max(400, { message: 'Nhịp tim không được vượt quá 400 nhịp/phút' })
  heartRateBpm?: number;

  @IsOptional()
  @IsInt({ message: 'Nhịp thở phải là số nguyên' })
  @Min(5, { message: 'Nhịp thở phải từ 5 lần/phút trở lên' })
  @Max(200, { message: 'Nhịp thở không được vượt quá 200 lần/phút' })
  respiratoryRateBpm?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  attachmentUrls?: string[];
}
