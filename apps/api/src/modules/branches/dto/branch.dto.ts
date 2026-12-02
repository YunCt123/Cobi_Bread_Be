import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  ValidateIf,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class QueryBranchesDto {
  @ApiPropertyOptional({ enum: ['vi', 'en'], default: 'vi' })
  @IsString()
  @IsOptional()
  lang?: string;

  @ApiPropertyOptional({ example: 'Hồ Chí Minh' })
  @IsString()
  @IsOptional()
  region?: string;

  @ApiPropertyOptional({ example: 10.7294 })
  @Type(() => Number)
  @IsNumber()
  @IsOptional()
  lat?: number;

  @ApiPropertyOptional({ example: 106.7217 })
  @Type(() => Number)
  @IsNumber()
  @IsOptional()
  lng?: number;
}

export class CreateBranchDto {
  @ApiProperty({ example: 'Cobi Bread Thảo Điền' })
  @IsString()
  @IsNotEmpty({ message: 'Tên chi nhánh không được để trống' })
  name!: string;

  @ApiPropertyOptional({ example: 'Cobi Bread Thao Dien', nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  nameEn?: string | null;

  @ApiProperty({ example: '12 Quốc Hương, Thảo Điền, TP. Thủ Đức' })
  @IsString()
  @IsNotEmpty({ message: 'Địa chỉ không được để trống' })
  address!: string;

  @ApiPropertyOptional({
    example: '12 Quoc Huong, Thao Dien, Thu Duc City',
    nullable: true,
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  addressEn?: string | null;

  @ApiProperty({ example: 'TP. Hồ Chí Minh' })
  @IsString()
  @IsNotEmpty({ message: 'Thành phố không được để trống' })
  city!: string;

  @ApiPropertyOptional({ example: 'Ho Chi Minh City', nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  cityEn?: string | null;

  @ApiPropertyOptional({ example: 'Hồ Chí Minh', default: 'Hồ Chí Minh' })
  @IsString()
  @IsOptional()
  region?: string;

  @ApiPropertyOptional({ example: 10.7294, nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Type(() => Number)
  @IsNumber()
  latitude?: number | null;

  @ApiPropertyOptional({ example: 106.7217, nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Type(() => Number)
  @IsNumber()
  longitude?: number | null;

  @ApiProperty({ example: '07:00 - 22:00' })
  @IsString()
  @IsNotEmpty({ message: 'Giờ mở cửa không được để trống' })
  openHours!: string;

  @ApiProperty({ example: '028 5411 7799' })
  @IsString()
  @IsNotEmpty({ message: 'Số điện thoại không được để trống' })
  phone!: string;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  mapEmbedUrl?: string | null;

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

export class UpdateBranchDto {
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
  address?: string;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  addressEn?: string | null;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  city?: string;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  cityEn?: string | null;

  @ApiPropertyOptional({ example: 'Hồ Chí Minh' })
  @IsString()
  @IsOptional()
  region?: string;

  @ApiPropertyOptional({ example: 10.7294, nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Type(() => Number)
  @IsNumber()
  latitude?: number | null;

  @ApiPropertyOptional({ example: 106.7217, nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Type(() => Number)
  @IsNumber()
  longitude?: number | null;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  openHours?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  phone?: string;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  mapEmbedUrl?: string | null;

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
