import { Role } from '@/shared/common/enums/role.enum';
import { CustomersService } from './customers.service';

describe('R2-05 / P28b: CustomersService.findOne medicalRecordCount', () => {
  it('trả về medicalRecordCount khớp với số hồ sơ bệnh án của khách hàng', async () => {
    const customerQb = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({
        id: 'cust-1',
        customer_code: 'KH00001',
        phone: '0909123456',
        full_name: 'Nguyễn Thị Lan',
        avatar_url: '/default.png',
        email: 'lan@example.com',
        date_of_birth: null,
        address: null,
        note: null,
        active: true,
        created_at: '2026-01-01T00:00:00Z',
        pet_count: '2',
        last_visit_at: null,
      }),
    };
    const usersRepository = {
      findOne: jest.fn().mockResolvedValue({ id: 'cust-1', role: Role.PET_OWNER }),
      createQueryBuilder: jest.fn().mockReturnValue(customerQb),
    };
    const appointmentsQb = {
      innerJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ appointment_count: '3', completed_count: '2' }),
    };
    const medicalRecordsQb = {
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(4),
    };
    const invoicesRepository = {
      query: jest
        .fn()
        .mockResolvedValueOnce([{ clinic_count: '2', pos_count: '1', total_billed: '500000' }])
        .mockResolvedValueOnce([{ total_paid: '300000' }]),
    };

    const service = new CustomersService(
      usersRepository as never,
      {} as never,
      { createQueryBuilder: jest.fn().mockReturnValue(appointmentsQb) } as never,
      { createQueryBuilder: jest.fn().mockReturnValue(medicalRecordsQb) } as never,
      invoicesRepository as never,
    );

    const detail = await service.findOne('cust-1');

    expect(detail.medicalRecordCount).toBe(4);
    expect(detail.appointmentCount).toBe(3);
    expect(detail.completedAppointmentCount).toBe(2);
    expect(medicalRecordsQb.innerJoin).toHaveBeenCalledWith(
      'medicalRecord.appointment',
      'appointment',
    );
    expect(medicalRecordsQb.innerJoin).toHaveBeenCalledWith('medicalRecord.pet', 'pet');
    expect(medicalRecordsQb.where).toHaveBeenCalledWith('pet.ownerId = :ownerId', {
      ownerId: 'cust-1',
    });
  });
});
