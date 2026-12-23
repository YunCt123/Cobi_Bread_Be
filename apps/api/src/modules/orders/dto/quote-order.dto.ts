import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { DeliveryType } from '@prisma/client';
import { OrderItemInputDto } from './create-order.dto.js';

export class QuoteOrderDto {
  @ApiProperty({
    example: '7def3842-0cc6-4acf-8f23-dbafc5626786',
    description: 'ID chi nhánh để tính tồn kho FEFO và giá giảm cận date',
  })
  @IsString()
  @IsNotEmpty({ message: 'branchId không được để trống' })
  branchId!: string;

  @ApiProperty({ type: [OrderItemInputDto] })
  @IsArray()
  @ArrayMinSize(1, { message: 'Giỏ hàng phải có ít nhất 1 sản phẩm' })
  @ValidateNested({ each: true })
  @Type(() => OrderItemInputDto)
  items!: OrderItemInputDto[];

  @ApiPropertyOptional({
    enum: DeliveryType,
    default: DeliveryType.PICKUP,
    description: 'Hình thức giao nhận để ước tính phí giao hàng (mặc định PICKUP = 0đ)',
  })
  @IsOptional()
  @IsEnum(DeliveryType, {
    message: 'deliveryType phải là EXPRESS_NOW, SCHEDULED hoặc PICKUP',
  })
  deliveryType?: DeliveryType;

  @ApiPropertyOptional({
    example: 0,
    default: 0,
    minimum: 0,
    description: 'Giảm giá thủ công / khuyến mãi khác (không cộng trùng phần cận date)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0, { message: 'discountAmount phải lớn hơn hoặc bằng 0' })
  discountAmount?: number;
}
