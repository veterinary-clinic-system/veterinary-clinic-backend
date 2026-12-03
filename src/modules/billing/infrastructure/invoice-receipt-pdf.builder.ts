import PDFDocument from 'pdfkit';

import { Invoice } from '@/modules/billing/domain/entities/invoice.entity';
import { Payment } from '@/modules/billing/domain/entities/payment.entity';
import {
  PDF_FONT_BOLD,
  PDF_FONT_REGULAR,
  normalizePdfInlineText,
  registerUnicodePdfFonts,
} from '@/shared/pdf/pdf-fonts';

const money = (value: number) => `${new Intl.NumberFormat('vi-VN').format(value)} VND`;

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: 'Tiền mặt',
  BANK_TRANSFER: 'Chuyển khoản',
  QR: 'VietQR',
  SEPAY_QR: 'VietQR',
  CREDIT_CARD: 'Thẻ tín dụng',
  E_WALLET: 'Ví điện tử',
};

const formatPaidAtVN = (value: Date | string) =>
  new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour12: false,
  }).format(new Date(value));

const formatDateOnlyVN = (value?: string | null): string => {
  const normalized = normalizePdfInlineText(value);
  if (!normalized) {
    return '-';
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(normalized);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : normalized;
};

export function renderInvoiceReceiptPdf(
  doc: InstanceType<typeof PDFDocument>,
  invoice: Invoice,
  payments: Payment[],
): void {
  registerUnicodePdfFonts(doc);

  doc
    .font(PDF_FONT_BOLD)
    .fontSize(18)
    .text(normalizePdfInlineText(invoice.branch?.branchName, 'VetCare'), {
      align: 'center',
    });
  doc.font(PDF_FONT_BOLD).fontSize(11).text('BIÊN LAI THANH TOÁN', { align: 'center' });
  const branchAddress = normalizePdfInlineText(invoice.branch?.address);
  if (branchAddress) {
    doc.font(PDF_FONT_REGULAR).fontSize(9).fillColor('gray').text(branchAddress, {
      align: 'center',
    });
  }
  doc.fillColor('black').moveDown(1.5);

  doc
    .font(PDF_FONT_REGULAR)
    .fontSize(11)
    .text(`Mã hóa đơn: ${normalizePdfInlineText(invoice.invoiceCode, '-')}`);
  doc.text(`Thanh toán lúc: ${invoice.paidAt ? formatPaidAtVN(invoice.paidAt) : '-'}`);
  doc.text(`Khách hàng: ${normalizePdfInlineText(invoice.customer?.fullName, 'Khách vãng lai')}`);
  doc.moveDown();

  doc.font(PDF_FONT_BOLD).fontSize(12).text('Nội dung hóa đơn');
  const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const lineY = doc.y + 3;
  doc
    .moveTo(doc.page.margins.left, lineY)
    .lineTo(doc.page.margins.left + contentWidth, lineY)
    .strokeColor('#cbd5e1')
    .lineWidth(0.75)
    .stroke();
  doc.moveDown(0.5);

  doc.font(PDF_FONT_REGULAR).fontSize(10);
  for (const item of invoice.items ?? []) {
    const rowY = doc.y;
    const itemName = `${normalizePdfInlineText(item.item?.itemName ?? item.itemId, '-')}  ×${item.quantity}`;
    doc.text(itemName, doc.page.margins.left, rowY, {
      width: contentWidth - 110,
    });
    const afterNameY = doc.y;
    doc.text(money(item.price * item.quantity), doc.page.margins.left, rowY, {
      width: contentWidth,
      align: 'right',
    });
    doc.y = Math.max(afterNameY, doc.y);

    if (item.batchAllocations?.length) {
      doc.font(PDF_FONT_REGULAR).fontSize(8.5).fillColor('#475569');
      for (const allocation of item.batchAllocations) {
        const batchLabel = normalizePdfInlineText(allocation.batchNo, '-');
        const expiryPart = allocation.expiryDate
          ? ` — HSD: ${formatDateOnlyVN(allocation.expiryDate)}`
          : '';
        doc.text(
          `Lô: ${batchLabel}${expiryPart} (×${allocation.quantity})`,
          doc.page.margins.left + 12,
          doc.y,
          { width: contentWidth - 12 },
        );
      }
      doc.fillColor('black').fontSize(10);
      doc.x = doc.page.margins.left;
    }
  }
  doc.x = doc.page.margins.left;

  doc.moveDown();
  doc
    .font(PDF_FONT_REGULAR)
    .fontSize(10)
    .text(`Tạm tính: ${money(invoice.subtotal)}`, { align: 'right' });
  if (invoice.discountAmount) {
    doc.text(`Giảm giá: -${money(invoice.discountAmount)}`, { align: 'right' });
  }
  if (invoice.taxAmount) {
    doc.text(`Thuế: ${money(invoice.taxAmount)}`, { align: 'right' });
  }
  doc
    .font(PDF_FONT_BOLD)
    .fontSize(13)
    .text(`TỔNG ĐÃ THANH TOÁN: ${money(invoice.totalAmount)}`, {
      align: 'right',
    });
  doc.moveDown();

  doc.font(PDF_FONT_BOLD).fontSize(10).text('Tham chiếu thanh toán:');
  doc.font(PDF_FONT_REGULAR).fontSize(10);
  payments
    .filter((payment) => payment.status === 'SUCCESS')
    .forEach((payment) => {
      const methodLabel = PAYMENT_METHOD_LABELS[payment.method] ?? payment.method;
      doc.text(`${methodLabel} - ${normalizePdfInlineText(payment.referenceCode ?? payment.id)}`);
    });
  doc
    .moveDown(2)
    .font(PDF_FONT_REGULAR)
    .fontSize(9)
    .fillColor('gray')
    .text('Biên lai được phát hành điện tử bởi VetCare.', { align: 'center' });
}
