import PDFDocument from 'pdfkit';
import { join } from 'path';

import { Invoice } from '@/modules/billing/domain/entities/invoice.entity';
import { Payment } from '@/modules/billing/domain/entities/payment.entity';

const money = (value: number) => `${new Intl.NumberFormat('vi-VN').format(value)} VND`;

const cleanText = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: 'Tiền mặt',
  BANK_TRANSFER: 'Chuyển khoản',
  QR: 'VietQR',
  SEPAY_QR: 'VietQR',
  CARD: 'Thẻ',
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

export function renderInvoiceReceiptPdf(
  doc: InstanceType<typeof PDFDocument>,
  invoice: Invoice,
  payments: Payment[],
): void {
  doc.registerFont('VetUnicode', join(__dirname, 'Arial.ttf')).font('VetUnicode');
  doc.fontSize(18).text(cleanText(invoice.branch?.branchName ?? 'VetCare'), {
    align: 'center',
  });
  doc.fontSize(11).text('BIÊN LAI THANH TOÁN', { align: 'center' });
  if (invoice.branch?.address) {
    doc.fontSize(9).fillColor('gray').text(invoice.branch.address, { align: 'center' });
  }
  doc.fillColor('black').moveDown(1.5);

  doc.fontSize(11).text(`Mã hóa đơn: ${invoice.invoiceCode}`);
  doc.text(
    `Thanh toán lúc: ${invoice.paidAt ? formatPaidAtVN(invoice.paidAt) : '-'}`,
  );
  doc.text(`Khách hàng: ${cleanText(invoice.customer?.fullName ?? 'Khách vãng lai')}`);
  doc.moveDown();

  doc.fontSize(12).text('Nội dung hóa đơn');
  const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const lineY = doc.y + 3;
  doc
    .moveTo(doc.page.margins.left, lineY)
    .lineTo(doc.page.margins.left + contentWidth, lineY)
    .strokeColor('#cbd5e1')
    .lineWidth(0.75)
    .stroke();
  doc.moveDown(0.5);

  for (const item of invoice.items ?? []) {
    const rowY = doc.y;
    const itemName = `${cleanText(item.item?.itemName ?? item.itemId)}  ×${item.quantity}`;
    doc.fontSize(10).text(itemName, doc.page.margins.left, rowY, {
      width: contentWidth - 110,
    });
    const afterNameY = doc.y;
    doc.fontSize(10).text(money(item.price * item.quantity), doc.page.margins.left, rowY, {
      width: contentWidth,
      align: 'right',
    });
    doc.y = Math.max(afterNameY, doc.y);
  }

  doc.moveDown();
  doc.fontSize(10).text(`Tạm tính: ${money(invoice.subtotal)}`, { align: 'right' });
  if (invoice.discountAmount) {
    doc.text(`Giảm giá: -${money(invoice.discountAmount)}`, { align: 'right' });
  }
  if (invoice.taxAmount) {
    doc.text(`Thuế: ${money(invoice.taxAmount)}`, { align: 'right' });
  }
  doc.fontSize(13).text(`TỔNG ĐÃ THANH TOÁN: ${money(invoice.totalAmount)}`, {
    align: 'right',
  });
  doc.moveDown();

  doc.fontSize(10).text('Tham chiếu thanh toán:');
  payments
    .filter((payment) => payment.status === 'SUCCESS')
    .forEach((payment) => {
      const methodLabel = PAYMENT_METHOD_LABELS[payment.method] ?? payment.method;
      doc.text(`${methodLabel} - ${payment.referenceCode ?? payment.id}`);
    });
  doc
    .moveDown(2)
    .fontSize(9)
    .fillColor('gray')
    .text('Biên lai được phát hành điện tử bởi VetCare.', { align: 'center' });
}
