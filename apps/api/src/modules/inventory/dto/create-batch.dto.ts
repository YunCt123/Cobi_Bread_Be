import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { BatchStatus } from '@prisma/client';

export class CreateBatchDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  branchId?: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty({ message: 'productId không được để trống' })
  productId!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty({ message: 'batchCode không được để trống' })
  batchCode!: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1, { message: 'Số lượng phải tối thiểu là 1' })
  @Type(() => Number)
  quantity!: number;

  @ApiPropertyOptional({
    enum: BatchStatus,
    default: BatchStatus.AVAILABLE,
    description: 'IN_TRANSIT (đang vận chuyển) hoặc AVAILABLE (đã nhập kho bán)',
  })
  @IsEnum(BatchStatus)
  @IsOptional()
  status?: BatchStatus;

  @ApiProperty()
  @IsDateString({}, { message: 'manufacturedAt phải là chuỗi ISO Date hợp lệ' })
  manufacturedAt!: string;

  @ApiProperty()
  @IsDateString({}, { message: 'expiresAt phải là chuỗi ISO Date hợp lệ' })
  expiresAt!: string;
}
