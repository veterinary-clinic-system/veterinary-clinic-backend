import { ConflictException } from '@nestjs/common';
import { QueueService } from './queue.service';
import { DayAvailability, SlotInfo, SlotStatus } from './availability.service';
import { Appointment } from '@/modules/scheduling/domain/entities/appointment.entity';
import { QueueEntry } from '@/modules/scheduling/domain/entities/queue-entry.entity';
import { AppointmentStatus } from '@/shared/common/enums/appointment-status.enum';
import { PriorityColor } from '@/shared/common/enums/priority-color.enum';
import { QueueSource, QueueStatus } from '@/shared/common/enums/queue-status.enum';
import { Role } from '@/shared/common/enums/role.enum';
import { StaffNotificationType } from '@/shared/common/enums/staff-notification.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';
import { EmergencyRedOverbookAndNotification1811000000000 } from '@/shared/database/migrations/1811000000000-EmergencyRedOverbookAndNotification';

describe('QueueService emergency RED overbook & single notification (BUG-14 BE)', () => {
  const NOW = new Date(2026, 11, 1, 10, 0, 0);
  const TODAY = '2026-12-01';
  const ACTOR: AuthenticatedUser = {
    userId: 'staff-1',
    phone: '0900000001',
    role: Role.RECEPTIONIST,
    branchId: 'branch-1',
  };

  beforeAll(() => jest.useFakeTimers());
  afterAll(() => jest.useRealTimers());
  beforeEach(() => jest.setSystemTime(NOW));

  function makeSlots(statuses: SlotStatus[]): SlotInfo[] {
    return statuses.map((status, idx) => {
      const hour = 10 + Math.floor(idx / 2);
      const min = (idx % 2) * 30;
      const start = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
      const endTotal = hour * 60 + min + 30;
      const end = `${String(Math.floor(endTotal / 60)).padStart(2, '0')}:${String(endTotal % 60).padStart(2, '0')}`;
      return {
        start,
        end,
        startAt: new Date(`${TODAY}T${start}:00`),
        endAt: new Date(`${TODAY}T${end}:00`),
        status,
      };
    });
  }

  function buildHarness(options?: {
    doctors?: { id: string; branchId: string; active: boolean }[];
    doctorSlots?: Record<string, SlotStatus[]>;
    activeAppointmentsForLoad?: { id: string; doctorId: string }[];
    slotConflictExists?: boolean;
  }) {
    const doctors = options?.doctors ?? [
      { id: 'doc-1', branchId: 'branch-1', active: true },
      { id: 'doc-2', branchId: 'branch-1', active: true },
    ];
    const doctorSlots = options?.doctorSlots ?? {
      'doc-1': [SlotStatus.BOOKED, SlotStatus.BOOKED],
      'doc-2': [SlotStatus.BOOKED, SlotStatus.BOOKED],
    };

    let storedEntry: QueueEntry | null = null;
    const createdAppointments: Partial<Appointment>[] = [];

    const txManager = {
      query: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn().mockImplementation((entity) => {
        if (entity === QueueEntry) {
          return {
            select: jest.fn().mockReturnThis(),
            withDeleted: jest.fn().mockReturnThis(),
            where: jest.fn().mockReturnThis(),
            andWhere: jest.fn().mockReturnThis(),
            getRawOne: jest.fn().mockResolvedValue({ max: '4' }),
          };
        }
        return {
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getExists: jest.fn().mockResolvedValue(options?.slotConflictExists ?? true),
        };
      }),
      create: jest.fn((entity, data) => ({ ...data })),
      save: jest.fn(async (entity: Record<string, unknown>) => {
        if ('ticketNumber' in entity) {
          storedEntry = {
            id: 'entry-red-1',
            ...entity,
          } as unknown as QueueEntry;
          return storedEntry;
        }
        const savedAppt = { id: `appt-${createdAppointments.length + 1}`, ...entity };
        createdAppointments.push(savedAppt);
        return savedAppt;
      }),
      update: jest.fn(async (entity, id, patch: Record<string, unknown>) => {
        if (entity === QueueEntry && storedEntry && storedEntry.id === id) {
          storedEntry = { ...storedEntry, ...patch } as QueueEntry;
        }
        return { affected: 1 };
      }),
      findOne: jest.fn().mockResolvedValue(null),
    };

    const queueRepository = {
      findOne: jest.fn(async (query: { where: { id?: string; petId?: string } }) => {
        if (query.where.id && storedEntry && query.where.id === storedEntry.id) {
          return {
            ...storedEntry,
            pet: { id: 'pet-1', name: 'Milo' },
            service: { id: 'service-1', durationMinutes: 30 },
          };
        }
        return null;
      }),
    };

    const appointmentsRepository = {
      findOne: jest.fn(),
      find: jest.fn(async (query: { where: { doctorId?: unknown } }) => {
        if (query?.where?.doctorId && options?.activeAppointmentsForLoad) {
          return options.activeAppointmentsForLoad;
        }
        return [];
      }),
    };

    const doctorsRepository = {
      findOne: jest.fn(
        async ({ where: { id } }: { where: { id: string } }) =>
          doctors.find((d) => d.id === id) ?? null,
      ),
      find: jest.fn().mockResolvedValue(doctors),
    };

    const servicesRepository = {
      findOne: jest.fn().mockResolvedValue({ id: 'service-1', durationMinutes: 30, active: true }),
    };

    const branchesRepository = {
      findOne: jest.fn().mockResolvedValue({ id: 'branch-1' }),
    };

    const dataSource = {
      manager: txManager,
      transaction: jest.fn((cb: (m: typeof txManager) => Promise<unknown>) => cb(txManager)),
    };

    const availabilityService = {
      getDoctorDayAvailability: jest.fn(
        async (doctorId: string) =>
          ({
            date: TODAY,
            dayOfWeek: NOW.getDay(),
            isBranchOpen: true,
            slots: makeSlots(doctorSlots[doctorId] ?? [SlotStatus.BOOKED]),
          }) satisfies DayAvailability,
      ),
      invalidateDoctorDay: jest.fn().mockResolvedValue(undefined),
    };

    const partyResolver = {
      resolveOwner: jest.fn().mockResolvedValue({ id: 'owner-1' }),
      resolvePet: jest.fn().mockResolvedValue({ id: 'pet-1', name: 'Milo' }),
    };

    const appointmentsService = {
      update: jest.fn(),
    };

    const realtimeGateway = {
      emitQueueChanged: jest.fn(),
      emitQueueEmergencyRed: jest.fn(),
      emitAppointmentChanged: jest.fn(),
    };

    const staffNotificationsService = {
      notify: jest.fn().mockResolvedValue(2),
    };

    const service = new QueueService(
      queueRepository as never,
      appointmentsRepository as never,
      doctorsRepository as never,
      servicesRepository as never,
      branchesRepository as never,
      dataSource as never,
      availabilityService as never,
      partyResolver as never,
      appointmentsService as never,
      realtimeGateway as never,
      staffNotificationsService as never,
    );

    return {
      service,
      txManager,
      queueRepository,
      appointmentsRepository,
      doctorsRepository,
      availabilityService,
      realtimeGateway,
      staffNotificationsService,
      createdAppointments,
      setStoredEntry: (entry: QueueEntry) => {
        storedEntry = entry;
      },
    };
  }

  describe('createWalkIn with explicit doctorId', () => {
    it('overbooks immediately at now for RED walk-in when doctor has no free slot and emits emergency alert exactly once', async () => {
      const { service, realtimeGateway, staffNotificationsService, createdAppointments } =
        buildHarness({
          doctorSlots: { 'doc-1': [SlotStatus.BOOKED, SlotStatus.BOOKED] },
          slotConflictExists: true,
        });

      const result = await service.createWalkIn(
        {
          branchId: 'branch-1',
          serviceId: 'service-1',
          doctorId: 'doc-1',
          phone: '0912345678',
          petId: 'pet-1',
          priorityColor: PriorityColor.RED,
        },
        ACTOR,
      );

      expect(result.doctorId).toBe('doc-1');
      expect(result.status).toBe(QueueStatus.ASSIGNED);
      expect(createdAppointments).toHaveLength(1);
      expect(createdAppointments[0]).toMatchObject({
        doctorId: 'doc-1',
        priorityColor: PriorityColor.RED,
        startAt: NOW,
      });

      expect(realtimeGateway.emitQueueEmergencyRed).toHaveBeenCalledTimes(1);
      expect(realtimeGateway.emitQueueEmergencyRed).toHaveBeenCalledWith({
        branchId: 'branch-1',
        doctorId: 'doc-1',
        queueEntryId: 'entry-red-1',
        petName: 'Milo',
        ticketNumber: 5,
      });
      expect(staffNotificationsService.notify).toHaveBeenCalledTimes(1);
      expect(staffNotificationsService.notify).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          type: StaffNotificationType.EMERGENCY_RED,
          branchId: 'branch-1',
          link: '/staff/queue?branchId=branch-1',
          dedupeKey: 'emergency-red:entry-red-1',
        }),
      );
    });

    it('still throws 409 ConflictException for non-RED walk-in when doctor has no free slot', async () => {
      const { service, realtimeGateway, staffNotificationsService } = buildHarness({
        doctorSlots: { 'doc-1': [SlotStatus.BOOKED, SlotStatus.BOOKED] },
      });

      await expect(
        service.createWalkIn(
          {
            branchId: 'branch-1',
            serviceId: 'service-1',
            doctorId: 'doc-1',
            phone: '0912345678',
            petId: 'pet-1',
            priorityColor: PriorityColor.YELLOW,
          },
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(realtimeGateway.emitQueueEmergencyRed).not.toHaveBeenCalled();
      expect(staffNotificationsService.notify).not.toHaveBeenCalled();
    });
  });

  describe('createWalkIn without doctorId (autoAssign)', () => {
    it('emits emergency alert exactly once when candidate free slot is found for RED walk-in', async () => {
      const { service, realtimeGateway, staffNotificationsService } = buildHarness({
        doctorSlots: {
          'doc-1': [SlotStatus.BOOKED, SlotStatus.BOOKED],
          'doc-2': [SlotStatus.FREE, SlotStatus.FREE],
        },
        slotConflictExists: false,
      });

      const result = await service.createWalkIn(
        {
          branchId: 'branch-1',
          serviceId: 'service-1',
          phone: '0912345678',
          petId: 'pet-1',
          priorityColor: PriorityColor.RED,
        },
        ACTOR,
      );

      expect(result.doctorId).toBe('doc-2');
      expect(realtimeGateway.emitQueueEmergencyRed).toHaveBeenCalledTimes(1);
      expect(staffNotificationsService.notify).toHaveBeenCalledTimes(1);
    });

    it('overbooks least-loaded active doctor at now when all doctors are full and emits alert exactly once (no double emit)', async () => {
      const { service, realtimeGateway, staffNotificationsService, createdAppointments } =
        buildHarness({
          doctorSlots: {
            'doc-1': [SlotStatus.BOOKED, SlotStatus.BOOKED],
            'doc-2': [SlotStatus.BOOKED, SlotStatus.BOOKED],
          },
          activeAppointmentsForLoad: [
            { id: 'a1', doctorId: 'doc-1' },
            { id: 'a2', doctorId: 'doc-1' },
            { id: 'a3', doctorId: 'doc-2' },
          ],
          slotConflictExists: true,
        });

      const result = await service.createWalkIn(
        {
          branchId: 'branch-1',
          serviceId: 'service-1',
          phone: '0912345678',
          petId: 'pet-1',
          priorityColor: PriorityColor.RED,
        },
        ACTOR,
      );

      // doc-2 has load 1 < doc-1 load 2
      expect(result.doctorId).toBe('doc-2');
      expect(createdAppointments).toHaveLength(1);
      expect(createdAppointments[0]).toMatchObject({
        doctorId: 'doc-2',
        priorityColor: PriorityColor.RED,
        startAt: NOW,
      });
      expect(realtimeGateway.emitQueueEmergencyRed).toHaveBeenCalledTimes(1);
      expect(staffNotificationsService.notify).toHaveBeenCalledTimes(1);
    });

    it('keeps RED entry WAITING and emits emergency alert exactly once when branch has zero active doctors', async () => {
      const { service, realtimeGateway, staffNotificationsService } = buildHarness({
        doctors: [],
      });

      const result = await service.createWalkIn(
        {
          branchId: 'branch-1',
          serviceId: 'service-1',
          phone: '0912345678',
          petId: 'pet-1',
          priorityColor: PriorityColor.RED,
        },
        ACTOR,
      );

      expect(result.status).toBe(QueueStatus.WAITING);
      expect(result.doctorId).toBeNull();
      expect(realtimeGateway.emitQueueEmergencyRed).toHaveBeenCalledTimes(1);
      expect(staffNotificationsService.notify).toHaveBeenCalledTimes(1);
    });
  });

  describe('checkIn with RED priority', () => {
    it('passes appointment.pet.name into notifyEmergencyRed and notifies once', async () => {
      const { service, appointmentsRepository, realtimeGateway, staffNotificationsService } =
        buildHarness();

      appointmentsRepository.findOne.mockResolvedValue({
        id: 'appt-red-1',
        branchId: 'branch-1',
        petId: 'pet-1',
        pet: { id: 'pet-1', name: 'Bông' },
        doctorId: 'doc-1',
        serviceId: 'service-1',
        status: AppointmentStatus.CONFIRMED,
        priorityColor: PriorityColor.RED,
        commonSymptoms: [],
        otherSymptoms: null,
        photoUrls: [],
        videoUrls: [],
        startAt: NOW,
      });

      await service.checkIn({ appointmentId: 'appt-red-1' }, ACTOR);

      expect(realtimeGateway.emitQueueEmergencyRed).toHaveBeenCalledTimes(1);
      expect(realtimeGateway.emitQueueEmergencyRed).toHaveBeenCalledWith(
        expect.objectContaining({
          branchId: 'branch-1',
          petName: 'Bông',
          ticketNumber: 5,
        }),
      );
      expect(staffNotificationsService.notify).toHaveBeenCalledTimes(1);
    });
  });

  describe('update status / priority transitions', () => {
    it('emits emergency alert ONLY when upgrading from non-RED to RED', async () => {
      const { service, setStoredEntry, realtimeGateway, staffNotificationsService } =
        buildHarness();

      setStoredEntry({
        id: 'entry-red-1',
        branchId: 'branch-1',
        petId: 'pet-1',
        doctorId: 'doc-1',
        appointmentId: null,
        serviceId: 'service-1',
        queueDate: TODAY,
        ticketNumber: 7,
        status: QueueStatus.ASSIGNED,
        source: QueueSource.WALK_IN,
        priorityColor: PriorityColor.YELLOW,
      } as QueueEntry);

      await service.update('entry-red-1', { priorityColor: PriorityColor.RED }, ACTOR);

      expect(realtimeGateway.emitQueueEmergencyRed).toHaveBeenCalledTimes(1);
      expect(staffNotificationsService.notify).toHaveBeenCalledTimes(1);
    });

    it('does NOT re-emit emergency alert when moving an already-RED entry to IN_ROOM/DONE/CANCELLED', async () => {
      const { service, setStoredEntry, realtimeGateway, staffNotificationsService } =
        buildHarness();

      setStoredEntry({
        id: 'entry-red-1',
        branchId: 'branch-1',
        petId: 'pet-1',
        doctorId: 'doc-1',
        appointmentId: null,
        serviceId: 'service-1',
        queueDate: TODAY,
        ticketNumber: 7,
        status: QueueStatus.ASSIGNED,
        source: QueueSource.WALK_IN,
        priorityColor: PriorityColor.RED,
      } as QueueEntry);

      await service.update('entry-red-1', { status: QueueStatus.IN_ROOM }, ACTOR);
      await service.update('entry-red-1', { status: QueueStatus.DONE }, ACTOR);

      expect(realtimeGateway.emitQueueEmergencyRed).not.toHaveBeenCalled();
      expect(staffNotificationsService.notify).not.toHaveBeenCalled();
    });
  });

  describe('EmergencyRedOverbookAndNotification1811000000000 migration', () => {
    it('adds EMERGENCY_RED enum value and exempts RED appointments from appointment_no_overlap in up() and restores in down()', async () => {
      const migration = new EmergencyRedOverbookAndNotification1811000000000();
      const query = jest.fn().mockResolvedValue(undefined);
      const queryRunner = { query } as never;

      await migration.up(queryRunner);
      const upSql = query.mock.calls.map(([sql]) => String(sql)).join('\n');
      expect(upSql).toContain(
        `ALTER TYPE "staff_notifications_type_enum" ADD VALUE IF NOT EXISTS 'EMERGENCY_RED'`,
      );
      expect(upSql).toContain(
        `ALTER TABLE "appointments" DROP CONSTRAINT IF EXISTS "appointment_no_overlap"`,
      );
      expect(upSql).toContain(
        `WHERE ("status" NOT IN ('CANCELLED', 'NO_SHOW') AND "deleted_at" IS NULL AND ("priority_color" IS NULL OR "priority_color" <> 'RED'))`,
      );

      query.mockClear();
      await migration.down(queryRunner);
      const downSql = query.mock.calls.map(([sql]) => String(sql)).join('\n');
      expect(downSql).toContain(
        `ALTER TABLE "appointments" DROP CONSTRAINT IF EXISTS "appointment_no_overlap"`,
      );
      expect(downSql).toContain(
        `WHERE ("status" NOT IN ('CANCELLED', 'NO_SHOW') AND "deleted_at" IS NULL)`,
      );
      expect(downSql).not.toContain(`priority_color`);
    });
  });
});
