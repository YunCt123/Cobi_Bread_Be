import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { B2bRfqStatus, BusinessType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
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
    description: 'Danh sách các dòng sản phẩm sỉ quan tâm',
    type: [String],
    example: ['Bánh Mì Đông Lạnh B2B', 'Bánh Mì Que'],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  productInterests?: string[];

  @ApiPropertyOptional({ example: 'Cần giao hàng lúc 6h sáng mỗi ngày' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class QueryB2bRfqDto {
  @ApiPropertyOptional({ enum: B2bRfqStatus })
  @IsOptional()
  @IsEnum(B2bRfqStatus)
  status?: B2bRfqStatus;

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

export class TrackB2bRfqDto {
  @ApiProperty({ example: 'RFQ-20261130-1234' })
  @IsString()
  @IsNotEmpty()
  code!: string;

  @ApiProperty({ example: 'procurement@example.com' })
  @IsEmail()
  email!: string;
}

export class UpdateB2bRfqStatusDto {
  @ApiProperty({ enum: B2bRfqStatus, example: B2bRfqStatus.QUOTED })
  @IsEnum(B2bRfqStatus)
  status!: B2bRfqStatus;

  @ApiPropertyOptional({
    example: 'Đã gửi báo giá sỉ qua email (chiết khấu 15% cho hợp đồng quý).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  adminNote?: string;
}
