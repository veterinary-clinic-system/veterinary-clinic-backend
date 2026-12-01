import { InvoiceStatus } from '@/shared/common/enums/invoice-status.enum';
import { PaymentMethod } from '@/shared/common/enums/payment-method.enum';

export interface AppointmentPaymentSummary {
  invoiceId: string;
  invoiceCode: string;
  status: InvoiceStatus;
  paymentMethod: PaymentMethod | null;
  paymentMethods: PaymentMethod[];
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  paid: boolean;
  paidAt: Date | null;
}
