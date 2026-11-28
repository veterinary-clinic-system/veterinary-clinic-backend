import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { InventoryService } from '@/modules/catalog/application';
import { Medication } from '@/modules/catalog/domain/entities/medication.entity';
import { MedicalRecord } from '@/modules/clinical/domain/entities/medical-record.entity';
import { PrescriptionItem } from '@/modules/clinical/domain/entities/prescription-item.entity';
import { Prescription } from '@/modules/clinical/domain/entities/prescription.entity';
import { Appointment } from '@/modules/scheduling/domain/entities/appointment.entity';
import {
  InventoryReferenceType,
  InventoryTransactionType,
} from '@/shared/common/enums/inventory-transaction-type.enum';
import {
  EDITABLE_PRESCRIPTION_STATUSES,
  PrescriptionStatus,
  isValidPrescriptionStatusTransition,
} from '@/shared/common/enums/prescription-status.enum';
import { PaginatedResultDto } from '@/shared/common/dto/paginated-result.dto';
import { CreatePrescriptionDto } from '@/modules/clinical/presentation/dto/create-prescription.dto';
import { PrescriptionItemDto } from '@/modules/clinical/presentation/dto/prescription-item.dto';
import { QueryPrescriptionsDto } from '@/modules/clinical/presentation/dto/query-prescriptions.dto';
import { UpdatePrescriptionDto } from '@/modules/clinical/presentation/dto/update-prescription.dto';
import { lockEditableMedicalRecord } from './medical-record-guard.util';

const DETAIL_RELATIONS = ['items', 'items.medication', 'items.medication.item'];
const SORTABLE_COLUMNS = new Set(['createdAt', 'updatedAt', 'dispensedAt']);

export interface PrescriptionItemStock {
  prescriptionItemId: string;
  medicationId: string;
  medicationName: string;

  requested: number;

  availableQuantity: number;
  insufficientStock: boolean;
}

export interface PrescriptionView {
  prescription: Prescription;
  branchId: string;
  stockCheck: PrescriptionItemStock[];

  hasInsufficientStock: boolean;
}

