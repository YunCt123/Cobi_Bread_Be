import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export type AnalyticsSourceFilter = 'all' | 'retail' | 'pos' | 'b2b';

function normalizeAnalyticsSource(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') {
    return undefined;
  }
  return value.trim().toLowerCase();
}

export class TrackVisitDto {
  @ApiProperty({ example: '/products/banh-mi-kem-tuoi-pho-mai-75g' })
  @IsString()
  @IsNotEmpty({ message: 'path không được để trống' })
  path!: string;

  @ApiPropertyOptional({ example: 'sess-xyz-123' })
  @IsString()
  @IsOptional()
  sessionId?: string;
}

export class AdminOverviewQueryDto {
  @ApiPropertyOptional({ enum: ['7d', '30d', '90d'], default: '30d' })
  @IsString()
  @IsIn(['7d', '30d', '90d'], {
    message: 'range phải là 7d, 30d hoặc 90d',
  })
  @IsOptional()
  range?: '7d' | '30d' | '90d' = '30d';

  @ApiPropertyOptional({
    description:
      'Lọc theo chi nhánh: bỏ trống hoặc "all" = tổng hợp toàn hệ thống; truyền UUID chi nhánh = chỉ chi nhánh đó (404 nếu không tồn tại)',
  })
  @IsString()
  @IsOptional()
  branchId?: string;

  @ApiPropertyOptional({
    enum: ['all', 'retail', 'pos', 'b2b'],
    default: 'all',
    description: 'Lọc doanh thu theo nguồn đơn: all | retail | pos | b2b',
  })
  @Transform(({ value }) => normalizeAnalyticsSource(value))
  @IsIn(['all', 'retail', 'pos', 'b2b'], {
    message: 'source phải là all, retail, pos hoặc b2b',
  })
  @IsOptional()
  source?: AnalyticsSourceFilter = 'all';
}

export class BranchOverviewQueryDto {
  @ApiPropertyOptional({ enum: ['7d', '30d', '90d'], default: '30d' })
  @IsString()
  @IsIn(['7d', '30d', '90d'], {
    message: 'range phải là 7d, 30d hoặc 90d',
  })
  @IsOptional()
  range?: '7d' | '30d' | '90d' = '30d';

  @ApiPropertyOptional({
    description: 'Chi nhánh cần xem (ADMIN có thể truyền, BRANCH_MANAGER tự khóa theo JWT)',
  })
  @IsString()
  @IsOptional()
  branchId?: string;

  @ApiPropertyOptional({
    enum: ['all', 'retail', 'pos', 'b2b'],
    default: 'all',
    description: 'Lọc doanh thu theo nguồn đơn: all | retail | pos | b2b',
  })
  @Transform(({ value }) => normalizeAnalyticsSource(value))
  @IsIn(['all', 'retail', 'pos', 'b2b'], {
    message: 'source phải là all, retail, pos hoặc b2b',
  })
  @IsOptional()
  source?: AnalyticsSourceFilter = 'all';
}
