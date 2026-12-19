import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { OrderStatus, PaymentStatus } from '@prisma/client';

export class UpdateOrderStatusDto {
  @ApiProperty({ enum: OrderStatus, example: OrderStatus.CONFIRMED })
  @IsEnum(OrderStatus, {
    message:
      'status phải là PENDING, PAID, CONFIRMED, PROCESSING, SHIPPING, DELIVERED hoặc CANCELLED',
  })
  status!: OrderStatus;

  @ApiPropertyOptional({
    enum: PaymentStatus,
    description:
      'Tùy chọn (ADMIN/BRANCH_MANAGER): xác nhận thanh toán thủ công (UNPAID -> PAID)',
  })
  @IsOptional()
  @IsEnum(PaymentStatus, {
    message: 'paymentStatus phải là UNPAID, PAID hoặc REFUNDED',
  })
  paymentStatus?: PaymentStatus;
}
