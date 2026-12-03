import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Examination } from '@/modules/clinical/domain/entities/examination.entity';
import { LabTestOrder } from '@/modules/clinical/domain/entities/lab-test-order.entity';
import { Prescription } from '@/modules/clinical/domain/entities/prescription.entity';
import { Doctor } from '@/modules/identity/domain/entities/doctor.entity';
import { Appointment } from '@/modules/scheduling/domain/entities/appointment.entity';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';
import { MedicalRecordsService } from '@/modules/clinical/application/medical-records.service';
import {
  PrescriptionView,
  PrescriptionsService,
} from '@/modules/clinical/application/prescriptions.service';
import { CreateExaminationDto } from '@/modules/clinical/presentation/dto/create-examination.dto';
import { UpdateExaminationDto } from '@/modules/clinical/presentation/dto/update-examination.dto';
import { CreatePrescriptionDto } from '@/modules/clinical/presentation/dto/create-prescription.dto';
import { CreateLabTestDto } from '@/modules/clinical/presentation/dto/create-lab-test.dto';
import { UpdateLabTestDto } from '@/modules/clinical/presentation/dto/update-lab-test.dto';
import { lockEditableMedicalRecord } from './medical-record-guard.util';

const EXAMINATION_DETAIL_RELATIONS = [
  'appointment',
  'appointment.pet',
  'appointment.pet.owner',
  'appointment.pet.breed',
  'appointment.pet.breed.species',
  'appointment.doctor',
  'appointment.branch',
  'doctor',

  'medicalRecord',
  'medicalRecord.diagnoses',
  'medicalRecord.treatments',
  'medicalRecord.prescriptions',
  'medicalRecord.prescriptions.items',
  'medicalRecord.prescriptions.items.medication',
  'medicalRecord.prescriptions.items.medication.item',
  'medicalRecord.labTestOrders',
  'medicalRecord.labTestOrders.results',
];

