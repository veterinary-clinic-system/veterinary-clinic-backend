import { InvoiceStatus } from '@/shared/common/enums/invoice-status.enum';
import { PaymentMethod } from '@/shared/common/enums/payment-method.enum';
import { Role } from '@/shared/common/enums/role.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';
import { AppointmentsService } from './appointments.service';

describe('AppointmentsService paymentSummary (FIX-11)', () => {
  const owner: AuthenticatedUser = {
    userId: 'owner-1',
    phone: '0900000001',
    role: Role.PET_OWNER,
    branchId: null,
  };

  function setup() {
    const qb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn(),
    };
    const appointmentsRepository = {
      findOne: jest.fn(),
      find: jest.fn(),
      createQueryBuilder: jest.fn(() => qb),
    };
    const dataSource = {
      query: jest.fn(),
    };
    const service = new AppointmentsService(
      appointmentsRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      dataSource as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, appointmentsRepository, qb, dataSource };
  }

  it('trả paymentSummary = null và không chạy truy vấn payments khi lịch hẹn chưa có hóa đơn', async () => {
    const { service, appointmentsRepository, dataSource } = setup();
    appointmentsRepository.findOne.mockResolvedValue({
      id: 'appt-1',
      pet: { ownerId: owner.userId },
      invoice: null,
    });

    const result = await service.findOneForOwner('appt-1', owner);

    expect(result.paymentSummary).toBeNull();
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('listForOwner gom tổng hợp payments bằng đúng 1 query duy nhất cho nhiều lịch hẹn (không N+1)', async () => {
    const { service, appointmentsRepository, dataSource } = setup();
    const paidAt = new Date('2026-12-01T09:00:00.000Z');
    appointmentsRepository.find.mockResolvedValue([
      {
        id: 'appt-paid',
        invoice: {
          id: 'inv-1',
          invoiceCode: 'HD000001',
          status: InvoiceStatus.PAID,
          paymentMethod: PaymentMethod.QR,
          totalAmount: 350_000,
          paid: true,
          paidAt,
        },
      },
      {
        id: 'appt-partial',
        invoice: {
          id: 'inv-2',
          invoiceCode: 'HD000002',
          status: InvoiceStatus.PARTIALLY_PAID,
          paymentMethod: PaymentMethod.CASH,
          totalAmount: 500_000,
          paid: false,
          paidAt: null,
        },
      },
      {
        id: 'appt-no-invoice',
        invoice: null,
      },
    ]);

    dataSource.query.mockResolvedValue([
      {
        invoiceId: 'inv-1',
        paidAmount: '350000',
        paymentMethods: [PaymentMethod.QR],
        lastPaidAt: paidAt,
      },
      {
        invoiceId: 'inv-2',
        paidAmount: '200000',
        paymentMethods: [PaymentMethod.CASH, PaymentMethod.QR],
        lastPaidAt: new Date('2026-12-01T10:00:00.000Z'),
      },
    ]);

    const list = await service.listForOwner(owner);

    expect(dataSource.query).toHaveBeenCalledTimes(1);
    expect(dataSource.query.mock.calls[0][1]).toEqual([['inv-1', 'inv-2']]);
    expect(list[0].paymentSummary).toEqual({
      invoiceId: 'inv-1',
      invoiceCode: 'HD000001',
      status: InvoiceStatus.PAID,
      paymentMethod: PaymentMethod.QR,
      paymentMethods: [PaymentMethod.QR],
      totalAmount: 350_000,
      paidAmount: 350_000,
      remainingAmount: 0,
      paid: true,
      paidAt,
      refundedAmount: 0,
      refundedAt: null,
    });
    expect(list[1].paymentSummary).toEqual({
      invoiceId: 'inv-2',
      invoiceCode: 'HD000002',
      status: InvoiceStatus.PARTIALLY_PAID,
      paymentMethod: PaymentMethod.CASH,
      paymentMethods: [PaymentMethod.CASH, PaymentMethod.QR],
      totalAmount: 500_000,
      paidAmount: 200_000,
      remainingAmount: 300_000,
      paid: false,
      paidAt: new Date('2026-12-01T10:00:00.000Z'),
      refundedAmount: 0,
      refundedAt: null,
    });
    expect(list[2].paymentSummary).toBeNull();
  });

  it('listForStaff left-join invoice và gắn paymentSummary bằng 1 query', async () => {
    const { service, qb, dataSource } = setup();
    qb.getManyAndCount.mockResolvedValue([
      [
        {
          id: 'appt-cancelled-inv',
          invoice: {
            id: 'inv-3',
            invoiceCode: 'HD000003',
            status: InvoiceStatus.CANCELLED,
            paymentMethod: null,
            totalAmount: 120_000,
            paid: false,
            paidAt: null,
          },
        },
      ],
      1,
    ]);
    dataSource.query.mockResolvedValue([]);

    const page = await service.listForStaff({ page: 1, limit: 20 });

    expect(qb.leftJoinAndSelect).toHaveBeenCalledWith('appointment.invoice', 'invoice');
    expect(dataSource.query).toHaveBeenCalledTimes(1);
    expect(page.data[0].paymentSummary).toEqual({
      invoiceId: 'inv-3',
      invoiceCode: 'HD000003',
      status: InvoiceStatus.CANCELLED,
      paymentMethod: null,
      paymentMethods: [],
      totalAmount: 120_000,
      paidAmount: 0,
      remainingAmount: 0,
      paid: false,
      paidAt: null,
      refundedAmount: 0,
      refundedAt: null,
    });
  });
});
