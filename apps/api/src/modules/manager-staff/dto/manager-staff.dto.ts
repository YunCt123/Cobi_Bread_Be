import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

const PHONE_REGEX = /^(?=.{9,15}$)\+?[0-9]+$/;
const PHONE_MESSAGE =
  'Số điện thoại phải gồm 9 đến 15 ký tự số (có thể bắt đầu bằng +)';

export class QueryManagerStaffDto {
  @ApiPropertyOptional({
    description: 'Tìm kiếm theo họ tên, email hoặc số điện thoại',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Lọc theo trạng thái hoạt động (true/false); bỏ trống là tất cả',
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === '' || value === undefined || value === null) return undefined;
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    return value;
  })
  @IsBoolean({ message: 'isActive phải là true hoặc false' })
  isActive?: boolean;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class CreateManagerStaffDto {
  @ApiProperty({ example: 'Nguyễn Minh Quân', minLength: 2, maxLength: 100 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Họ tên phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Họ tên không được để trống' })
  @MinLength(2, { message: 'Họ tên phải có từ 2 đến 100 ký tự' })
  @MaxLength(100, { message: 'Họ tên phải có từ 2 đến 100 ký tự' })
  fullName!: string;

  @ApiProperty({ example: 'staff.q7@cobibread.com' })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'Email không hợp lệ' })
  @IsNotEmpty({ message: 'Email không được để trống' })
  email!: string;

  @ApiPropertyOptional({ example: '0901234567', nullable: true })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @ValidateIf((_, value) => value !== undefined && value !== null && value !== '')
  @IsString({ message: 'Số điện thoại phải là chuỗi ký tự' })
  @Matches(PHONE_REGEX, { message: PHONE_MESSAGE })
  phone?: string | null;

  @ApiProperty({ example: 'StaffPass@2026', minLength: 8, maxLength: 128 })
  @IsString({ message: 'Mật khẩu phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Mật khẩu không được để trống' })
  @MinLength(8, { message: 'Mật khẩu phải có ít nhất 8 ký tự' })
  @MaxLength(128, { message: 'Mật khẩu tối đa 128 ký tự' })
  password!: string;
}

export class UpdateManagerStaffDto {
  @ApiPropertyOptional({
    example: 'Nguyễn Minh Quân',
    minLength: 2,
    maxLength: 100,
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Họ tên phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Họ tên không được để trống' })
  @MinLength(2, { message: 'Họ tên phải có từ 2 đến 100 ký tự' })
  @MaxLength(100, { message: 'Họ tên phải có từ 2 đến 100 ký tự' })
  fullName?: string;

  @ApiPropertyOptional({ example: '+84901234567', nullable: true })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @ValidateIf((_, value) => value !== undefined && value !== null && value !== '')
  @IsString({ message: 'Số điện thoại phải là chuỗi ký tự' })
  @Matches(PHONE_REGEX, { message: PHONE_MESSAGE })
  phone?: string | null;
}

export class UpdateManagerStaffStatusDto {
  @ApiProperty({ example: false })
  @IsBoolean({ message: 'isActive phải là kiểu boolean' })
  isActive!: boolean;
}