@Injectable()
export class PrescriptionsService {
  constructor(
    @InjectRepository(Prescription)
    private readonly prescriptionsRepository: Repository<Prescription>,
    private readonly inventoryService: InventoryService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async create(
    medicalRecordId: string,
    dto: CreatePrescriptionDto,
    manager?: EntityManager,
  ): Promise<PrescriptionView> {
    const createWithManager = async (em: EntityManager): Promise<Prescription> => {
      await lockEditableMedicalRecord(em, medicalRecordId);
      await this.assertMedicationsExist(em, dto.items);

      return em.save(
        em.create(Prescription, {
          medicalRecordId,
          notes: dto.notes ?? null,
          status: PrescriptionStatus.PRESCRIBED,
          items: dto.items.map((item) => em.create(PrescriptionItem, this.toItemColumns(item))),
        }),
      );
    };

    const prescription = manager
      ? await createWithManager(manager)
      : await this.dataSource.transaction(createWithManager);

    return this.viewOf(prescription.id);
  }

  async findAll(query: QueryPrescriptionsDto): Promise<PaginatedResultDto<Prescription>> {
    const qb = this.prescriptionsRepository
      .createQueryBuilder('prescription')
      .leftJoinAndSelect('prescription.items', 'item')
      .leftJoinAndSelect('item.medication', 'medication')
      .leftJoinAndSelect('medication.item', 'catalogItem')
      .innerJoin('medical_records', 'record', 'record.id = prescription.medical_record_id')
      .innerJoin('appointments', 'appointment', 'appointment.id = record.appointment_id');

    if (query.status) {
      qb.andWhere('prescription.status = :status', { status: query.status });
    }
    if (query.medicalRecordId) {
      qb.andWhere('prescription.medicalRecordId = :medicalRecordId', {
        medicalRecordId: query.medicalRecordId,
      });
    }
    if (query.petId) {
      qb.andWhere('record.pet_id = :petId', { petId: query.petId });
    }
    if (query.branchId) {
      qb.andWhere('appointment.branch_id = :branchId', { branchId: query.branchId });
    }

    const sortBy = query.sortBy && SORTABLE_COLUMNS.has(query.sortBy) ? query.sortBy : 'createdAt';

    const defaultOrder = query.status === PrescriptionStatus.PRESCRIBED ? 'ASC' : 'DESC';
    qb.orderBy(`prescription.${sortBy}`, query.sortOrder ?? defaultOrder)
      .skip((query.page - 1) * query.limit)
      .take(query.limit);

    const [data, total] = await qb.getManyAndCount();
    return new PaginatedResultDto(data, total, query.page, query.limit);
  }

  async findOne(id: string): Promise<PrescriptionView> {
    return this.viewOf(id);
  }

  async findByMedicalRecord(medicalRecordId: string): Promise<Prescription[]> {
    return this.prescriptionsRepository.find({
      where: { medicalRecordId },
      relations: DETAIL_RELATIONS,
      order: { createdAt: 'ASC' },
    });
  }

  async update(id: string, dto: UpdatePrescriptionDto): Promise<PrescriptionView> {
    await this.dataSource.transaction(async (em) => {
      const existing = await em.findOne(Prescription, { where: { id } });
      if (!existing) {
        throw new NotFoundException('Không tìm thấy đơn thuốc');
      }

      await lockEditableMedicalRecord(em, existing.medicalRecordId);

      const prescription = await em.findOne(Prescription, { where: { id } });
      if (!prescription) {
        throw new NotFoundException('Không tìm thấy đơn thuốc');
      }
      if (!EDITABLE_PRESCRIPTION_STATUSES.has(prescription.status)) {
        throw new ConflictException(
          `Đơn thuốc đang ở trạng thái ${prescription.status}, không sửa được nữa`,
        );
      }

      if (dto.items) {
        await this.assertMedicationsExist(em, dto.items);
        await em.delete(PrescriptionItem, { prescriptionId: id });
        await em.save(
          dto.items.map((item) =>
            em.create(PrescriptionItem, { prescriptionId: id, ...this.toItemColumns(item) }),
          ),
        );
      }
      if (dto.notes !== undefined) {
        await em.update(Prescription, { id }, { notes: dto.notes });
      }
    });

    return this.viewOf(id);
  }

  async startDispensing(id: string): Promise<PrescriptionView> {
    await this.transitionTo(id, PrescriptionStatus.DISPENSING);
    return this.viewOf(id);
  }

  async cancel(id: string): Promise<PrescriptionView> {
    await this.dataSource.transaction(async (em) => {
      const existing = await em.findOne(Prescription, { where: { id } });
      if (!existing) {
        throw new NotFoundException('Không tìm thấy đơn thuốc');
      }

      await lockEditableMedicalRecord(em, existing.medicalRecordId);

      const prescription = await em.findOne(Prescription, { where: { id } });
      if (!prescription) {
        throw new NotFoundException('Không tìm thấy đơn thuốc');
      }
      if (!isValidPrescriptionStatusTransition(prescription.status, PrescriptionStatus.CANCELLED)) {
        throw new ConflictException(
          `Không thể chuyển đơn thuốc từ ${prescription.status} sang ${PrescriptionStatus.CANCELLED}`,
        );
      }
      await em.update(Prescription, { id }, { status: PrescriptionStatus.CANCELLED });
    });

    return this.viewOf(id);
  }

  async dispense(id: string, dispensedByUserId?: string): Promise<PrescriptionView> {
    await this.dataSource.transaction(async (em) => {
      await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`prescription:${id}`]);

      const prescription = await em.findOne(Prescription, {
        where: { id },
        relations: DETAIL_RELATIONS,
      });
      if (!prescription) {
        throw new NotFoundException('Không tìm thấy đơn thuốc');
      }
      if (prescription.status === PrescriptionStatus.DISPENSED) {
        throw new ConflictException('Đơn thuốc này đã được cấp phát rồi');
      }
      if (!isValidPrescriptionStatusTransition(prescription.status, PrescriptionStatus.DISPENSED)) {
        throw new ConflictException(
          `Không thể cấp phát đơn đang ở trạng thái ${prescription.status}`,
        );
      }

      const branchId = await this.branchIdOf(em, prescription.medicalRecordId);
      const items = prescription.items ?? [];
      if (items.length === 0) {
        throw new ConflictException('Đơn thuốc không có dòng nào để cấp phát');
      }

      const shortages: string[] = [];
      for (const item of items) {
        const available = await this.inventoryService.getAvailable(
          item.medication.itemId,
          branchId,
          em,
        );
        if (available < item.quantity) {
          shortages.push(
            `${item.medication.item.itemName}: cần ${item.quantity}, khả dụng ${available}`,
          );
        }
      }
      if (shortages.length > 0) {
        throw new ConflictException(`Không đủ tồn kho để cấp phát - ${shortages.join('; ')}`);
      }

      for (const item of items) {
        await this.inventoryService.issue(
          {
            itemId: item.medication.itemId,
            branchId,
            quantity: item.quantity,
            type: InventoryTransactionType.DISPENSE,
            referenceType: InventoryReferenceType.PRESCRIPTION,
            referenceId: prescription.id,
            performedByUserId: dispensedByUserId ?? null,
            note: `Cap phat theo don thuoc ${prescription.id}`,
          },
          em,
        );
      }

      await em.update(
        Prescription,
        { id },
        {
          status: PrescriptionStatus.DISPENSED,
          dispensedByUserId: dispensedByUserId ?? null,
          dispensedAt: new Date(),
        },
      );
    });

