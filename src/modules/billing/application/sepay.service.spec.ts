import {
  BadRequestException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InvoiceStatus } from '@/shared/common/enums/invoice-status.enum';
import { PaymentMethod } from '@/shared/common/enums/payment-method.enum';
import { PaymentStatus } from '@/shared/common/enums/payment-status.enum';
import { SepayReconciliationStatus } from '@/shared/common/enums/sepay-reconciliation-status.enum';
import { Invoice } from '@/modules/billing/domain/entities/invoice.entity';
import { Payment } from '@/modules/billing/domain/entities/payment.entity';
import { SepayTransaction } from '@/modules/billing/domain/entities/sepay-transaction.entity';
import { SepayService } from './sepay.service';

const configValues: Record<string, string> = {
  'payment.sepay.accountNumber': '0123456789',
  'payment.sepay.bankCode': 'VCB',
  'payment.sepay.apiKey': 'test-webhook-key',
  'payment.sepay.qrEndpoint': 'https://vietqr.app/img',
  'payment.sepay.transferPrefix': 'VETAI',
};

function createService(overrides: Record<string, unknown> = {}) {
  const invoicesRepository = {
    findOne: jest.fn().mockResolvedValue({
      id: 'invoice-1',
      invoiceCode: 'HD000001',
      status: InvoiceStatus.PENDING,
    }),
  };
  const paymentsRepository = {
    findOne: jest.fn(),
    update: jest.fn(),
  };
  const paymentsService = {
    balanceOf: jest.fn().mockResolvedValue({ outstandingAmount: 100_000 }),
    record: jest.fn(),
    syncStatus: jest.fn(),
  };
  const realtimeService = { publish: jest.fn(), watch: jest.fn() };
  const staffNotificationsService = { notify: jest.fn().mockResolvedValue(1) };
  const configService = { get: jest.fn((key: string) => configValues[key]) };
  const manager = {
    query: jest.fn(),
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn((_entity, value) => value),
    save: jest.fn(async (value) => ({ id: 'reconciliation-1', ...value })),
    update: jest.fn(),
  };
  const dataSource = { transaction: jest.fn((work) => work(manager)) };

  const dependencies = {
    invoicesRepository,
    paymentsRepository,
    sepayTransactionsRepository: { find: jest.fn() },
    dataSource,
    paymentsService,
    realtimeService,
    staffNotificationsService,
    configService,
    manager,
    ...overrides,
  };
  const service = new SepayService(
    dependencies.invoicesRepository as never,
    dependencies.paymentsRepository as never,
    dependencies.sepayTransactionsRepository as never,
    dependencies.dataSource as never,
    dependencies.paymentsService as never,
    dependencies.realtimeService as never,
    dependencies.staffNotificationsService as never,
    dependencies.configService as never,
  );
  return { service, ...dependencies };
}

const webhook = {
  id: '92704',
  gateway: 'Vietcombank',
  transactionDate: '2026-09-15 12:00:00',
  accountNumber: '0123456789',
  code: 'VETAIHD000001',
  content: 'VETAIHD000001 chuyen tien',
  transferType: 'in' as const,
  transferAmount: 100_000,
  referenceCode: 'FT123',
};

