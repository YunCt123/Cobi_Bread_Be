import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  MAX_DISCOUNT_PERCENT,
  MAX_HOURS_BEFORE_EXPIRY,
  MIN_DISCOUNT_PERCENT,
  MIN_HOURS_BEFORE_EXPIRY,
} from '../near-expiry-pricing.helper.js';

export class NearExpiryDiscountRuleInputDto {
  @ApiProperty({
    example: 48,
    minimum: MIN_HOURS_BEFORE_EXPIRY,
    maximum: MAX_HOURS_BEFORE_EXPIRY,
    description: 'Số giờ còn lại trước khi hết hạn (số nguyên từ 1 đến 720)',
  })
  @Type(() => Number)
  @IsInt({ message: 'hoursBeforeExpiry phải là số nguyên' })
  @Min(MIN_HOURS_BEFORE_EXPIRY, {
    message: `hoursBeforeExpiry phải từ ${MIN_HOURS_BEFORE_EXPIRY} đến ${MAX_HOURS_BEFORE_EXPIRY} giờ`,
  })
  @Max(MAX_HOURS_BEFORE_EXPIRY, {
    message: `hoursBeforeExpiry phải từ ${MIN_HOURS_BEFORE_EXPIRY} đến ${MAX_HOURS_BEFORE_EXPIRY} giờ`,
  })
  hoursBeforeExpiry!: number;

  @ApiProperty({
    example: 20,
    minimum: MIN_DISCOUNT_PERCENT,
    maximum: MAX_DISCOUNT_PERCENT,
    description: 'Phần trăm giảm giá (số nguyên từ 0 đến 90)',
  })
  @Type(() => Number)
  @IsInt({ message: 'discountPercent phải là số nguyên' })
  @Min(MIN_DISCOUNT_PERCENT, {
    message: `discountPercent phải từ ${MIN_DISCOUNT_PERCENT} đến ${MAX_DISCOUNT_PERCENT}%`,
  })
  @Max(MAX_DISCOUNT_PERCENT, {
    message: `discountPercent phải từ ${MIN_DISCOUNT_PERCENT} đến ${MAX_DISCOUNT_PERCENT}%`,
  })
  discountPercent!: number;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean({ message: 'isActive phải là kiểu boolean' })
  isActive?: boolean;
}

export class PutNearExpiryDiscountConfigDto {
  @ApiProperty({
    example: true,
    description: 'Bật/tắt toàn bộ chương trình giảm giá cận date tại chi nhánh',
  })
  @IsBoolean({ message: 'programEnabled phải là kiểu boolean' })
  programEnabled!: boolean;

  @ApiPropertyOptional({
    example: false,
    default: false,
    description:
      'Áp dụng cho khách B2B hay không (mặc định false; khi true sẽ lấy mức giá thấp hơn giữa giá sỉ và giá cận date, không cộng dồn)',
  })
  @IsOptional()
  @IsBoolean({ message: 'applyToB2b phải là kiểu boolean' })
  applyToB2b?: boolean;

  @ApiProperty({
    type: [NearExpiryDiscountRuleInputDto],
    description: 'Danh sách mốc giờ và phần trăm giảm (thay thế toàn bộ cấu hình hiện tại trong 1 transaction)',
  })
  @IsArray({ message: 'rules phải là một mảng' })
  @ValidateNested({ each: true })
  @Type(() => NearExpiryDiscountRuleInputDto)
  rules!: NearExpiryDiscountRuleInputDto[];
}
