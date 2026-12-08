import { RealtimeGateway } from '@/shared/realtime/realtime.gateway';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { Between, DataSource, In, Repository } from 'typeorm';
import { addMinutes, format } from 'date-fns';
import { Service } from '@/modules/catalog/domain/entities/service.entity';
import { Doctor } from '@/modules/identity/domain/entities/doctor.entity';
import { Branch } from '@/modules/organization/domain/entities/branch.entity';
import { Pet } from '@/modules/pets/domain/entities/pet.entity';
import { Appointment } from '@/modules/scheduling/domain/entities/appointment.entity';
import type { AppointmentPaymentSummary } from '@/modules/scheduling/domain/appointment-payment-summary';
import { DoctorBreak } from '@/modules/scheduling/domain/entities/doctor-break.entity';
import { InvoiceStatus } from '@/shared/common/enums/invoice-status.enum';
import { PaymentMethod } from '@/shared/common/enums/payment-method.enum';
import {
  AppointmentStatus,
  SLOT_BLOCKING_STATUSES,
  TERMINAL_APPOINTMENT_STATUSES,
  isValidAppointmentStatusTransition,
} from '@/shared/common/enums/appointment-status.enum';
import { NotificationType } from '@/shared/common/enums/notification.enum';
import { Role } from '@/shared/common/enums/role.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';
import { PaginationQueryDto } from '@/shared/common/dto/pagination-query.dto';
import { PaginatedResultDto } from '@/shared/common/dto/paginated-result.dto';
import {
  NotificationsService,
  OutboxService,
  StaffNotificationsService,
} from '@/modules/notification/application';
import type { DeliveryReport } from '@/modules/notification/application';
import { StaffNotificationType } from '@/shared/common/enums/staff-notification.enum';
import { PrescreeningService } from '@/modules/triage/application';
import { CreateBookingDto } from '@/modules/scheduling/presentation/dto/create-booking.dto';
import { UpdateAppointmentDto } from '@/modules/scheduling/presentation/dto/update-appointment.dto';
import { DoctorAbsenceDto } from '@/modules/scheduling/presentation/dto/doctor-absence.dto';
import {
  CancelAppointmentDto,
  MarkNoShowDto,
} from '@/modules/scheduling/presentation/dto/cancel-appointment.dto';
import {
  AvailabilityService,
  DayAvailability,
  MonthOverview,
  SlotInfo,
  SlotStatus,
  mergeDoctorDays,
  slotsCovering,
} from '@/modules/scheduling/application/availability.service';
import { PartyResolverService } from '@/modules/scheduling/application/party-resolver.service';
import { mapAppointmentOverlapError } from '@/modules/scheduling/domain/appointment-overlap';
import {
  SELF_BOOKING_TOO_SOON_MESSAGE,
  earliestSelfBookableStart,
} from '@/modules/scheduling/domain/booking-window';
import { startOfWeek } from 'date-fns';

const SORTABLE_COLUMNS = new Set(['startAt', 'endAt', 'status', 'priorityColor', 'createdAt']);

export interface SlotAppointmentDetail {
  id: string;
  petName: string;

  petBreedName: string | null;
  petSpeciesName: string | null;
  ownerName: string;
  ownerPhone: string;

  serviceName: string | null;
  commonSymptoms: Appointment['commonSymptoms'];
  otherSymptoms: string | null;
  priorityColor: Appointment['priorityColor'];
  status: AppointmentStatus;
}

export type SlotWithDetail = SlotInfo & { appointmentDetail?: SlotAppointmentDetail };

export interface DayAvailabilityWithDetail extends Omit<DayAvailability, 'slots'> {
  slots: SlotWithDetail[];
}

function stripToFreeBusy(days: DayAvailability[], minStartAt: Date): DayAvailability[] {
  return days.map((day) => ({
    ...day,
    slots: day.slots.map((slot) => ({
      start: slot.start,
      end: slot.end,
      startAt: slot.startAt,
      endAt: slot.endAt,
      status: slot.startAt.getTime() < minStartAt.getTime() ? SlotStatus.PAST : slot.status,
    })),
  }));
}

@Injectable()
export class AppointmentsService {
  constructor(
    @InjectRepository(Appointment) private readonly appointmentsRepository: Repository<Appointment>,
    @InjectRepository(Pet) private readonly petsRepository: Repository<Pet>,
    @InjectRepository(Doctor) private readonly doctorsRepository: Repository<Doctor>,
    @InjectRepository(Service) private readonly servicesRepository: Repository<Service>,
    @InjectRepository(Branch) private readonly branchesRepository: Repository<Branch>,
    @InjectRepository(DoctorBreak)
    private readonly doctorBreaksRepository: Repository<DoctorBreak>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly availabilityService: AvailabilityService,
    private readonly partyResolver: PartyResolverService,
    private readonly notificationsService: NotificationsService,
    private readonly outboxService: OutboxService,
    private readonly staffNotificationsService: StaffNotificationsService,
    private readonly prescreeningService: PrescreeningService,
    private readonly realtimeGateway: RealtimeGateway,
  ) {}

  async createBooking(dto: CreateBookingDto, bookedByUserId: string | null): Promise<Appointment> {
    return (await this.createBookingWithReport(dto, bookedByUserId)).appointment;
  }

