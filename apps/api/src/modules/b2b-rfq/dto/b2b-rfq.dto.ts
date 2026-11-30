import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BusinessType, RfqStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  Allow,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateB2bRfqDto {
  @ApiProperty({ example: 'The Coffee House - Q7' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  companyName!: string;

  @ApiProperty({ example: 'Nguyễn Văn A' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  contactName!: string;

  @ApiProperty({ example: 'procurement@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: '0901234567' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  phone!: string;

  @ApiProperty({ enum: BusinessType, example: BusinessType.CAFE })
  @IsEnum(BusinessType)
  businessType!: BusinessType;

  @ApiProperty({ example: '200-500 bánh/ngày' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  expectedVolume!: string;

  @ApiPropertyOptional({
    description: 'Danh sách hoặc mô tả các dòng sản phẩm sỉ quan tâm',
    example: ['Bánh Mì Kem Tươi', 'Croissant Bơ Pháp'],
  })
  @IsOptional()
  @Allow()
  productInterests?: unknown;

  @ApiPropertyOptional({ example: 'Cần giao hàng lúc 6h sáng mỗi ngày' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class QueryB2bRfqDto {
  @ApiPropertyOptional({ enum: RfqStatus })
  @IsOptional()
  @IsEnum(RfqStatus)
  status?: RfqStatus;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class UpdateB2bRfqStatusDto {
  @ApiProperty({ enum: RfqStatus, example: RfqStatus.CONTACTED })
  @IsEnum(RfqStatus)
  status!: RfqStatus;
}