    return this.viewOf(id);
  }

  private async transitionTo(id: string, next: PrescriptionStatus): Promise<void> {
    const prescription = await this.loadOrThrow(id);
    if (!isValidPrescriptionStatusTransition(prescription.status, next)) {
      throw new ConflictException(
        `Không thể chuyển đơn thuốc từ ${prescription.status} sang ${next}`,
      );
    }
    await this.prescriptionsRepository.update({ id }, { status: next });
  }

  private async loadOrThrow(id: string): Promise<Prescription> {
    const prescription = await this.prescriptionsRepository.findOne({
      where: { id },
      relations: DETAIL_RELATIONS,
    });
    if (!prescription) {
      throw new NotFoundException('Không tìm thấy đơn thuốc');
    }
    return prescription;
  }

  private async viewOf(id: string): Promise<PrescriptionView> {
    const prescription = await this.loadOrThrow(id);
    const branchId = await this.branchIdOf(this.dataSource.manager, prescription.medicalRecordId);

    const stockCheck: PrescriptionItemStock[] = [];
    for (const item of prescription.items ?? []) {
      const availableQuantity = await this.inventoryService.getAvailable(
        item.medication.itemId,
        branchId,
      );
      stockCheck.push({
        prescriptionItemId: item.id,
        medicationId: item.medicationId,
        medicationName: item.medication.item.itemName,
        requested: item.quantity,
        availableQuantity,
        insufficientStock: availableQuantity < item.quantity,
      });
    }

    return {
      prescription,
      branchId,
      stockCheck,
      hasInsufficientStock: stockCheck.some((line) => line.insufficientStock),
    };
  }

  private async branchIdOf(em: EntityManager, medicalRecordId: string): Promise<string> {
    const record = await em.findOne(MedicalRecord, { where: { id: medicalRecordId } });
    if (!record) {
      throw new NotFoundException('Không tìm thấy hồ sơ bệnh án');
    }
    const appointment = await em.findOne(Appointment, { where: { id: record.appointmentId } });
    if (!appointment) {
      throw new NotFoundException('Không tìm thấy lịch hẹn của hồ sơ bệnh án này');
    }
    return appointment.branchId;
  }

  private async assertMedicationsExist(
    em: EntityManager,
    items: readonly PrescriptionItemDto[],
  ): Promise<void> {
    const medicationIds = [...new Set(items.map((item) => item.medicationId))];
    const medications = await em.find(Medication, { where: { id: In(medicationIds) } });
    if (medications.length !== medicationIds.length) {
      const found = new Set(medications.map((m) => m.id));
      const missing = medicationIds.filter((medicationId) => !found.has(medicationId));
      throw new NotFoundException(`Không tìm thấy thuốc: ${missing.join(', ')}`);
    }
  }

  private toItemColumns(item: PrescriptionItemDto) {
    if (item.quantity <= 0) {
      throw new BadRequestException('Số lượng thuốc phải là số nguyên dương');
    }
    return {
      medicationId: item.medicationId,
      quantity: item.quantity,
      dosage: item.dosage,
      frequency: item.frequency ?? null,
      durationDays: item.durationDays,
      route: item.route,
      instructions: item.instructions ?? null,
    };
  }
}
