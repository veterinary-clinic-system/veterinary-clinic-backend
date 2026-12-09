import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';
import { ACCEPTED_PAYMENT_METHODS, PaymentMethod } from '@/shared/common/enums/payment-method.enum';

export class RefundInvoiceDto {
  @IsString()
  @IsNotEmpty()
  reason: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  amount?: number;

  @IsOptional()
  @IsIn(ACCEPTED_PAYMENT_METHODS, { message: 'Chỉ nhận thanh toán bằng tiền mặt hoặc quét mã QR' })
  paymentMethod?: PaymentMethod;
}

export class CancelInvoiceDto {
  @IsString()
  @IsNotEmpty()
  reason: string;
}
