export enum PaymentMethod {
  CASH = 'CASH',
  /** NGỪNG nhận mới: giữ để đọc dữ liệu cũ (kiểu enum Postgres). */
  E_WALLET = 'E_WALLET',
  /** NGỪNG nhận mới: giữ để đọc dữ liệu cũ. */
  CREDIT_CARD = 'CREDIT_CARD',
  /** NGỪNG nhận mới (gộp vào QR/VietQR): giữ để đọc dữ liệu cũ. */
  BANK_TRANSFER = 'BANK_TRANSFER',

  QR = 'QR',
}

/** Phòng khám chỉ nhận 2 phương thức: tiền mặt tại quầy và quét mã QR (VietQR/SePay). */
export const ACCEPTED_PAYMENT_METHODS = [PaymentMethod.CASH, PaymentMethod.QR] as const;

/** Phương thức đi qua cổng thanh toán (sinh mã QR, chờ ngân hàng xác nhận). */
export function isGatewayMethod(method: PaymentMethod): boolean {
  return method === PaymentMethod.QR || method === PaymentMethod.BANK_TRANSFER;
}
