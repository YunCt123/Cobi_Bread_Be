import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { StorageType } from '@prisma/client';

export class UpdateProductDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  sku?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  nameEn?: string | null;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  slug?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  categoryId?: string;

  @ApiPropertyOptional({ minimum: 0 })
  @IsInt()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  price?: number;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 0,
    description: 'Giá sỉ B2B (VNĐ); truyền null để dùng chiết khấu sỉ mặc định',
  })
  @Transform(({ value }) =>
    value === ''
      ? null
      : value === null || value === undefined
        ? value
        : Number(value),
  )
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsInt({ message: 'Giá sỉ (wholesalePrice) phải là số nguyên' })
  @Min(0, { message: 'Giá sỉ (wholesalePrice) phải lớn hơn hoặc bằng 0' })
  @IsOptional()
  wholesalePrice?: number | null;

  @ApiPropertyOptional({ minimum: 0, example: 50 })
  @IsInt({ message: 'Số lượng (quantity) phải là số nguyên' })
  @Min(0, { message: 'Số lượng (quantity) phải lớn hơn hoặc bằng 0' })
  @IsOptional()
  @Type(() => Number)
  quantity?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsInt()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  netWeightG?: number;

  @ApiPropertyOptional({ enum: StorageType })
  @IsEnum(StorageType)
  @IsOptional()
  storageType?: StorageType;

  @ApiPropertyOptional({ nullable: true })
  @Transform(({ value }) =>
    value === '' || value === null || value === undefined
      ? null
      : Number(value),
  )
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsInt({ message: 'shelfLifeFrozenDays phải là số nguyên' })
  @Min(0)
  shelfLifeFrozenDays?: number | null;

  @ApiPropertyOptional({ minimum: 0 })
  @IsInt()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  shelfLifeChilledDays?: number;

  @ApiPropertyOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  @IsOptional()
  isB2b?: boolean;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  ingredients?: string;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  ingredientsEn?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsObject({ message: 'nutritionJson phải là một object hợp lệ' })
  @IsOptional()
  nutritionJson?: Record<string, any> | null;

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  images?: string[];

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  description?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  descriptionEn?: string | null;

  @ApiPropertyOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}