describe('SepayService', () => {
  it('rejects an invalid webhook API key', () => {
    const { service } = createService();
    expect(() => service.assertWebhookAuthorized('Apikey wrong-key')).toThrow(
      UnauthorizedException,
    );
    expect(() => service.assertWebhookAuthorized('Apikey test-webhook-key')).not.toThrow();
  });

  it('only creates a QR for the full outstanding amount', async () => {
    const { service, manager } = createService();
    manager.findOne.mockImplementation(async (entity) =>
      entity === Invoice
        ? { id: 'invoice-1', invoiceCode: 'HD000001', status: InvoiceStatus.PENDING }
        : undefined,
    );
    await expect(service.createQrTicket('invoice-1', 50_000)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('puts an amount mismatch into the manual reconciliation queue', async () => {
    const { service, manager } = createService();
    const pending = {
      id: 'payment-1',
      invoiceId: 'invoice-1',
      amount: 100_000,
      method: PaymentMethod.QR,
      status: PaymentStatus.PENDING,
      referenceCode: 'VETAIHD000001',
      invoice: { id: 'invoice-1', invoiceCode: 'HD000001', branchId: 'branch-1' },
    };
    manager.findOne.mockImplementation(async (entity) =>
      entity === SepayTransaction ? null : undefined,
    );
    manager.find.mockResolvedValue([pending]);

    const result = await service.handleWebhook({ ...webhook, transferAmount: 99_000 });

    expect(result.matched).toBe(false);
    expect(manager.update).not.toHaveBeenCalled();
    expect(manager.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: SepayReconciliationStatus.NEEDS_REVIEW,
        reviewReason: 'AMOUNT_MISMATCH',
        invoiceId: 'invoice-1',
      }),
    );
  });

  it('settles exactly one pending ticket and publishes a realtime update', async () => {
    const { service, manager, paymentsRepository, paymentsService, realtimeService } =
      createService();
    const invoice = { id: 'invoice-1', invoiceCode: 'HD000001', branchId: 'branch-1' };
    const pending = {
      id: 'payment-1',
      invoiceId: invoice.id,
      amount: 100_000,
      method: PaymentMethod.QR,
      status: PaymentStatus.PENDING,
      referenceCode: 'VETAIHD000001',
      invoice,
    };
    manager.findOne.mockImplementation(async (entity) =>
      entity === SepayTransaction ? null : undefined,
    );
    manager.find.mockResolvedValue([pending]);
    paymentsRepository.findOne.mockResolvedValue({
      ...pending,
      status: PaymentStatus.SUCCESS,
      paidAt: new Date('2026-09-15T05:00:00.000Z'),
    });

    const result = await service.handleWebhook(webhook);

    expect(result.matched).toBe(true);
    expect(manager.update).toHaveBeenCalledWith(
      Payment,
      'payment-1',
      expect.objectContaining({ status: PaymentStatus.SUCCESS, referenceCode: 'sepay:92704' }),
    );
    expect(paymentsService.syncStatus).toHaveBeenCalledWith(manager, 'invoice-1');
    expect(realtimeService.publish).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'payment-1', status: PaymentStatus.SUCCESS }),
    );
  });

  it('returns the existing result when SePay retries the same transaction', async () => {
    const { service, manager } = createService();
    manager.findOne.mockImplementation(async (entity) =>
      entity === SepayTransaction
        ? {
            id: 'reconciliation-1',
            status: SepayReconciliationStatus.MATCHED,
            paymentId: 'payment-1',
          }
        : undefined,
    );

    const result = await service.handleWebhook(webhook);

    expect(result).toEqual({
      matched: true,
      paymentId: 'payment-1',
      reconciliationId: 'reconciliation-1',
    });
    expect(manager.find).not.toHaveBeenCalled();
  });

  describe('bảo vệ chống số tài khoản SePay mẫu (BUG-10b)', () => {
    afterEach(() => jest.restoreAllMocks());

    it.each(['0000000001', 'YOUR_BANK_ACCOUNT_NUMBER', '0123456789'])(
      'ném 500 InternalServerErrorException trên production khi accountNumber là %s',
      async (accountNumber) => {
        const configService = {
          get: jest.fn(
            (key: string) =>
              ({
                ...configValues,
                'app.nodeEnv': 'production',
                'payment.sepay.accountNumber': accountNumber,
              })[key],
          ),
        };
        const { service, dataSource } = createService({ configService });

        await expect(service.createQrTicket('invoice-1')).rejects.toBeInstanceOf(
          InternalServerErrorException,
        );
        expect(() => service.transferContentFor('HD000001')).toThrow(InternalServerErrorException);
        expect(dataSource.transaction).not.toHaveBeenCalled();
      },
    );

    it('sinh URL qr.sepay.vn thật cho Techcombank 3693299999 kèm bankName trên production (FIX-10)', async () => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const configService = {
        get: jest.fn(
          (key: string) =>
            ({
              ...configValues,
              'app.nodeEnv': 'production',
              'payment.sepay.accountNumber': '3693299999',
              'payment.sepay.bankCode': 'TCB',
              'payment.sepay.qrEndpoint': 'https://qr.sepay.vn/img',
              'payment.sepay.transferPrefix': 'VETCARE',
            })[key],
        ),
      };
      const { service, manager, paymentsService } = createService({ configService });
      manager.findOne.mockImplementation(async (entity) =>
        entity === Invoice
          ? { id: 'invoice-1', invoiceCode: 'HD000001', status: InvoiceStatus.PENDING }
          : null,
      );
      paymentsService.balanceOf.mockResolvedValue({ paidAmount: 0, outstandingAmount: 250_000 });
      paymentsService.record.mockResolvedValue({ id: 'payment-1' });

      const ticket = await service.createQrTicket('invoice-1');

      expect(ticket).toMatchObject({
        accountNumber: '3693299999',
        bankCode: 'TCB',
        bankName: 'Techcombank',
        transferContent: 'VETCAREHD000001',
        qrImageUrl:
          'https://qr.sepay.vn/img?acc=3693299999&bank=TCB&amount=250000&des=VETCAREHD000001&template=compact',
      });
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('chấp nhận số tài khoản thật trên production và không ghi cảnh báo', async () => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const configService = {
        get: jest.fn(
          (key: string) =>
            ({
              ...configValues,
              'app.nodeEnv': 'production',
              'payment.sepay.accountNumber': '19036812345019',
              'payment.sepay.bankCode': 'TCB',
            })[key],
        ),
      };
      const { service, manager, paymentsService } = createService({ configService });
      manager.findOne.mockImplementation(async (entity) =>
        entity === Invoice
          ? { id: 'invoice-1', invoiceCode: 'HD000001', status: InvoiceStatus.PENDING }
          : null,
      );
      paymentsService.balanceOf.mockResolvedValue({ paidAmount: 0, outstandingAmount: 100_000 });
      paymentsService.record.mockResolvedValue({ id: 'payment-1' });

      const ticket = await service.createQrTicket('invoice-1');

      expect(ticket.accountNumber).toBe('19036812345019');
      expect(ticket.bankCode).toBe('TCB');
      expect(ticket.qrImageUrl).toContain('acc=19036812345019');
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('ghi cảnh báo và không crash trên môi trường non-production khi dùng số tài khoản mẫu', () => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const configService = {
        get: jest.fn(
          (key: string) =>
            ({
              ...configValues,
              'app.nodeEnv': 'development',
              'payment.sepay.accountNumber': '0000000001',
            })[key],
        ),
      };
      const { service } = createService({ configService });

      expect(service.transferContentFor('HD000001')).toBe('VETAIHD000001');
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('0000000001'));
    });
  });

  describe('getPublicTicket (R2-04 / P12)', () => {
    it('trả về đầy đủ thông tin thanh toán không chứa PII cho phiếu QR đang PENDING', async () => {
      const { service, paymentsRepository } = createService();
      paymentsRepository.findOne.mockResolvedValue({
        id: 'pay-public-1',
        status: PaymentStatus.PENDING,
        method: PaymentMethod.QR,
        amount: 250_000,
        paidAt: null,
        referenceCode: 'VETAIHD000009',
        invoice: {
          id: 'inv-secret',
          invoiceCode: 'HD000009',
          status: InvoiceStatus.PENDING,
          branch: { branchName: 'Chi nhánh Quận 1' },
          customer: { fullName: 'Nguyễn Văn A', phone: '0909123456' },
        },
      });

      const ticket = await service.getPublicTicket('pay-public-1');

      expect(paymentsRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'pay-public-1' },
        relations: ['invoice', 'invoice.branch'],
      });
      expect(ticket).toEqual({
        paymentId: 'pay-public-1',
        status: PaymentStatus.PENDING,
        paidAt: null,
        invoiceCode: 'HD000009',
        amount: 250_000,
        qrImageUrl:
          'https://vietqr.app/img?acc=0123456789&bank=VCB&amount=250000&des=VETAIHD000009&template=compact',
        transferContent: 'VETAIHD000009',
        accountNumber: '0123456789',
        bankCode: 'VCB',
        bankName: 'Vietcombank',
        branchName: 'Chi nhánh Quận 1',
      });
      expect(Object.keys(ticket).sort()).toEqual([
        'accountNumber',
        'amount',
        'bankCode',
        'bankName',
        'branchName',
        'invoiceCode',
        'paidAt',
        'paymentId',
        'qrImageUrl',
        'status',
        'transferContent',
      ]);
    });

    it('trả về qrImageUrl = null khi payment đã SUCCESS hoặc hóa đơn đã PAID/CANCELLED', async () => {
      const paidAt = new Date('2026-11-30T10:00:00Z');
      const configService = { get: jest.fn(() => undefined) };
      const { service, paymentsRepository } = createService({ configService });
      paymentsRepository.findOne.mockResolvedValueOnce({
        id: 'pay-done',
        status: PaymentStatus.SUCCESS,
        method: PaymentMethod.QR,
        amount: 250_000,
        paidAt,
        referenceCode: 'VETAIHD000009',
        invoice: {
          invoiceCode: 'HD000009',
          status: InvoiceStatus.PAID,
          branch: { branchName: 'Chi nhánh Quận 1' },
        },
      });

      const settled = await service.getPublicTicket('pay-done');
      expect(settled).toEqual({
        paymentId: 'pay-done',
        status: PaymentStatus.SUCCESS,
        paidAt,
        invoiceCode: 'HD000009',
        amount: 250_000,
        qrImageUrl: null,
        transferContent: null,
        accountNumber: null,
        bankCode: null,
        bankName: null,
        branchName: 'Chi nhánh Quận 1',
      });

      paymentsRepository.findOne.mockResolvedValueOnce({
        id: 'pay-cancelled-inv',
        status: PaymentStatus.PENDING,
        method: PaymentMethod.QR,
        amount: 100_000,
        paidAt: null,
        referenceCode: 'VETAIHD000010',
        invoice: {
          invoiceCode: 'HD000010',
          status: InvoiceStatus.CANCELLED,
          branch: { branchName: 'Chi nhánh Quận 1' },
        },
      });

      const cancelled = await service.getPublicTicket('pay-cancelled-inv');
      expect(cancelled.qrImageUrl).toBeNull();
      expect(cancelled.accountNumber).toBeNull();
    });

    it('ném NotFoundException khi paymentId không tồn tại', async () => {
      const { service, paymentsRepository } = createService();
      paymentsRepository.findOne.mockResolvedValue(null);

      await expect(service.getPublicTicket('missing-id')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
