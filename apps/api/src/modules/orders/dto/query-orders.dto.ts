import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { OrderSource, OrderStatus } from '@prisma/client';

export class QueryOrdersDto {
  @ApiPropertyOptional({ enum: OrderStatus })
  @IsEnum(OrderStatus)
  @IsOptional()
  status?: OrderStatus;

  @ApiPropertyOptional({
    enum: OrderSource,
    description: 'Lọc theo nguồn đơn: RETAIL | POS | B2B (chấp nhận cả chữ thường)',
  })
  @Transform(({ value }) =>
    typeof value === 'string' && value.trim() !== ''
      ? value.trim().toUpperCase()
      : undefined,
  )
  @IsEnum(OrderSource, {
    message: 'source phải là RETAIL, POS hoặc B2B',
  })
  @IsOptional()
  source?: OrderSource;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  branchId?: string;

  @ApiPropertyOptional({
    description:
      'Lọc đơn POS theo nhân viên bán (ADMIN/BRANCH_MANAGER/STAFF trong phạm vi chi nhánh)',
  })
  @IsString()
  @IsOptional()
  staffId?: string;

  @ApiPropertyOptional({
    description: 'Chỉ lọc các đơn bán tại quầy POS (staffId != null)',
  })
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return undefined;
  })
  @IsBoolean()
  @IsOptional()
  posOnly?: boolean;

  @ApiPropertyOptional({
    description: 'Chỉ lọc các đơn hàng chưa gán chi nhánh (branchId = null)',
  })
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return undefined;
  })
  @IsBoolean()
  @IsOptional()
  unassignedOnly?: boolean;

  @ApiPropertyOptional({
    description:
      'Nhóm trạng thái tab quản trị: PENDING_GROUP | PREPARING_GROUP | SHIPPING_GROUP | COMPLETED_GROUP | CANCELLED_GROUP',
  })
  @IsIn([
    'PENDING_GROUP',
    'PREPARING_GROUP',
    'SHIPPING_GROUP',
    'COMPLETED_GROUP',
    'CANCELLED_GROUP',
  ])
  @IsOptional()
  statusGroup?: string;

  @ApiPropertyOptional({
    description:
      'Bao gồm các đơn đã hủy được lưu trữ (archivedAt != null). Mặc định false (ẩn đơn đã lưu trữ)',
  })
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return undefined;
  })
  @IsBoolean()
  @IsOptional()
  includeArchived?: boolean;

  @ApiPropertyOptional({ description: 'Tìm theo mã đơn, tên/SĐT người nhận, email khách' })
  @IsString()
  @IsOptional()
  search?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsInt()
  @Min(1)
  @IsOptional()
  @Type(() => Number)
  page?: number;

  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  @Type(() => Number)
  limit?: number;
}