@Injectable()
export class ExaminationsService {
  constructor(
    @InjectRepository(Examination) private readonly examinationsRepository: Repository<Examination>,
    @InjectRepository(Appointment) private readonly appointmentsRepository: Repository<Appointment>,
    @InjectRepository(Doctor) private readonly doctorsRepository: Repository<Doctor>,
    @InjectRepository(LabTestOrder)
    private readonly labTestOrdersRepository: Repository<LabTestOrder>,
    private readonly medicalRecordsService: MedicalRecordsService,
    private readonly prescriptionsService: PrescriptionsService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async create(dto: CreateExaminationDto, actor: AuthenticatedUser): Promise<Examination> {
    const doctor = await this.doctorsRepository.findOne({ where: { userId: actor.userId } });
    if (!doctor) {
      throw new NotFoundException('Không tìm thấy hồ sơ bác sĩ cho tài khoản hiện tại');
    }

    const existing = await this.examinationsRepository.findOne({
      where: { appointmentId: dto.appointmentId },
    });
    if (existing) {
      throw new ConflictException(
        'Lịch hẹn này đã có phiếu khám — vui lòng cập nhật phiếu khám hiện có',
      );
    }

    const record = await this.medicalRecordsService.openForAppointment(
      { appointmentId: dto.appointmentId },
      actor,
    );

    const created = await this.dataSource.transaction(async (em) => {
      await lockEditableMedicalRecord(em, record.id);

      return em.save(
        em.create(Examination, {
          appointmentId: dto.appointmentId,
          medicalRecordId: record.id,
          doctorId: doctor.id,
          diseaseGroups: dto.diseaseGroups ?? [],
          diagnosisText: dto.diagnosisText ?? null,
          notes: dto.notes ?? null,
          temperatureCelsius: dto.temperatureCelsius ?? null,
          weightKg: dto.weightKg ?? null,
          heartRateBpm: dto.heartRateBpm ?? null,
          respiratoryRateBpm: dto.respiratoryRateBpm ?? null,
          attachmentUrls: dto.attachmentUrls ?? [],
        }),
      );
    });

    return this.findOne(created.id);
  }

  async update(id: string, dto: UpdateExaminationDto): Promise<Examination> {
    await this.dataSource.transaction(async (em) => {
      const examination = await em.findOne(Examination, { where: { id } });
      if (!examination) {
        throw new NotFoundException('Không tìm thấy phiếu khám');
      }
      if (examination.medicalRecordId) {
        await lockEditableMedicalRecord(em, examination.medicalRecordId);
      }

      await em.update(Examination, id, {
        ...(dto.diseaseGroups !== undefined ? { diseaseGroups: dto.diseaseGroups } : {}),
        ...(dto.diagnosisText !== undefined ? { diagnosisText: dto.diagnosisText } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...(dto.temperatureCelsius !== undefined
          ? { temperatureCelsius: dto.temperatureCelsius }
          : {}),
        ...(dto.weightKg !== undefined ? { weightKg: dto.weightKg } : {}),
        ...(dto.heartRateBpm !== undefined ? { heartRateBpm: dto.heartRateBpm } : {}),
        ...(dto.respiratoryRateBpm !== undefined
          ? { respiratoryRateBpm: dto.respiratoryRateBpm }
          : {}),
        ...(dto.attachmentUrls !== undefined ? { attachmentUrls: dto.attachmentUrls } : {}),
      });
    });

    return this.findOne(id);
  }

  async findOne(id: string): Promise<Examination> {
    const examination = await this.examinationsRepository.findOne({
      where: { id },
      relations: EXAMINATION_DETAIL_RELATIONS,
    });
    if (!examination) {
      throw new NotFoundException('Không tìm thấy phiếu khám');
    }
    return examination;
  }

  async findByAppointment(appointmentId: string): Promise<Examination> {
    const examination = await this.examinationsRepository.findOne({
      where: { appointmentId },
      relations: EXAMINATION_DETAIL_RELATIONS,
    });
    if (!examination) {
      throw new NotFoundException('Lịch hẹn này chưa có phiếu khám');
    }
    return examination;
  }

  async createPrescription(
    examinationId: string,
    dto: CreatePrescriptionDto,
  ): Promise<PrescriptionView> {
    const examination = await this.loadOrThrow(examinationId);
    return this.prescriptionsService.create(this.requireMedicalRecordId(examination), dto);
  }

  async listPrescriptions(examinationId: string): Promise<Prescription[]> {
    const medicalRecordId = this.requireMedicalRecordId(await this.loadOrThrow(examinationId));
    return this.prescriptionsService.findByMedicalRecord(medicalRecordId);
  }

  async createLabTest(examinationId: string, dto: CreateLabTestDto): Promise<LabTestOrder> {
    return this.dataSource.transaction(async (em) => {
      const examination = await em.findOne(Examination, { where: { id: examinationId } });
      if (!examination) {
        throw new NotFoundException('Không tìm thấy phiếu khám');
      }
      const medicalRecordId = this.requireMedicalRecordId(examination);
      await lockEditableMedicalRecord(em, medicalRecordId);

      const labTest = em.create(LabTestOrder, {
        medicalRecordId,
        testName: dto.testName,
      });
      return em.save(LabTestOrder, labTest);
    });
  }

  async updateLabTest(labTestId: string, dto: UpdateLabTestDto): Promise<LabTestOrder> {
    return this.dataSource.transaction(async (em) => {
      const labTest = await em.findOne(LabTestOrder, { where: { id: labTestId } });
      if (!labTest) {
        throw new NotFoundException('Không tìm thấy phiếu chỉ định xét nghiệm');
      }
      await lockEditableMedicalRecord(em, labTest.medicalRecordId);

      await em.update(LabTestOrder, labTestId, {
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.resultText !== undefined ? { resultText: dto.resultText } : {}),
        ...(dto.resultFileUrls !== undefined ? { resultFileUrls: dto.resultFileUrls } : {}),
      });

      return em.findOneOrFail(LabTestOrder, {
        where: { id: labTestId },
      });
    });
  }

  private async loadOrThrow(examinationId: string): Promise<Examination> {
    const examination = await this.examinationsRepository.findOne({ where: { id: examinationId } });
    if (!examination) {
      throw new NotFoundException('Không tìm thấy phiếu khám');
    }
    return examination;
  }

  private requireMedicalRecordId(examination: Examination): string {
    if (!examination.medicalRecordId) {
      throw new ConflictException(
        'Phiếu khám này chưa gắn với hồ sơ bệnh án nào nên chưa thể kê đơn hay chỉ định xét nghiệm.',
      );
    }
    return examination.medicalRecordId;
  }
}
