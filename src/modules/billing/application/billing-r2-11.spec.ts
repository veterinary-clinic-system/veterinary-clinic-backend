import { ConflictException } from '@nestjs/common';
import { Appointment } from '@/modules/scheduling/domain/entities/appointment.entity';
import { Invoice } from '@/modules/billing/domain/entities/invoice.entity';
import { InvoiceItem } from '@/modules/billing/domain/entities/invoice-item.entity';
import { MedicalRecord } from '@/modules/clinical/domain/entities/medical-record.entity';
import { InvoiceSource } from '@/shared/common/enums/invoice-source.enum';
import { InvoiceStatus } from '@/shared/common/enums/invoice-status.enum';
import { PrescriptionStatus } from '@/shared/common/enums/prescription-status.enum';
import { BillingService } from './billing.service';
import {
  assignBatchAllocationsToInvoiceItems,
  hydrateInvoiceBatchAllocations,
} from './invoice-batch-allocations.util';

describe('R2-11 / P42 & R2-07: BillingService & invoice batchAllocations', () => {
  describe('assignBatchAllocationsToInvoiceItems & hydrateInvoiceBatchAllocations', () => {
    it('phân bổ lô chính xác cho cả dòng gộp và hóa đơn legacy có dòng trùng lặp', () => {
      const items = [
        { id: 'line-1', itemId: 'item-med', quantity: 2, price: 50000 },
        { id: 'line-2', itemId: 'item-med', quantity: 3, price: 50000 },
        { id: 'line-3', itemId: 'item-svc', quantity: 1, price: 200000 },
      ] as InvoiceItem[];

      assignBatchAllocationsToInvoiceItems(items, [
        {
          itemId: 'item-med',
          batchId: 'b-1',
          batchNo: 'LOT-01',
          expiryDate: '2027-01-31',
          quantity: 3,
        },
        {
          itemId: 'item-med',
          batchId: 'b-2',
          batchNo: 'LOT-02',
          expiryDate: '2027-06-30',
          quantity: 2,
        },
      ]);

      expect(items[0].batchAllocations).toEqual([
        { batchId: 'b-1', batchNo: 'LOT-01', expiryDate: '2027-01-31', quantity: 2 },
      ]);
      expect(items[1].batchAllocations).toEqual([
        { batchId: 'b-1', batchNo: 'LOT-01', expiryDate: '2027-01-31', quantity: 1 },
        { batchId: 'b-2', batchNo: 'LOT-02', expiryDate: '2027-06-30', quantity: 2 },
      ]);
      expect(items[2].batchAllocations).toEqual([]);
    });

    it('truy vấn giao dịch xuất kho âm (quantity_change < 0) theo nguồn hóa đơn POS/CLINIC', async () => {
      const manager = {
        query: jest.fn().mockResolvedValue([
          {
            itemId: 'item-1',
            batchId: 'batch-1',
            batchNo: 'LOT-2026',
            expiryDate: '2027-08-15',
            quantity: 2,
          },
        ]),
      };

      const posItems = [
        { id: 'ii-1', itemId: 'item-1', quantity: 2, price: 100000 },
      ] as InvoiceItem[];
      const posInvoice = {
        id: 'inv-pos',
        source: InvoiceSource.POS,
        appointmentId: null,
        items: posItems,
      } as unknown as Invoice;

      await hydrateInvoiceBatchAllocations(manager as never, posInvoice);
      const [posSql] = manager.query.mock.calls[0] as [string];
      expect(posSql).toContain('trx."quantity_change" < 0');
      expect(posSql).toContain(`trx."reference_type" = 'INVOICE'`);
      expect(posItems[0].batchAllocations).toEqual([
        { batchId: 'batch-1', batchNo: 'LOT-2026', expiryDate: '2027-08-15', quantity: 2 },
      ]);

      manager.query.mockClear();
      const clinicInvoice = {
        id: 'inv-clinic',
        source: InvoiceSource.CLINIC,
        appointmentId: 'appt-1',
        items: [{ id: 'ii-2', itemId: 'item-1', quantity: 2, price: 100000 }],
      } as unknown as Invoice;

      await hydrateInvoiceBatchAllocations(manager as never, clinicInvoice);
      const [clinicSql] = manager.query.mock.calls[0] as [string];
      expect(clinicSql).toContain('trx."quantity_change" < 0');
      expect(clinicSql).toContain(`trx."reference_type" = 'PRESCRIPTION'`);
    });
  });

  describe('BillingService.generateForAppointment & cancel', () => {
    it('bỏ qua đơn thuốc CANCELLED và gộp các dòng thuốc trùng (itemId, price)', async () => {
      const savedInvoices: Partial<Invoice>[] = [];
      let invoiceFindCount = 0;
      const em = {
        query: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(async (entity: unknown) => {
          if (entity === Invoice) {
            invoiceFindCount += 1;
            if (invoiceFindCount === 1) return null;
            return {
              id: 'inv-1',
              source: InvoiceSource.CLINIC,
              appointmentId: 'appt-1',
              items: savedInvoices[0]?.items ?? [],
            };
          }
          if (entity === Appointment) {
            return {
              id: 'appt-1',
              branchId: 'branch-1',
              pet: { ownerId: 'owner-1' },
              service: { itemId: 'item-svc', item: { id: 'item-svc', unitPrice: 150000 } },
            };
          }
          if (entity === MedicalRecord) {
            return {
              id: 'mr-1',
              prescriptions: [
                {
                  id: 'rx-1',
                  status: PrescriptionStatus.PRESCRIBED,
                  items: [
                    {
                      quantity: 2,
                      medication: {
                        itemId: 'item-med',
                        item: { id: 'item-med', unitPrice: 25000 },
                      },
                    },
                  ],
                },
                {
                  id: 'rx-2',
                  status: PrescriptionStatus.DISPENSED,
                  items: [
                    {
                      quantity: 3,
                      medication: {
                        itemId: 'item-med',
                        item: { id: 'item-med', unitPrice: 25000 },
                      },
                    },
                  ],
                },
                {
                  id: 'rx-cancelled',
                  status: PrescriptionStatus.CANCELLED,
                  items: [
                    {
                      quantity: 99,
                      medication: {
                        itemId: 'item-med',
                        item: { id: 'item-med', unitPrice: 25000 },
                      },
                    },
                  ],
                },
              ],
              labTestOrders: [],
            };
          }
          return null;
        }),
        create: jest.fn((_entity: unknown, payload: unknown) => payload),
        save: jest.fn(async (payload: Partial<Invoice>) => {
          savedInvoices.push(payload);
          return { id: 'inv-1', ...payload };
        }),
      };

      const dataSource = {
        transaction: jest.fn((work: (manager: typeof em) => Promise<unknown>) => work(em)),
        query: jest.fn().mockResolvedValue([
          {
            itemId: 'item-med',
            batchId: 'batch-1',
            batchNo: 'LOT-MED-01',
            expiryDate: '2027-12-31',
            quantity: 5,
          },
        ]),
        manager: em,
      };

      const service = new BillingService(
        {} as never,
        {} as never,
        dataSource as never,
        {} as never,
        {} as never,
        {} as never,
      );

      const result = await service.generateForAppointment('appt-1');

      expect(savedInvoices[0]?.items).toEqual([
        { itemId: 'item-svc', price: 150000, quantity: 1, batchAllocations: [] },
        {
          itemId: 'item-med',
          price: 25000,
          quantity: 5,
          batchAllocations: [
            {
              batchId: 'batch-1',
              batchNo: 'LOT-MED-01',
              expiryDate: '2027-12-31',
              quantity: 5,
            },
          ],
        },
      ]);
      expect(savedInvoices[0]?.totalAmount).toBe(275000);
      expect(result.items?.[1].batchAllocations).toHaveLength(1);
    });

    it('không để lộ mã quy tắc nội bộ BR-14 trong thông báo lỗi hủy hóa đơn đã thanh toán', async () => {
      const em = {
        query: jest.fn().mockResolvedValue(undefined),
        findOne: jest.fn().mockResolvedValue({
          id: 'inv-paid',
          invoiceCode: 'HD000010',
          status: InvoiceStatus.PAID,
          paid: true,
        }),
      };
      const dataSource = {
        transaction: jest.fn((work: (manager: typeof em) => Promise<unknown>) => work(em)),
      };
      const paymentsService = {
        balanceOf: jest.fn().mockResolvedValue({ paidAmount: 200000, hasRefund: false }),
      };
      const service = new BillingService(
        {} as never,
        {} as never,
        dataSource as never,
        {} as never,
        paymentsService as never,
        {} as never,
      );

      let caught: unknown;
      try {
        await service.cancel('inv-paid', 'Khách hủy');
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ConflictException);
      expect((caught as ConflictException).message).not.toContain('BR-14');
    });
  });
});
