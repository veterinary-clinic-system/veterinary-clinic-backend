import { AvailabilityService, DayAvailability, SlotStatus } from './availability.service';
import { AppointmentStatus } from '@/shared/common/enums/appointment-status.enum';

describe('AvailabilityService.getDoctorWeekAvailability (BUG-07)', () => {
  // Monday 2026-12-07 -> Sunday 2026-12-13
  const WEEK_START = new Date(2026, 11, 7, 0, 0, 0);

  function createService() {
    const operatingHoursRepository = { find: jest.fn() };
    const doctorShiftsRepository = { find: jest.fn() };
    const doctorBreaksRepository = { find: jest.fn() };
    const appointmentsRepository = { find: jest.fn() };
    const redis = {
      get: jest.fn(),
      mget: jest.fn(),
      set: jest.fn().mockResolvedValue('OK'),
      del: jest.fn().mockResolvedValue(1),
    };

    const service = new AvailabilityService(
      operatingHoursRepository as never,
      doctorShiftsRepository as never,
      doctorBreaksRepository as never,
      appointmentsRepository as never,
      redis as never,
    );

    return {
      service,
      operatingHoursRepository,
      doctorShiftsRepository,
      doctorBreaksRepository,
      appointmentsRepository,
      redis,
    };
  }

  it('batches cold 7-day week into 1 Redis mget and at most 4 DB queries', async () => {
    const {
      service,
      operatingHoursRepository,
      doctorShiftsRepository,
      doctorBreaksRepository,
      appointmentsRepository,
      redis,
    } = createService();

    redis.mget.mockResolvedValue(Array(7).fill(null));
    // Open Mon (1) and Tue (2) 08:00-10:00; other days closed
    operatingHoursRepository.find.mockResolvedValue([
      { branchId: 'branch-1', dayOfWeek: 1, openTime: '08:00', closeTime: '10:00' },
      { branchId: 'branch-1', dayOfWeek: 2, openTime: '08:00', closeTime: '10:00' },
    ]);
    doctorShiftsRepository.find.mockResolvedValue([
      { doctorId: 'doctor-1', dayOfWeek: 1, startTime: '08:00', endTime: '09:30', active: true },
      { doctorId: 'doctor-1', dayOfWeek: 2, startTime: '08:00', endTime: '10:00', active: true },
    ]);
    doctorBreaksRepository.find.mockResolvedValue([
      { doctorId: 'doctor-1', date: '2026-12-07', startTime: '08:30', endTime: '09:00' },
    ]);
    appointmentsRepository.find.mockResolvedValue([
      {
        id: 'appt-1',
        doctorId: 'doctor-1',
        status: AppointmentStatus.CONFIRMED,
        startAt: new Date('2026-12-08T09:00:00'),
        endAt: new Date('2026-12-08T09:30:00'),
      },
      {
        id: 'appt-cancelled',
        doctorId: 'doctor-1',
        status: AppointmentStatus.CANCELLED,
        startAt: new Date('2026-12-08T08:00:00'),
        endAt: new Date('2026-12-08T08:30:00'),
      },
    ]);

    const week = await service.getDoctorWeekAvailability('doctor-1', 'branch-1', WEEK_START);

    expect(week).toHaveLength(7);
    expect(redis.mget).toHaveBeenCalledTimes(1);
    expect(redis.mget).toHaveBeenCalledWith(
      'availability:branch-1:doctor-1:2026-12-07',
      'availability:branch-1:doctor-1:2026-12-08',
      'availability:branch-1:doctor-1:2026-12-09',
      'availability:branch-1:doctor-1:2026-12-10',
      'availability:branch-1:doctor-1:2026-12-11',
      'availability:branch-1:doctor-1:2026-12-12',
      'availability:branch-1:doctor-1:2026-12-13',
    );

    // Exactly 4 batched DB queries instead of 7 * 4 = 28
    expect(operatingHoursRepository.find).toHaveBeenCalledTimes(1);
    expect(doctorShiftsRepository.find).toHaveBeenCalledTimes(1);
    expect(doctorBreaksRepository.find).toHaveBeenCalledTimes(1);
    expect(appointmentsRepository.find).toHaveBeenCalledTimes(1);

    // Monday: 08:00 FREE, 08:30 BREAK, 09:00 FREE, 09:30 OFF_SHIFT
    expect(week[0].date).toBe('2026-12-07');
    expect(week[0].isBranchOpen).toBe(true);
    expect(week[0].slots.map((s) => s.status)).toEqual([
      SlotStatus.FREE,
      SlotStatus.BREAK,
      SlotStatus.FREE,
      SlotStatus.OFF_SHIFT,
    ]);

    // Tuesday: 08:00 FREE (cancelled ignored), 08:30 FREE, 09:00 BOOKED, 09:30 FREE
    expect(week[1].date).toBe('2026-12-08');
    expect(week[1].slots.map((s) => s.status)).toEqual([
      SlotStatus.FREE,
      SlotStatus.FREE,
      SlotStatus.BOOKED,
      SlotStatus.FREE,
    ]);
    expect(week[1].slots[2].appointmentId).toBe('appt-1');

    // Wednesday..Sunday closed
    for (let i = 2; i < 7; i++) {
      expect(week[i].isBranchOpen).toBe(false);
      expect(week[i].slots).toEqual([]);
    }

    // All 7 computed days cached
    expect(redis.set).toHaveBeenCalledTimes(7);
  });

  it('executes zero DB queries when all 7 days hit Redis cache', async () => {
    const {
      service,
      operatingHoursRepository,
      doctorShiftsRepository,
      doctorBreaksRepository,
      appointmentsRepository,
      redis,
    } = createService();

    const cachedDays: DayAvailability[] = Array.from({ length: 7 }, (_, i) => {
      const dateStr = `2026-12-${String(7 + i).padStart(2, '0')}`;
      return {
        date: dateStr,
        dayOfWeek: (1 + i) % 7,
        isBranchOpen: true,
        slots: [
          {
            start: '08:00',
            end: '08:30',
            startAt: new Date(`${dateStr}T08:00:00`),
            endAt: new Date(`${dateStr}T08:30:00`),
            status: SlotStatus.FREE,
          },
        ],
      };
    });
    redis.mget.mockResolvedValue(cachedDays.map((day) => JSON.stringify(day)));

    const week = await service.getDoctorWeekAvailability('doctor-1', 'branch-1', WEEK_START);

    expect(week).toHaveLength(7);
    expect(week[0].slots[0].startAt).toBeInstanceOf(Date);
    expect(operatingHoursRepository.find).not.toHaveBeenCalled();
    expect(doctorShiftsRepository.find).not.toHaveBeenCalled();
    expect(doctorBreaksRepository.find).not.toHaveBeenCalled();
    expect(appointmentsRepository.find).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('only queries DB for cache-missed days on partial cache hit and preserves order', async () => {
    const {
      service,
      operatingHoursRepository,
      doctorShiftsRepository,
      doctorBreaksRepository,
      appointmentsRepository,
      redis,
    } = createService();

    const cachedMonday: DayAvailability = {
      date: '2026-12-07',
      dayOfWeek: 1,
      isBranchOpen: true,
      slots: [
        {
          start: '08:00',
          end: '08:30',
          startAt: new Date('2026-12-07T08:00:00'),
          endAt: new Date('2026-12-07T08:30:00'),
          status: SlotStatus.BREAK,
        },
      ],
    };

    // Hit on day 0, miss on days 1..6
    redis.mget.mockResolvedValue([
      JSON.stringify(cachedMonday),
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    operatingHoursRepository.find.mockResolvedValue([
      { branchId: 'branch-1', dayOfWeek: 2, openTime: '08:00', closeTime: '08:30' },
    ]);
    doctorShiftsRepository.find.mockResolvedValue([
      { doctorId: 'doctor-1', dayOfWeek: 2, startTime: '08:00', endTime: '08:30', active: true },
    ]);
    doctorBreaksRepository.find.mockResolvedValue([]);
    appointmentsRepository.find.mockResolvedValue([]);

    const week = await service.getDoctorWeekAvailability('doctor-1', 'branch-1', WEEK_START);

    expect(week).toHaveLength(7);
    expect(week[0].slots[0].status).toBe(SlotStatus.BREAK);
    expect(week[1].slots[0].status).toBe(SlotStatus.FREE);
    expect(operatingHoursRepository.find).toHaveBeenCalledTimes(1);
    expect(doctorShiftsRepository.find).toHaveBeenCalledTimes(1);
    expect(doctorBreaksRepository.find).toHaveBeenCalledTimes(1);
    expect(appointmentsRepository.find).toHaveBeenCalledTimes(1);
    // Only the 6 missed days are written back to Redis
    expect(redis.set).toHaveBeenCalledTimes(6);
  });
});
