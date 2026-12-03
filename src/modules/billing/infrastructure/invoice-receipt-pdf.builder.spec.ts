import { PassThrough } from 'stream';
import PDFDocument from 'pdfkit';
import type { Response } from 'express';
import { Invoice } from '@/modules/billing/domain/entities/invoice.entity';
import { Payment } from '@/modules/billing/domain/entities/payment.entity';
import { BillingController } from '@/modules/billing/presentation/billing.controller';
import { BillingService } from '@/modules/billing/application/billing.service';
import { PaymentsService } from '@/modules/billing/application/payments.service';
import { InvoiceStatus } from '@/shared/common/enums/invoice-status.enum';
import { createUnicodePdfDocument } from '@/shared/pdf/pdf-fonts';
import { renderInvoiceReceiptPdf } from './invoice-receipt-pdf.builder';
import { inspectPdfBuffer } from '../../../../test/helpers/pdf-inspector';

function buildVietnameseInvoiceFixture(): { invoice: Invoice; payments: Payment[] } {
  const invoice = {
    id: '00000000-0000-4000-8000-000000000002',
    invoiceCode: 'INV-20261128-001',
    status: InvoiceStatus.PAID,
    paidAt: new Date('2026-11-28T10:15:00+07:00'),
    subtotal: 450000,
    discountAmount: 50000,
    taxAmount: 0,
    totalAmount: 400000,
    branch: {
      branchName: 'Phòng khám thú y Quận 1',
      address: '12 Nguyễn Huệ, Quận 1, TP. Hồ Chí Minh',
    },
    customer: {
      fullName: 'Nguyễn Thị Hồng Nhung',
    },
    items: [
      {
        itemId: 'item-1',
        quantity: 1,
        price: 200000,
        item: { itemName: 'Vệ sinh tai & nhỏ thuốc' },
      },
      {
        itemId: 'item-2',
        quantity: 2,
        price: 125000,
        item: { itemName: 'Đơn thuốc uống sáng/tối (hộp 10 viên)' },
        batchAllocations: [
          {
            batchId: 'batch-1',
            batchNo: 'LOT-2026-01',
            expiryDate: '2027-06-30',
            quantity: 2,
          },
        ],
      },
    ],
  } as unknown as Invoice;

  const payments = [
    {
      id: 'pay-1',
      status: 'SUCCESS',
      method: 'BANK_TRANSFER',
      referenceCode: 'VCB-20261128-999',
    },
    {
      id: 'pay-2',
      status: 'SUCCESS',
      method: 'CASH',
      referenceCode: 'TM-001',
    },
    {
      id: 'pay-3',
      status: 'SUCCESS',
      method: 'CREDIT_CARD',
      referenceCode: 'POS-777',
    },
    {
      id: 'pay-4',
      status: 'SUCCESS',
      method: 'E_WALLET',
      referenceCode: 'MOMO-888',
    },
  ] as unknown as Payment[];

  return { invoice, payments };
}

function collectPdfBuffer(
  doc: InstanceType<typeof PDFDocument>,
  render: () => void,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    render();
    doc.end();
  });
}

describe('renderInvoiceReceiptPdf (Vietnamese Unicode PDF)', () => {
  it('embeds TrueType CIDFont Regular + Bold without Helvetica and preserves Vietnamese receipt text', async () => {
    const { invoice, payments } = buildVietnameseInvoiceFixture();
    const doc = createUnicodePdfDocument({ margin: 50 });

    const pdfBuffer = await collectPdfBuffer(doc, () => {
      renderInvoiceReceiptPdf(doc, invoice, payments);
    });

    const inspection = inspectPdfBuffer(pdfBuffer);
    expect(inspection.pageCount).toBe(1);
    expect(inspection.hasHelvetica).toBe(false);
    expect(inspection.standardType1Fonts).toHaveLength(0);
    expect(inspection.embeddedTrueTypeFonts.length).toBeGreaterThanOrEqual(2);
    expect(inspection.embeddedTrueTypeFonts.some((f) => /DejaVuSans$/i.test(f.baseFont))).toBe(
      true,
    );
    expect(inspection.embeddedTrueTypeFonts.some((f) => /DejaVuSans-Bold$/i.test(f.baseFont))).toBe(
      true,
    );

    const extracted = inspection.text.replace(/\s+/g, ' ');
    const expectedPhrases = [
      'Phòng khám thú y Quận 1',
      'BIÊN LAI THANH TOÁN',
      '12 Nguyễn Huệ, Quận 1, TP. Hồ Chí Minh',
      'Mã hóa đơn: INV-20261128-001',
      'Khách hàng: Nguyễn Thị Hồng Nhung',
      'Nội dung hóa đơn',
      'Vệ sinh tai & nhỏ thuốc ×1',
      'Đơn thuốc uống sáng/tối (hộp 10 viên) ×2',
      'Lô: LOT-2026-01 — HSD: 30/06/2027 (×2)',
      'Tạm tính:',
      'Giảm giá:',
      'TỔNG ĐÃ THANH TOÁN:',
      'Tham chiếu thanh toán:',
      'Chuyển khoản - VCB-20261128-999',
      'Tiền mặt - TM-001',
      'Thẻ tín dụng - POS-777',
      'Ví điện tử - MOMO-888',
      'Biên lai được phát hành điện tử bởi VetCare.',
    ];

    for (const phrase of expectedPhrases) {
      expect(extracted).toContain(phrase);
    }
  });

  it('still embeds Unicode TrueType fonts without Helvetica when given a raw PDFDocument', async () => {
    const { invoice, payments } = buildVietnameseInvoiceFixture();
    const rawDoc = new PDFDocument({ margin: 50 });

    const pdfBuffer = await collectPdfBuffer(rawDoc, () => {
      renderInvoiceReceiptPdf(rawDoc, invoice, payments);
    });

    const inspection = inspectPdfBuffer(pdfBuffer);
    expect(inspection.hasHelvetica).toBe(false);
    expect(inspection.embeddedTrueTypeFonts.length).toBeGreaterThanOrEqual(2);
    expect(inspection.text.replace(/\s+/g, ' ')).toContain('BIÊN LAI THANH TOÁN');
  });

  it('streams a valid Unicode PDF through BillingController.receipt', async () => {
    const { invoice, payments } = buildVietnameseInvoiceFixture();
    const billingService = {
      findOne: jest.fn().mockResolvedValue(invoice),
    } as unknown as BillingService;
    const paymentsService = {
      findByInvoice: jest.fn().mockResolvedValue(payments),
    } as unknown as PaymentsService;
    const controller = new BillingController(billingService, paymentsService);

    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    const headers: Record<string, string> = {};
    const finished = new Promise<Buffer>((resolve, reject) => {
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });

    const res = Object.assign(stream, {
      setHeader: (name: string, value: string) => {
        headers[name.toLowerCase()] = value;
      },
    }) as unknown as Response;

    await controller.receipt(invoice.id, res);
    const pdfBuffer = await finished;

    expect(headers['content-type']).toBe('application/pdf');
    expect(headers['content-disposition']).toBe(
      `inline; filename="receipt-${invoice.invoiceCode}.pdf"`,
    );

    const inspection = inspectPdfBuffer(pdfBuffer);
    expect(inspection.hasHelvetica).toBe(false);
    expect(inspection.embeddedTrueTypeFonts.length).toBeGreaterThanOrEqual(2);
    expect(inspection.text.replace(/\s+/g, ' ')).toContain('Phòng khám thú y Quận 1');
    expect(inspection.text.replace(/\s+/g, ' ')).toContain('BIÊN LAI THANH TOÁN');
  });
});
