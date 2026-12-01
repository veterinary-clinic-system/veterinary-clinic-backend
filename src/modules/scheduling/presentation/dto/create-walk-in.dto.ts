import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsOptional,
  IsPhoneNumber,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CommonSymptom } from '@/shared/common/enums/common-symptom.enum';
import { PriorityColor } from '@/shared/common/enums/priority-color.enum';
import { CreatePetInlineDto } from './create-pet-inline.dto';

function normalizeWalkInPhone(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const compact = value.trim().replace(/[\s.-]/g, '');
  if (compact.startsWith('+84')) {
    return `0${compact.slice(3)}`;
  }
  if (/^84\d{9,10}$/.test(compact)) {
    return `0${compact.slice(2)}`;
  }
  return compact;
}

function trimOptionalText(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export class CreateWalkInDto {
  @IsUUID()
  branchId: string;

  @IsUUID()
  serviceId: string;

  @IsOptional()
  @IsUUID()
  doctorId?: string;

  @Transform(({ value }) => normalizeWalkInPhone(value))
  @IsPhoneNumber('VN')
  phone: string;

  @ValidateIf((dto) => !dto.petId)
  @IsString()
  ownerFullName?: string;

  @IsOptional()
  @Transform(({ value }) => trimOptionalText(value))
  @IsEmail({}, { message: 'Email không đúng định dạng' })
  ownerEmail?: string;

  @IsOptional()
  @Transform(({ value }) => trimOptionalText(value))
  @IsString({ message: 'Địa chỉ không hợp lệ' })
  @MaxLength(500, { message: 'Địa chỉ không được vượt quá 500 ký tự' })
  ownerAddress?: string;

  @ValidateIf((dto) => !dto.newPet)
  @IsUUID()
  petId?: string;

  @ValidateIf((dto) => !dto.petId)
  @ValidateNested()
  @Type(() => CreatePetInlineDto)
  newPet?: CreatePetInlineDto;

  @IsOptional()
  @IsEnum(PriorityColor)
  priorityColor?: PriorityColor;

  @IsOptional()
  @IsArray()
  @IsEnum(CommonSymptom, { each: true })
  commonSymptoms?: CommonSymptom[];

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsString()
  note?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  photoUrls?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @IsString({ each: true })
  videoUrls?: string[];
}
