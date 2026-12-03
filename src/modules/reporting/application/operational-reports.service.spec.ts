import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PaymentMethod } from '@/shared/common/enums/payment-method.enum';
import { OperationalReportsService } from './operational-reports.service';

describe('OperationalReportsService', () => {
  const query = jest.fn();
  const service = new OperationalReportsService({ query } as unknown as DataSource);

  beforeEach(() => query.mockReset());

  it('forwards every sales filter to the database query', async () => {
    query.mockResolvedValue([]);

    await service.getSalesReport({
      from: '2026-09-01',
      to: '2026-09-30',
      branchId: '8d763f86-c172-4fc3-9c82-6e8294d4e98d',
      paymentMethod: PaymentMethod.CASH,
      employeeUserId: '37fc4767-3f24-4aaf-b846-36cf5b29e16a',
    });

    expect(query).toHaveBeenCalledWith(expect.stringContaining('filtered_payment'), [
      '2026-09-01',
      '2026-09-30',
      '8d763f86-c172-4fc3-9c82-6e8294d4e98d',
      PaymentMethod.CASH,
      '37fc4767-3f24-4aaf-b846-36cf5b29e16a',
      'Asia/Bangkok',
    ]);
  });

  it('rejects an inverted date range before querying', async () => {
    await expect(
      service.getSalesReport({ from: '2026-09-30', to: '2026-09-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('normalizes numeric revenue summary values including refundedInvoiceCount', async () => {
    query
      .mockResolvedValueOnce([
        {
          totalRevenue: '120000',
          totalPaid: '150000',
          totalRefunded: '30000',
          invoiceCount: '4',
          refundedInvoiceCount: '1',
        },
      ])
      .mockResolvedValueOnce([{ totalUnpaid: '45000', unpaidInvoiceCount: '2' }]);

    await expect(
      service.getRevenueSummary({ from: '2026-09-01', to: '2026-09-30' }),
    ).resolves.toEqual({
      totalRevenue: 120000,
      totalPaid: 150000,
      totalRefunded: 30000,
      totalUnpaid: 45000,
      invoiceCount: 4,
      unpaidInvoiceCount: 2,
      refundedInvoiceCount: 1,
    });

    const [revenueSql] = query.mock.calls[0] as [string];
    expect(revenueSql.replace(/\s+/g, ' ')).toContain(
      `COUNT(DISTINCT p."invoice_id") FILTER ( WHERE p."status" = 'REFUNDED')`,
    );
  });

  it('uses camelCase "itemType" NOT IN (SERVICE, LAB_TEST) and Vietnam timezone in getInventoryReport', async () => {
    query
      .mockResolvedValueOnce([
        {
          totalProducts: '4',
          totalMedicines: '5',
          totalVaccines: '1',
          lowStock: '2',
          outOfStock: '1',
        },
      ])
      .mockResolvedValueOnce([{ expiringSoon: '3', expired: '1' }]);

    const report = await service.getInventoryReport(undefined);
    expect(report).toMatchObject({
      totalProducts: 4,
      totalMedicines: 5,
      totalVaccines: 1,
      lowStock: 2,
      outOfStock: 1,
      expiringSoon: 3,
      expired: 1,
    });

    for (const call of query.mock.calls) {
      const [sql] = call as [string];
      expect(sql).not.toContain('"item_type"');
      expect(sql).toContain(`"itemType" NOT IN ('SERVICE', 'LAB_TEST')`);
      expect(sql).toContain(`(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`);
      expect(sql).toContain('inv."active" = true');
    }
  });
});
