import { Specialization } from '@/shared/common/enums/specialization.enum';

export class PublicDoctorBranchDto {
  id: string;
  branchName: string;
  address: string;
  phone: string;
}

export class PublicDoctorShiftDto {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

export class PublicDoctorDto {
  id: string;
  fullName: string;
  avatarUrl: string;
  yearOfStart: number | null;
  specialization: Specialization[];
  branch: PublicDoctorBranchDto | null;
  shifts?: PublicDoctorShiftDto[];
}