  /**
   * Như `createBooking`, kèm kết quả gửi tin xác nhận (Zalo/Gmail) - trợ lý AI cần nó để
   * nói thật với khách là tin đã tới kênh nào, thay vì đoán theo việc khách có email hay
   * không.
   */
  async createBookingWithReport(
    dto: CreateBookingDto,
    bookedByUserId: string | null,
  ): Promise<{ appointment: Appointment; notifications: DeliveryReport | null }> {
    const branch = await this.branchesRepository.findOne({ where: { id: dto.branchId } });
    if (!branch) {
      throw new BadRequestException('Không tìm thấy chi nhánh');
    }

    const service = await this.servicesRepository.findOne({
      where: { id: dto.serviceId, active: true },
      relations: ['item'],
    });
    if (!service) {
      throw new BadRequestException('Dịch vụ đã chọn hiện không khả dụng');
    }

    const startAt = new Date(dto.startAt);
    const endAt = addMinutes(startAt, service.durationMinutes);

    if (bookedByUserId === null && startAt.getTime() < earliestSelfBookableStart().getTime()) {
      throw new BadRequestException(SELF_BOOKING_TOO_SOON_MESSAGE);
    }

    const doctor = dto.doctorId
      ? await this.doctorsRepository.findOne({ where: { id: dto.doctorId } })
      : await this.pickAvailableDoctor(dto.branchId, startAt, endAt);
    if (!doctor || doctor.branchId !== dto.branchId) {
      throw new BadRequestException('Bác sĩ đã chọn không làm việc tại chi nhánh này');
    }

    const owner = await this.partyResolver.resolveOwner(dto.phone, dto.ownerFullName, dto.email);
    const pet = await this.partyResolver.resolvePet(dto, owner);

    const appointment = await mapAppointmentOverlapError(() =>
      this.dataSource.transaction(async (manager) => {
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [doctor.id]);
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`pet:${pet.id}`]);

        await this.assertSlotIsFree(doctor.id, branch.id, startAt, endAt);
        await this.assertPetIsFree(pet.id, pet.name, startAt, endAt);

        const entity = manager.create(Appointment, {
          doctorId: doctor.id,
          branchId: branch.id,
          petId: pet.id,
          serviceId: service.id,
          bookedByUserId,
          startAt,
          endAt,
          status: AppointmentStatus.PENDING,
          commonSymptoms: dto.commonSymptoms ?? [],
          otherSymptoms: dto.otherSymptoms ?? null,
          photoUrls: dto.photoUrls ?? [],
          videoUrls: dto.videoUrls ?? [],
          address: dto.address ?? null,
        });
        const saved = await manager.save(entity);

        await this.outboxService.record(manager, {
          type: 'APPOINTMENT_CREATED',
          dedupeKey: `appt:${saved.id}:created`,
          payload: {
            appointmentId: saved.id,
            recipientPhone: owner.phone,
            message:
              `Nhắc lịch: ${pet.name} có lịch hẹn lúc ` +
              `${startAt.toLocaleString('vi-VN')}. Vui lòng đến đúng giờ.`,
          },
        });

        return saved;
      }),
    );

    await this.availabilityService.invalidateDoctorDay(doctor.id, branch.id, startAt);

    await this.notificationsService.scheduleAppointmentReminder({
      appointment,
      recipientPhone: owner.phone,
      recipientEmail: owner.email,
      petName: pet.name,
    });

    // Tin xác nhận không được làm hỏng một lịch hẹn ĐÃ lưu: lỗi nhà cung cấp đã nằm
    // trong DeliveryReport, còn lỗi bất ngờ (DB...) chỉ làm mất báo cáo, không mất lịch.
    const confirmationParams = {
      appointment,
      recipientPhone: owner.phone,
      recipientEmail: owner.email,
      petName: pet.name,
      branchName: branch.branchName,
      branchAddress: branch.address,
      serviceName: service.item?.itemName,
    };
    const notifications = await (
      appointment.status === AppointmentStatus.PENDING
        ? this.notificationsService.notifyBookingReceived(confirmationParams)
        : this.notificationsService.confirmAppointment(confirmationParams)
    ).catch(() => null);

    if (
      appointment.commonSymptoms.length > 0 ||
      appointment.otherSymptoms ||
      appointment.photoUrls.length > 0 ||
      appointment.videoUrls.length > 0
    ) {
      const petWithBreed = await this.petsRepository.findOne({
        where: { id: pet.id },
        relations: ['breed', 'breed.species'],
      });
      await this.prescreeningService.runForAppointmentSafely(appointment, petWithBreed!);
    }
    this.realtimeGateway.emitAppointmentChanged({
      appointmentId: appointment.id,
      branchId: appointment.branchId,
      doctorId: appointment.doctorId,
      date: format(appointment.startAt, 'yyyy-MM-dd'),
    });

    return { appointment: await this.findOne(appointment.id), notifications };
  }

  private async pickAvailableDoctor(
    branchId: string,
    startAt: Date,
    endAt: Date,
  ): Promise<Doctor | null> {
    const doctors = await this.doctorsRepository.find({ where: { branchId, active: true } });
    if (doctors.length === 0) return null;

    const candidates: { doctor: Doctor; load: number }[] = [];
    for (const doctor of doctors) {
      const day = await this.availabilityService.getDoctorDayAvailability(
        doctor.id,
        branchId,
        startAt,
      );

      const covered = slotsCovering(day.slots, startAt, endAt);
      if (!covered || !covered.every((slot) => slot.status === SlotStatus.FREE)) continue;

      const load = day.slots.filter((slot) => slot.status === SlotStatus.BOOKED).length;
      candidates.push({ doctor, load });
    }

    if (candidates.length === 0) {
      throw new ConflictException(
        'Không còn bác sĩ nào trống vào khung giờ này - vui lòng chọn giờ khác.',
      );
    }

    candidates.sort((a, b) => a.load - b.load);
    return candidates[0].doctor;
  }

  async findOne(id: string): Promise<Appointment> {
    const appointment = await this.appointmentsRepository.findOne({
      where: { id },

      relations: [
        'pet',
        'pet.owner',
        'pet.breed',
        'pet.breed.species',
        'doctor',
        'branch',
        'service',
        'service.item',
        'cancelledBy',
        'invoice',
      ],
    });
    if (!appointment) {
      throw new NotFoundException('Không tìm thấy lịch hẹn');
    }
    await this.attachPaymentSummaries([appointment]);
    return appointment;
  }

  async findOneForOwner(id: string, actor: AuthenticatedUser): Promise<Appointment> {
    const appointment = await this.findOne(id);
    if (appointment.pet.ownerId !== actor.userId) {
      throw new ForbiddenException('Bạn chỉ có thể xem lịch hẹn của mình');
    }
    return appointment;
  }

  async listForOwner(actor: AuthenticatedUser): Promise<Appointment[]> {
    const appointments = await this.appointmentsRepository.find({
      where: { pet: { ownerId: actor.userId } },
      relations: ['pet', 'doctor', 'branch', 'service', 'service.item', 'invoice'],
      order: { startAt: 'DESC' },
    });
    await this.attachPaymentSummaries(appointments);
    return appointments;
  }

  async listForStaff(
    query: PaginationQueryDto & {
      branchId?: string;
      doctorId?: string;
      status?: AppointmentStatus;

      date?: string;
    },
  ): Promise<PaginatedResultDto<Appointment>> {
    const qb = this.appointmentsRepository
      .createQueryBuilder('appointment')
      .leftJoinAndSelect('appointment.pet', 'pet')
      .leftJoinAndSelect('pet.owner', 'owner')
      .leftJoinAndSelect('appointment.doctor', 'doctor')
      .leftJoinAndSelect('appointment.branch', 'branch')
      .leftJoinAndSelect('appointment.service', 'service')
      .leftJoinAndSelect('service.item', 'item')
      .leftJoinAndSelect('appointment.invoice', 'invoice');

    if (query.branchId)
      qb.andWhere('appointment.branchId = :branchId', { branchId: query.branchId });
    if (query.doctorId)
      qb.andWhere('appointment.doctorId = :doctorId', { doctorId: query.doctorId });
    if (query.status) qb.andWhere('appointment.status = :status', { status: query.status });
    if (query.date) {
      qb.andWhere(
        "appointment.startAt >= CAST(:date AS date) AND appointment.startAt < CAST(:date AS date) + INTERVAL '1 day'",
        { date: query.date },
      );
    }

    const sortColumn = SORTABLE_COLUMNS.has(query.sortBy ?? '') ? query.sortBy! : 'startAt';
    qb.orderBy(`appointment.${sortColumn}`, query.sortOrder ?? 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit);

    const [data, total] = await qb.getManyAndCount();
    await this.attachPaymentSummaries(data);
    return new PaginatedResultDto(data, total, query.page, query.limit);
  }

  /**
   * Gắn tóm tắt thanh toán (`paymentSummary`) bằng 1 truy vấn tổng hợp duy nhất theo `invoice_id`
   * trên bảng `payments` (không N+1). Trả `null` nếu lịch hẹn chưa xuất hóa đơn.
   */
  private async attachPaymentSummaries(appointments: Appointment[]): Promise<void> {
    if (appointments.length === 0) return;

    const invoiceIds = Array.from(
      new Set(
        appointments
          .map((appointment) => appointment.invoice?.id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    );

    if (invoiceIds.length === 0) {
      for (const appointment of appointments) {
        appointment.paymentSummary = null;
      }
      return;
    }

    const rows: Array<{
      invoiceId: string;
      paidAmount: string | number;
      paymentMethods: string[] | null;
      lastPaidAt: Date | string | null;
      refundedAmount: string | number | null;
      lastRefundedAt: Date | string | null;
    }> = await this.dataSource.query(
      `
      SELECT
        p.invoice_id AS "invoiceId",
        COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'SUCCESS'), 0)::bigint AS "paidAmount",
        ARRAY_REMOVE(
          ARRAY_AGG(DISTINCT p.method::text) FILTER (WHERE p.status = 'SUCCESS'),
          NULL
        ) AS "paymentMethods",
        MAX(p.paid_at) FILTER (WHERE p.status = 'SUCCESS') AS "lastPaidAt",
        COALESCE(SUM(ABS(p.amount)) FILTER (WHERE p.status = 'REFUNDED'), 0)::bigint AS "refundedAmount",
        MAX(p.paid_at) FILTER (WHERE p.status = 'REFUNDED') AS "lastRefundedAt"
      FROM payments p
      WHERE p.invoice_id = ANY($1::uuid[])
        AND p.status IN ('SUCCESS', 'REFUNDED')
        AND p.deleted_at IS NULL
      GROUP BY p.invoice_id
      `,
      [invoiceIds],
    );

    const aggByInvoiceId = new Map(rows.map((row) => [row.invoiceId, row]));

    for (const appointment of appointments) {
      const invoice = appointment.invoice;
      if (!invoice) {
        appointment.paymentSummary = null;
        continue;
      }

      const agg = aggByInvoiceId.get(invoice.id);
      const totalAmount = Number(invoice.totalAmount ?? 0);
      const paidAmount = Number(agg?.paidAmount ?? 0);
      const aggregatedMethods = (agg?.paymentMethods ?? []).filter(Boolean) as PaymentMethod[];
      const paymentMethods =
        aggregatedMethods.length > 0
          ? aggregatedMethods
          : invoice.paymentMethod
            ? [invoice.paymentMethod]
            : [];
      const paymentMethod = invoice.paymentMethod ?? paymentMethods[0] ?? null;
      const remainingAmount =
        invoice.status === InvoiceStatus.CANCELLED || invoice.status === InvoiceStatus.REFUNDED
          ? 0
          : Math.max(0, totalAmount - paidAmount);
      const paidAt = invoice.paidAt ?? (agg?.lastPaidAt ? new Date(agg.lastPaidAt) : null);

      const summary: AppointmentPaymentSummary = {
        invoiceId: invoice.id,
        invoiceCode: invoice.invoiceCode,
        status: invoice.status,
        paymentMethod,
        paymentMethods,
        totalAmount,
        paidAmount,
        remainingAmount,
        paid: Boolean(invoice.paid),
        paidAt,
        refundedAmount: Number(agg?.refundedAmount ?? 0),
        refundedAt: agg?.lastRefundedAt ? new Date(agg.lastRefundedAt) : null,
      };
      appointment.paymentSummary = summary;
    }
  }

  async getWeekCalendar(
    branchId: string,
    doctorId: string | undefined,
    weekOf: Date,
    includeDetail: boolean,
  ): Promise<DayAvailability[] | DayAvailabilityWithDetail[]> {
    const weekStart = startOfWeek(weekOf, { weekStartsOn: 1 });

    const days = doctorId
      ? await this.availabilityService.getDoctorWeekAvailability(doctorId, branchId, weekStart)
      : await this.getBranchWeekAvailability(branchId, weekStart);

    return includeDetail && doctorId
      ? this.attachAppointmentDetail(days)
      : stripToFreeBusy(days, earliestSelfBookableStart());
  }

  private async getBranchWeekAvailability(
    branchId: string,
    weekStart: Date,
  ): Promise<DayAvailability[]> {
    const doctors = await this.doctorsRepository.find({ where: { branchId, active: true } });

    if (doctors.length === 0) {
      return Array.from({ length: 7 }, (_, offset) => {
        const date = new Date(weekStart);
        date.setDate(date.getDate() + offset);
        return {
          date: format(date, 'yyyy-MM-dd'),
          dayOfWeek: date.getDay(),
          isBranchOpen: false,
          slots: [],
        };
      });
    }

    const perDoctor = await Promise.all(
      doctors.map((doctor) =>
        this.availabilityService.getDoctorWeekAvailability(doctor.id, branchId, weekStart),
      ),
    );

    return Array.from({ length: 7 }, (_, dayIndex) => {
      const sameDayAcrossDoctors = perDoctor
        .map((week) => week[dayIndex])
        .filter((day): day is DayAvailability => !!day);
      return mergeDoctorDays(sameDayAcrossDoctors)!;
    });
  }

  async getDayCalendar(
    branchId: string,
    doctorId: string,
    date: Date,
  ): Promise<DayAvailabilityWithDetail> {
    const day = await this.availabilityService.getDoctorDayAvailability(doctorId, branchId, date);
    const [withDetail] = await this.attachAppointmentDetail([day]);
    return withDetail;
  }

  async getMonthCalendar(
    branchId: string,
    doctorId: string | undefined,
    monthOf: Date,
  ): Promise<MonthOverview> {
    return this.availabilityService.getMonthOverview(branchId, doctorId, monthOf);
  }

  private async attachAppointmentDetail(
    days: DayAvailability[],
  ): Promise<DayAvailabilityWithDetail[]> {
    const appointmentIds = days
      .flatMap((day) => day.slots)
      .filter((slot) => slot.status === SlotStatus.BOOKED && slot.appointmentId)
      .map((slot) => slot.appointmentId!);

    const byId = new Map<string, Appointment>();
    if (appointmentIds.length > 0) {
      const appointments = await this.appointmentsRepository.find({
        where: appointmentIds.map((id) => ({ id })),
        relations: [
          'pet',
          'pet.owner',
          'pet.breed',
          'pet.breed.species',
          'service',
          'service.item',
        ],
      });
      appointments.forEach((appointment) => byId.set(appointment.id, appointment));
    }

    return days.map((day) => ({
      ...day,
      slots: day.slots.map((slot): SlotWithDetail => {
        const appointment = slot.appointmentId ? byId.get(slot.appointmentId) : undefined;
        if (!appointment) {
          return slot;
        }
        return {
          ...slot,
          appointmentDetail: {
            id: appointment.id,
            petName: appointment.pet.name,
            petBreedName: appointment.pet.breed?.breedName ?? null,
            petSpeciesName: appointment.pet.breed?.species?.speciesName ?? null,
            ownerName: appointment.pet.owner.fullName,
            ownerPhone: appointment.pet.owner.phone,
            serviceName: appointment.service?.item?.itemName ?? null,
            commonSymptoms: appointment.commonSymptoms,
            otherSymptoms: appointment.otherSymptoms,
            priorityColor: appointment.priorityColor,
            status: appointment.status,
          },
        };
      }),
    }));
  }

  async update(
    id: string,
    dto: UpdateAppointmentDto,
    actor: AuthenticatedUser,
  ): Promise<Appointment> {
    const appointment = await this.findOne(id);

    if (dto.status === AppointmentStatus.CANCELLED || dto.status === AppointmentStatus.NO_SHOW) {
      throw new ConflictException(
        'Hủy lịch hoặc đánh dấu khách không đến phải thực hiện qua thao tác riêng để ghi lại lý do.',
      );
    }

    if (dto.status && !isValidAppointmentStatusTransition(appointment.status, dto.status)) {
      throw new ConflictException(
        `Không thể chuyển lịch hẹn từ trạng thái "${appointment.status}" sang "${dto.status}"`,
      );
    }
    if (
      (dto.startAt !== undefined || dto.doctorId !== undefined) &&
      TERMINAL_APPOINTMENT_STATUSES.has(appointment.status)
    ) {
      throw new ConflictException(
        `Không thể đổi lịch cho một lịch hẹn đã ở trạng thái kết thúc ("${appointment.status}")`,
      );
    }

    const reschedule = dto.startAt !== undefined || dto.doctorId !== undefined;

    if (reschedule) {
      const doctorId = dto.doctorId ?? appointment.doctorId;
      const doctor = await this.doctorsRepository.findOne({ where: { id: doctorId } });
      if (!doctor || doctor.branchId !== appointment.branchId) {
        throw new BadRequestException('Bác sĩ không làm việc tại chi nhánh của lịch hẹn này');
      }
      const service = await this.servicesRepository.findOne({
        where: { id: appointment.serviceId },
      });
      const startAt = dto.startAt ? new Date(dto.startAt) : appointment.startAt;
      const endAt = addMinutes(startAt, service?.durationMinutes ?? 30);

      await this.dataSource.transaction(async (manager) => {
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [doctorId]);
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `pet:${appointment.petId}`,
        ]);
        await this.assertSlotIsFree(doctorId, appointment.branchId, startAt, endAt, appointment.id);
        await this.assertPetIsFree(
          appointment.petId,
          appointment.pet?.name ?? 'Thú cưng',
          startAt,
          endAt,
          appointment.id,
        );
        await manager.update(Appointment, id, {
          doctorId,
          startAt,
          endAt,
          ...(dto.status ? { status: dto.status } : {}),
          ...(dto.priorityColor ? { priorityColor: dto.priorityColor } : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        });
      });

      await this.availabilityService.invalidateDoctorDay(
        appointment.doctorId,
        appointment.branchId,
        appointment.startAt,
      );
      await this.availabilityService.invalidateDoctorDay(doctorId, appointment.branchId, startAt);

      if (startAt.getTime() !== appointment.startAt.getTime()) {
        await this.notificationsService.cancelPendingReminders(appointment.id);
        await this.notificationsService.scheduleAppointmentReminder({
          appointment: { ...appointment, startAt } as Appointment,
          recipientPhone: appointment.pet.owner.phone,
          recipientEmail: appointment.pet.owner.email,
          petName: appointment.pet.name,
          isFollowUp: !!appointment.parentAppointmentId,
        });
      }
    } else {
      await this.appointmentsRepository.update(id, {
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.priorityColor ? { priorityColor: dto.priorityColor } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
      });
      if (dto.status) {
        await this.availabilityService.invalidateDoctorDay(
          appointment.doctorId,
          appointment.branchId,
          appointment.startAt,
        );
      }
    }

    const updated = await this.findOne(id);
    if (
      appointment.status !== AppointmentStatus.CONFIRMED &&
      updated.status === AppointmentStatus.CONFIRMED &&
      actor.role !== Role.PET_OWNER
    ) {
      await this.notificationsService
        .confirmAppointment({
          appointment: updated,
          recipientPhone: updated.pet.owner.phone,
          recipientEmail: updated.pet.owner.email,
          petName: updated.pet.name,
          branchName: updated.branch.branchName,
          branchAddress: updated.branch.address,
          serviceName: updated.service?.item?.itemName,
          isFollowUp: !!updated.parentAppointmentId,
        })
        .catch(() => null);
    } else {
      await this.notifyOwnerOfUpdate(updated, actor);
    }
    this.realtimeGateway.emitAppointmentChanged({
      appointmentId: updated.id,
      branchId: updated.branchId,
      doctorId: updated.doctorId,
      date: format(updated.startAt, 'yyyy-MM-dd'),
    });
    return updated;
  }

  async cancel(
    id: string,
    dto: CancelAppointmentDto,
    actor: AuthenticatedUser,
  ): Promise<Appointment> {
    if (actor.role === Role.PET_OWNER) {
      await this.findOneForOwner(id, actor);
    }
    return this.finishAbnormally(id, AppointmentStatus.CANCELLED, dto.reason.trim(), actor);
  }

  async markNoShow(id: string, dto: MarkNoShowDto, actor: AuthenticatedUser): Promise<Appointment> {
    const appointment = await this.findOne(id);
    if (
      appointment.status === AppointmentStatus.CHECKED_IN ||
      appointment.status === AppointmentStatus.IN_PROGRESS
    ) {
      throw new ConflictException(
        'Khách đã được tiếp nhận nên không thể đánh dấu "không đến" - hãy hủy lượt chờ nếu khách bỏ về.',
      );
    }

    return this.finishAbnormally(
      id,
      AppointmentStatus.NO_SHOW,
      dto.reason?.trim() || 'Khách không đến',
      actor,
    );
  }

  private async finishAbnormally(
    id: string,
    status: AppointmentStatus.CANCELLED | AppointmentStatus.NO_SHOW,
    reason: string,
    actor: AuthenticatedUser,
  ): Promise<Appointment> {
    const appointment = await this.findOne(id);

    if (TERMINAL_APPOINTMENT_STATUSES.has(appointment.status)) {
      throw new ConflictException(
        `Lịch hẹn đã ở trạng thái kết thúc ("${appointment.status}") - không thể thực hiện lại thao tác này.`,
      );
    }

    if (!isValidAppointmentStatusTransition(appointment.status, status)) {
      throw new ConflictException(
        `Không thể chuyển lịch hẹn từ trạng thái "${appointment.status}" sang "${status}"`,
      );
    }

    await this.appointmentsRepository.update(id, {
      status,
      cancelledByUserId: actor.userId,
      cancelledAt: new Date(),
      cancelReason: reason,
    });

    await this.availabilityService.invalidateDoctorDay(
      appointment.doctorId,
      appointment.branchId,
      appointment.startAt,
    );
    await this.notificationsService.cancelPendingReminders(id);

    const updated = await this.findOne(id);
    if (
      appointment.status !== AppointmentStatus.CONFIRMED &&
      updated.status === AppointmentStatus.CONFIRMED &&
      actor.role !== Role.PET_OWNER
    ) {
      await this.notificationsService
        .confirmAppointment({
          appointment: updated,
          recipientPhone: updated.pet.owner.phone,
          recipientEmail: updated.pet.owner.email,
          petName: updated.pet.name,
          branchName: updated.branch.branchName,
          branchAddress: updated.branch.address,
          serviceName: updated.service?.item?.itemName,
          isFollowUp: !!updated.parentAppointmentId,
        })
        .catch(() => null);
    } else {
      await this.notifyOwnerOfUpdate(updated, actor);
    }

    if (status === AppointmentStatus.CANCELLED) {
      await this.staffNotificationsService.notify(this.dataSource.manager, {
        type: StaffNotificationType.APPOINTMENT_CANCELLED,
        title: 'Lịch hẹn bị hủy',
        body:
          `${updated.pet?.name ?? 'Thú cưng'} — ${updated.service?.item?.itemName ?? 'dịch vụ'} ` +
          `lúc ${updated.startAt.toLocaleString('vi-VN')} đã bị hủy. Lý do: ${reason}`,
        link: `/staff/appointments/${id}`,
        branchId: updated.branchId,

        dedupeKey: `appt-cancelled:${id}`,
      });
    }

    return updated;
  }

  async handleDoctorAbsence(
    dto: DoctorAbsenceDto,
    actor: AuthenticatedUser,
  ): Promise<{
    doctorBreakId: string;
    total: number;
    reassigned: { appointmentId: string; newDoctorId: string; newDoctorName: string }[];
    unresolved: { appointmentId: string; startAt: Date; petName: string; ownerPhone: string }[];
  }> {
    const doctor = await this.doctorsRepository.findOne({ where: { id: dto.doctorId } });
    if (!doctor) {
      throw new BadRequestException('Không tìm thấy bác sĩ');
    }

    if (actor.role === Role.DOCTOR) {
      const ownDoctor = await this.doctorsRepository.findOne({ where: { userId: actor.userId } });
      if (!ownDoctor || ownDoctor.id !== doctor.id) {
        throw new ForbiddenException('Bác sĩ chỉ có thể báo nghỉ cho lịch của chính mình');
      }
    }

    const dayStart = new Date(`${dto.date}T00:00:00`);
    const dayEnd = new Date(`${dto.date}T23:59:59.999`);

    const doctorBreak = await this.doctorBreaksRepository.save(
      this.doctorBreaksRepository.create({
        doctorId: doctor.id,
        date: dto.date,

        startTime: '00:00',
        endTime: '23:59',
        reason: dto.reason?.trim() || 'Bác sĩ nghỉ đột xuất',
      }),
    );
    await this.availabilityService.invalidateDoctorDay(doctor.id, doctor.branchId, dayStart);

    const affected = await this.appointmentsRepository.find({
      where: {
        doctorId: doctor.id,
        status: In([AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED]),
        startAt: Between(dayStart, dayEnd),
      },
      relations: ['pet', 'pet.owner', 'service'],
      order: { startAt: 'ASC' },
    });

    const reassigned: { appointmentId: string; newDoctorId: string; newDoctorName: string }[] = [];
    const unresolved: {
      appointmentId: string;
      startAt: Date;
      petName: string;
      ownerPhone: string;
    }[] = [];

    for (const appointment of affected) {
      const replacement =
        dto.reassign === false ? null : await this.findReplacementDoctor(appointment, doctor.id);

      if (!replacement) {
        unresolved.push({
          appointmentId: appointment.id,
          startAt: appointment.startAt,
          petName: appointment.pet?.name ?? '',
          ownerPhone: appointment.pet?.owner?.phone ?? '',
        });
        continue;
      }

      try {
        await this.update(appointment.id, { doctorId: replacement.id }, actor);
        reassigned.push({
          appointmentId: appointment.id,
          newDoctorId: replacement.id,
          newDoctorName: replacement.fullName,
        });
      } catch {
        unresolved.push({
          appointmentId: appointment.id,
          startAt: appointment.startAt,
          petName: appointment.pet?.name ?? '',
          ownerPhone: appointment.pet?.owner?.phone ?? '',
        });
      }
    }

    if (unresolved.length > 0) {
      await this.staffNotificationsService.notify(this.dataSource.manager, {
        type: StaffNotificationType.APPOINTMENT_CANCELLED,
        title: `Bác sĩ nghỉ ngày ${dto.date} - còn ${unresolved.length} lịch cần xử lý`,
        body:
          `${doctor.fullName} nghỉ ngày ${dto.date}. Đã chuyển được ${reassigned.length}/${affected.length} ` +
          `ca sang bác sĩ khác; ${unresolved.length} ca chưa tìm được người thay, cần gọi khách để dời lịch.`,
        link: `/staff/calendar?branchId=${doctor.branchId}&date=${dto.date}`,
        branchId: doctor.branchId,
        dedupeKey: `doctor-absence:${doctor.id}:${dto.date}`,
      });
    }

    return { doctorBreakId: doctorBreak.id, total: affected.length, reassigned, unresolved };
  }

  async deleteDoctorAbsence(breakId: string, actor: AuthenticatedUser): Promise<void> {
    const doctorBreak = await this.doctorBreaksRepository.findOne({ where: { id: breakId } });
    if (!doctorBreak) {
      throw new NotFoundException('Không tìm thấy lịch nghỉ');
    }

    if (actor.role === Role.DOCTOR) {
      const ownDoctor = await this.doctorsRepository.findOne({ where: { userId: actor.userId } });
      if (!ownDoctor || ownDoctor.id !== doctorBreak.doctorId) {
        throw new ForbiddenException('Bác sĩ chỉ có thể hủy lịch nghỉ của chính mình');
      }
    }

    const doctor = await this.doctorsRepository.findOne({ where: { id: doctorBreak.doctorId } });
    await this.doctorBreaksRepository.remove(doctorBreak);
    if (doctor) {
      await this.availabilityService.invalidateDoctorDay(
        doctorBreak.doctorId,
        doctor.branchId,
        new Date(`${doctorBreak.date}T00:00:00`),
      );
    }
  }

  private async findReplacementDoctor(
    appointment: Appointment,
    absentDoctorId: string,
  ): Promise<Doctor | null> {
    const candidates = await this.doctorsRepository.find({
      where: { branchId: appointment.branchId, active: true },
    });

    const scored: { doctor: Doctor; load: number }[] = [];

    for (const candidate of candidates) {
      if (candidate.id === absentDoctorId) continue;
      const day = await this.availabilityService.getDoctorDayAvailability(
        candidate.id,
        appointment.branchId,
        appointment.startAt,
      );
      const covered = slotsCovering(day.slots, appointment.startAt, appointment.endAt);
      if (!covered || !covered.every((slot) => slot.status === SlotStatus.FREE)) continue;

      scored.push({
        doctor: candidate,
        load: day.slots.filter((slot) => slot.status === SlotStatus.BOOKED).length,
      });
    }

    scored.sort((a, b) => a.load - b.load);
    return scored[0]?.doctor ?? null;
  }

  async scheduleFollowUp(
    parentId: string,
    dto: Pick<CreateBookingDto, 'doctorId' | 'branchId' | 'serviceId' | 'startAt'>,
    actor: AuthenticatedUser,
  ): Promise<Appointment> {
    const parent = await this.findOne(parentId);
    const doctor = await this.doctorsRepository.findOne({ where: { id: dto.doctorId } });
    if (!doctor || doctor.branchId !== dto.branchId) {
      throw new BadRequestException('Bác sĩ đã chọn không làm việc tại chi nhánh này');
    }
    const service = await this.servicesRepository.findOne({
      where: { id: dto.serviceId },
      relations: ['item'],
    });
    if (!service) {
      throw new BadRequestException('Dịch vụ đã chọn hiện không khả dụng');
    }

    const startAt = new Date(dto.startAt);
    const endAt = addMinutes(startAt, service.durationMinutes);

    const appointment = await this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [doctor.id]);
      await this.assertSlotIsFree(doctor.id, dto.branchId, startAt, endAt);
      const entity = manager.create(Appointment, {
        doctorId: doctor.id,
        branchId: dto.branchId,
        petId: parent.petId,
        serviceId: service.id,
        bookedByUserId: actor.userId,
        parentAppointmentId: parent.id,
        startAt,
        endAt,
        status: AppointmentStatus.PENDING,
        commonSymptoms: [],
        photoUrls: [],
      });
      return manager.save(entity);
    });

    await this.availabilityService.invalidateDoctorDay(doctor.id, dto.branchId, startAt);

    const created = await this.findOne(appointment.id);
    const owner = created.pet.owner;

    // Lịch tái khám do bác sĩ/lễ tân đặt: khách cần biết NGAY (Zalo + Gmail) và được nhắc
    // lại trước giờ hẹn - trước đây nhánh này không gửi gì cả.
    await this.notificationsService.scheduleAppointmentReminder({
      appointment: created,
      recipientPhone: owner.phone,
      recipientEmail: owner.email,
      petName: created.pet.name,
      isFollowUp: true,
    });
    await this.notificationsService
      .confirmAppointment({
        appointment: created,
        recipientPhone: owner.phone,
        recipientEmail: owner.email,
        petName: created.pet.name,
        branchName: created.branch.branchName,
        branchAddress: created.branch.address,
        serviceName: service.item?.itemName,
        isFollowUp: true,
      })
      .catch(() => null);

    this.realtimeGateway.emitAppointmentChanged({
      appointmentId: created.id,
      branchId: created.branchId,
      doctorId: created.doctorId,
      date: format(created.startAt, 'yyyy-MM-dd'),
    });

    return created;
  }

  /**
   * Lịch còn hiệu lực của MỘT bé giao với khoảng [startAt, endAt) - dù với bác sĩ nào. Trợ lý AI
   * dùng để không đề xuất giờ bé đã có hẹn; đặt lịch dùng để chặn hẳn.
   */
  async findPetConflicts(
    petId: string,
    startAt: Date,
    endAt: Date,
    excludeAppointmentId?: string,
  ): Promise<Appointment[]> {
    const qb = this.appointmentsRepository
      .createQueryBuilder('appointment')
      .leftJoinAndSelect('appointment.service', 'service')
      .leftJoinAndSelect('service.item', 'item')
      .where('appointment.petId = :petId', { petId })
      .andWhere('appointment.status IN (:...statuses)', { statuses: SLOT_BLOCKING_STATUSES })
      .andWhere('appointment.startAt < :endAt AND appointment.endAt > :startAt', { startAt, endAt })
      .orderBy('appointment.startAt', 'ASC');
    if (excludeAppointmentId) {
      qb.andWhere('appointment.id != :excludeId', { excludeId: excludeAppointmentId });
    }
    return qb.getMany();
  }

  /** Một bé không thể có mặt ở hai lịch khám cùng lúc (kể cả với hai bác sĩ khác nhau). */
  private async assertPetIsFree(
    petId: string,
    petName: string,
    startAt: Date,
    endAt: Date,
    excludeAppointmentId?: string,
  ): Promise<void> {
    const [conflict] = await this.findPetConflicts(petId, startAt, endAt, excludeAppointmentId);
    if (conflict) {
      const service = conflict.service?.item?.itemName;
      throw new ConflictException(
        `${petName} đã có lịch hẹn${service ? ` ${service}` : ''} lúc ` +
          `${format(conflict.startAt, 'HH:mm dd/MM/yyyy')} - không thể đặt trùng giờ. ` +
          'Vui lòng chọn khung giờ khác.',
      );
    }
  }

  private async assertSlotIsFree(
    doctorId: string,
    branchId: string,
    startAt: Date,
    endAt: Date,
    excludeAppointmentId?: string,
  ): Promise<void> {
    if (startAt.getTime() < Date.now()) {
      throw new BadRequestException('Không thể đặt lịch hẹn vào thời điểm trong quá khứ');
    }

    const overlapping = await this.appointmentsRepository
      .createQueryBuilder('appointment')
      .where('appointment.doctorId = :doctorId', { doctorId })
      .andWhere('appointment.status IN (:...statuses)', { statuses: SLOT_BLOCKING_STATUSES })
      .andWhere('appointment.startAt < :endAt AND appointment.endAt > :startAt', { startAt, endAt })
      .andWhere(excludeAppointmentId ? 'appointment.id != :excludeId' : '1=1', {
        excludeId: excludeAppointmentId,
      })
      .getExists();

    if (overlapping) {
      throw new ConflictException('Khung giờ này vừa được đặt — vui lòng chọn khung giờ khác');
    }

    const day = await this.availabilityService.getDoctorDayAvailability(
      doctorId,
      branchId,
      startAt,
    );

    const covered = slotsCovering(day.slots, startAt, endAt);
    if (!covered) {
      throw new BadRequestException(
        'Thời gian này nằm ngoài giờ làm việc hoặc trong giờ nghỉ của bác sĩ',
      );
    }

    for (const slot of covered) {
      if (slot.status === SlotStatus.FREE) continue;
      if (slot.status === SlotStatus.BOOKED) {
        if (slot.appointmentId === excludeAppointmentId) continue;
        throw new ConflictException('Khung giờ này vừa được đặt — vui lòng chọn khung giờ khác');
      }
      throw new BadRequestException(
        'Thời gian này nằm ngoài giờ làm việc hoặc trong giờ nghỉ của bác sĩ',
      );
    }
  }

  private async notifyOwnerOfUpdate(
    appointment: Appointment,
    actor: AuthenticatedUser,
  ): Promise<void> {
    if (actor.role === Role.PET_OWNER) return;

    const label = appointment.priorityColor ? ` Mức độ ưu tiên: ${appointment.priorityColor}.` : '';
    const message =
      appointment.status === AppointmentStatus.CANCELLED
        ? `Lịch hẹn cho ${appointment.pet.name} đã bị hủy.`
        : `Lịch hẹn cho ${appointment.pet.name} đã được cập nhật. Thời gian: ${appointment.startAt.toLocaleString('vi-VN')}.${label}`;

    await this.notificationsService.notifyNow({
      appointment,
      type:
        appointment.status === AppointmentStatus.CANCELLED
          ? NotificationType.APPOINTMENT_CANCELLED
          : NotificationType.APPOINTMENT_UPDATED,
      recipientPhone: appointment.pet.owner.phone,
      recipientEmail: appointment.pet.owner.email,
      message,
    });
  }
}
