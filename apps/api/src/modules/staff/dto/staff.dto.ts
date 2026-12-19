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
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { OrderStatus, StockReportStatus } from '@prisma/client';

export class StaffSalesReportQueryDto {
  @ApiPropertyOptional({
    example: '2026-12-16',
    description: 'Ngày đơn lẻ (YYYY-MM-DD, giờ VN); mặc định hôm nay nếu không truyền from/to',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'date phải có định dạng YYYY-MM-DD',
  })
  date?: string;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Ngày bắt đầu khoảng báo cáo (YYYY-MM-DD, giờ VN)',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'from phải có định dạng YYYY-MM-DD',
  })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-16',
    description: 'Ngày kết thúc khoảng báo cáo (YYYY-MM-DD, giờ VN)',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'to phải có định dạng YYYY-MM-DD',
  })
  to?: string;

  @ApiPropertyOptional({
    description: 'Tùy chọn cho ADMIN; STAFF/BRANCH_MANAGER bị khóa cứng theo chi nhánh mình',
  })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({
    description:
      'Lọc theo nhân viên bán POS (chỉ ADMIN / BRANCH_MANAGER; STAFF tự khóa theo chính mình)',
  })
  @IsOptional()
  @IsString()
  staffId?: string;
}

export class QueryPosOrdersDto extends StaffSalesReportQueryDto {
  @ApiPropertyOptional({ enum: OrderStatus })
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @ApiPropertyOptional({ description: 'Tìm theo mã đơn POS, tên/SĐT khách tại quầy' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class StockReportItemInputDto {
  @ApiProperty({ example: 'uuid-product-id' })
  @IsString()
  @IsNotEmpty({ message: 'productId không được để trống' })
  productId!: string;

  @ApiProperty({ example: 5, minimum: 0, description: 'Số lượng bánh còn lại thực tế tại quầy' })
  @Type(() => Number)
  @IsInt({ message: 'remainingQty phải là số nguyên' })
  @Min(0, { message: 'remainingQty không được âm' })
  remainingQty!: number;

  @ApiPropertyOptional({
    example: 20,
    minimum: 0,
    description: 'Số lượng đề xuất nhập thêm',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'restockQty phải là số nguyên' })
  @Min(0, { message: 'restockQty không được âm' })
  restockQty?: number;

  @ApiPropertyOptional({ example: 'Bánh kem tươi bán chạy, cần bổ sung đầu ca chiều' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class CreateStockReportDto {
  @ApiPropertyOptional({
    description: 'Tùy chọn; nếu truyền phải khớp branchId của STAFF',
  })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiProperty({ type: [StockReportItemInputDto] })
  @IsArray()
  @ArrayMinSize(1, { message: 'Báo cáo tồn phải có ít nhất 1 sản phẩm' })
  @ValidateNested({ each: true })
  @Type(() => StockReportItemInputDto)
  items!: StockReportItemInputDto[];

  @ApiPropertyOptional({
    example: 'Cuối ca sáng còn ít bánh tươi, đề xuất nhập thêm 30 cái chiều nay',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class QueryStockReportsDto {
  @ApiPropertyOptional({
    description: 'Lọc theo chi nhánh (ADMIN); STAFF/BRANCH_MANAGER tự khóa theo chi nhánh mình',
  })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ enum: StockReportStatus })
  @IsOptional()
  @IsEnum(StockReportStatus, {
    message: 'status phải là NEW hoặc READ',
  })
  status?: StockReportStatus;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
