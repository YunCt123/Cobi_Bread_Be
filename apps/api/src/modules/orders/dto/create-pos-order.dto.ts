import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaymentMethod } from '@prisma/client';
import { OrderItemInputDto } from './create-order.dto.js';

export class CreatePosOrderDto {
  @ApiPropertyOptional({
    description:
      'Tùy chọn; nếu truyền phải khớp branchId của STAFF (mặc định tự gắn theo branchId của nhân viên)',
  })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiProperty({ type: [OrderItemInputDto] })
  @IsArray()
  @ArrayMinSize(1, { message: 'Đơn POS phải có ít nhất 1 sản phẩm' })
  @ValidateNested({ each: true })
  @Type(() => OrderItemInputDto)
  items!: OrderItemInputDto[];

  @ApiPropertyOptional({
    enum: [PaymentMethod.CASH, PaymentMethod.BANK_TRANSFER],
    default: PaymentMethod.CASH,
    example: PaymentMethod.CASH,
    description: 'Phương thức thanh toán tại quầy (CASH hoặc BANK_TRANSFER)',
  })
  @IsOptional()
  @IsIn([PaymentMethod.CASH, PaymentMethod.BANK_TRANSFER], {
    message: 'paymentMethod tại quầy chỉ chấp nhận CASH hoặc BANK_TRANSFER',
  })
  paymentMethod?: PaymentMethod;

  @ApiPropertyOptional({
    example: 0,
    default: 0,
    minimum: 0,
    description: 'Số tiền giảm giá tại quầy (VNĐ)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0, { message: 'discountAmount phải lớn hơn hoặc bằng 0' })
  discountAmount?: number;

  @ApiPropertyOptional({ example: 'Khách lẻ tại quầy' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  customerName?: string;

  @ApiPropertyOptional({ example: '0909123456' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  customerPhone?: string;

  @ApiPropertyOptional({ example: 'Không cắt lát' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
