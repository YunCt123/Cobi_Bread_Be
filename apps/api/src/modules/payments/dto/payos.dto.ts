import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { PayosUnmatchedStatus } from '@prisma/client';

export class CreatePayosLinkDto {
  @ApiProperty({
    example: 'uuid-order-id',
    description: 'ID đơn hàng cần tạo link thanh toán payOS (số tiền luôn lấy từ DB)',
  })
  @IsString({ message: 'orderId phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'orderId không được để trống' })
  orderId!: string;
}

export class QueryPayosUnmatchedDto {
  @ApiPropertyOptional({ enum: PayosUnmatchedStatus })
  @IsOptional()
  @IsEnum(PayosUnmatchedStatus, {
    message: 'status phải là UNMATCHED, ASSIGNED hoặc IGNORED',
  })
  status?: PayosUnmatchedStatus;

  @ApiPropertyOptional({ description: 'Tìm theo reference, paymentLinkId hoặc description' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class AssignPayosUnmatchedDto {
  @ApiProperty({
    example: 'uuid-order-id',
    description: 'ID đơn hàng muốn gán thủ công khoản tiền đối soát payOS',
  })
  @IsString({ message: 'orderId phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'orderId không được để trống' })
  orderId!: string;
}
