import { InvoiceStatus } from '@/shared/common/enums/invoice-status.enum';
import { PaymentMethod } from '@/shared/common/enums/payment-method.enum';
import { BillingService } from './billing.service';
import { PaymentPendingException } from './payment-pending.exception';

/**
 * Lỗi đã gặp: với PAYMENT_PROVIDER=sepay, bấm "Xác nhận đã thu tiền mặt" lại đi qua cổng
 * SePay, sinh mã QR và báo "Hoá đơn đang chờ thanh toán tại cổng thanh toán".
 */
describe('BillingService.pay - chỉ QR mới đi qua cổng thanh toán', () => {
  function setup() {
    const invoicesRepository = {
      findOne: jest.fn(() =>
        Promise.resolve({ id: 'inv-1', status: InvoiceStatus.PENDING, totalAmount: 150000 }),
      ),
    };
    const paymentProvider = {
      charge: jest.fn(() =>
        Promise.resolve({ settled: false, redirectUrl: 'https://qr', providerTransactionId: 'x' }),
      ),
    };
    const paymentsService = {
      balanceOf: jest.fn(() => Promise.resolve({ outstandingAmount: 150000 })),
      record: jest.fn(() => Promise.resolve({})),
    };
    const service = new BillingService(
      invoicesRepository as never,
      {} as never,
      {} as never,
      paymentProvider as never,
      paymentsService as never,
      {} as never,
    );
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'inv-1' } as never);
    return { service, paymentProvider, paymentsService };
  }

  it('tiền mặt: ghi nhận ngay, không gọi cổng SePay', async () => {
    const { service, paymentProvider, paymentsService } = setup();
    await service.pay('inv-1', { paymentMethod: PaymentMethod.CASH }, 'u-1');
    expect(paymentProvider.charge).not.toHaveBeenCalled();
    expect(paymentsService.record).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceId: 'inv-1', amount: 150000, method: PaymentMethod.CASH }),
    );
  });

  it('QR: đi qua cổng và chờ ngân hàng xác nhận', async () => {
    const { service, paymentProvider, paymentsService } = setup();
    await expect(
      service.pay('inv-1', { paymentMethod: PaymentMethod.QR }, 'u-1'),
    ).rejects.toBeInstanceOf(PaymentPendingException);
    expect(paymentProvider.charge).toHaveBeenCalled();
    expect(paymentsService.record).not.toHaveBeenCalled();
  });
});
