import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { StorageType } from '@prisma/client';

export class CreateProductDto {
  @ApiProperty({ example: 'CB-BMKT-PM-75' })
  @IsString()
  @IsNotEmpty({ message: 'SKU không được để trống' })
  sku!: string;

  @ApiProperty({ example: 'Bánh Mì Kem Tươi Phô Mai 75g' })
  @IsString()
  @IsNotEmpty({ message: 'Tên sản phẩm không được để trống' })
  name!: string;

  @ApiPropertyOptional({ example: 'Fresh Cream Cheese Bread 75g', nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  nameEn?: string | null;

  @ApiPropertyOptional({ example: 'banh-mi-kem-tuoi-pho-mai-75g' })
  @IsString()
  @IsOptional()
  slug?: string;

  @ApiProperty({ example: 'uuid-category-id' })
  @IsString()
  @IsNotEmpty({ message: 'categoryId không được để trống' })
  categoryId!: string;

  @ApiProperty({ example: 29000, minimum: 0 })
  @IsInt()
  @Min(0, { message: 'Giá sản phẩm phải lớn hơn hoặc bằng 0' })
  @Type(() => Number)
  price!: number;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 0,
    example: 24000,
    description: 'Giá sỉ B2B (VNĐ); để trống/null sẽ áp chiết khấu sỉ mặc định 15%',
  })
  @Transform(({ value }) =>
    value === '' || value === null || value === undefined
      ? null
      : Number(value),
  )
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsInt({ message: 'Giá sỉ (wholesalePrice) phải là số nguyên' })
  @Min(0, { message: 'Giá sỉ (wholesalePrice) phải lớn hơn hoặc bằng 0' })
  wholesalePrice?: number | null;

  @ApiPropertyOptional({ default: 0, minimum: 0, example: 100 })
  @IsInt({ message: 'Số lượng (quantity) phải là số nguyên' })
  @Min(0, { message: 'Số lượng (quantity) phải lớn hơn hoặc bằng 0' })
  @IsOptional()
  @Type(() => Number)
  quantity?: number;

  @ApiProperty({ example: 75, minimum: 0 })
  @IsInt()
  @Min(0, { message: 'Trọng lượng (netWeightG) phải lớn hơn hoặc bằng 0' })
  @Type(() => Number)
  netWeightG!: number;

  @ApiProperty({ enum: StorageType, example: StorageType.FRESH })
  @IsEnum(StorageType, {
    message: 'storageType phải là FRESH, FROZEN hoặc AMBIENT',
  })
  storageType!: StorageType;

  @ApiPropertyOptional({ nullable: true, example: 30 })
  @Transform(({ value }) =>
    value === '' || value === null || value === undefined
      ? null
      : Number(value),
  )
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsInt({ message: 'shelfLifeFrozenDays phải là số nguyên' })
  @Min(0)
  shelfLifeFrozenDays?: number | null;

  @ApiProperty({ example: 3, minimum: 0 })
  @IsInt()
  @Min(0, { message: 'Hạn dùng lạnh (shelfLifeChilledDays) phải lớn hơn hoặc bằng 0' })
  @Type(() => Number)
  shelfLifeChilledDays!: number;

  @ApiPropertyOptional({ default: false })
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  @IsOptional()
  isB2b?: boolean;

  @ApiProperty({ example: 'Bột mì, sữa tươi, phô mai Mascarpone' })
  @IsString()
  @IsNotEmpty({ message: 'Thành phần (ingredients) không được để trống' })
  ingredients!: string;

  @ApiPropertyOptional({ example: 'Wheat flour, fresh milk, Mascarpone cheese', nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  ingredientsEn?: string | null;

  @ApiPropertyOptional({ nullable: true, example: { energyKcal: 285 } })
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

  @ApiPropertyOptional({ default: true })
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}
