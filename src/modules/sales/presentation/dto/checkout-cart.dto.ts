import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { ACCEPTED_PAYMENT_METHODS, PaymentMethod } from '@/shared/common/enums/payment-method.enum';

export class CheckoutCartDto {
  @IsIn(ACCEPTED_PAYMENT_METHODS, { message: 'Chỉ nhận thanh toán bằng tiền mặt hoặc quét mã QR' })
  paymentMethod: PaymentMethod;

  @IsOptional()
  @IsInt()
  @Min(0)
  amountPaid?: number;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  referenceCode?: string;

  @IsOptional()
  @IsString()
  note?: string;
}
