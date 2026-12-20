import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsBooleanString,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class UpsertBranchPaymentConfigDto {
  @ApiProperty({
    example: 'VCB',
    description: 'Mã viết tắt ngân hàng (ví dụ: VCB, MB, TCB, ACB, BIDV...)',
  })
  @IsString()
  @IsNotEmpty({ message: 'bankCode không được để trống' })
  @MaxLength(20)
  bankCode!: string;

  @ApiPropertyOptional({
    example: '970436',
    description:
      'Mã BIN NAPAS 6 chữ số (tự động điền nếu bankCode nằm trong danh mục ngân hàng phổ biến)',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, {
    message: 'bankBin phải gồm đúng 6 chữ số chuẩn NAPAS',
  })
  bankBin?: string;

  @ApiPropertyOptional({
    example: 'Vietcombank',
    description: 'Tên hiển thị ngân hàng',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  bankName?: string;

  @ApiProperty({
    example: '0123456789',
    description: 'Số tài khoản ngân hàng nhận tiền của chi nhánh (nhạy cảm)',
  })
  @IsString()
  @IsNotEmpty({ message: 'accountNumber không được để trống' })
  @MaxLength(30)
  accountNumber!: string;

  @ApiProperty({
    example: 'CONG TY COBI BREAD CN QUAN 7',
    description: 'Tên chủ tài khoản (sẽ chuẩn hóa in hoa không dấu)',
  })
  @IsString()
  @IsNotEmpty({ message: 'accountName không được để trống' })
  @MaxLength(70)
  accountName!: string;

  @ApiPropertyOptional({
    example: true,
    default: true,
    description: 'Bật / tắt cho phép thanh toán VietQR tại chi nhánh này',
  })
  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;

  @ApiPropertyOptional({
    example: 'Vui lòng giữ nguyên nội dung chuyển khoản là mã đơn hàng',
    maxLength: 300,
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  paymentNote?: string | null;
}

export class UpdateBranchPaymentConfigDto {
  @ApiPropertyOptional({ example: 'VCB' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  bankCode?: string;

  @ApiPropertyOptional({ example: '970436' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, {
    message: 'bankBin phải gồm đúng 6 chữ số chuẩn NAPAS',
  })
  bankBin?: string;

  @ApiPropertyOptional({ example: 'Vietcombank' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  bankName?: string;

  @ApiPropertyOptional({ example: '0123456789' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  accountNumber?: string;

  @ApiPropertyOptional({ example: 'CONG TY COBI BREAD' })
  @IsOptional()
  @IsString()
  @MaxLength(70)
  accountName?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;

  @ApiPropertyOptional({ example: 'Ghi đúng mã đơn hàng khi chuyển khoản' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  paymentNote?: string | null;
}

export class ConfirmManualPaymentDto {
  @ApiPropertyOptional({
    example: 'FT26353123456789',
    description:
      'Mã tham chiếu giao dịch sao kê ngân hàng (tùy chọn; tự sinh mã đối soát nội bộ nếu bỏ trống)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  paymentReference?: string;

  @ApiPropertyOptional({
    example: 'Đã đối chiếu nhận đủ tiền qua sao kê VCB',
    maxLength: 300,
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class QueryPendingTransfersDto {
  @ApiPropertyOptional({
    example: 'all',
    description: 'Lọc theo chi nhánh (chỉ dành cho ADMIN; BRANCH_MANAGER tự khóa theo chi nhánh mình)',
  })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({
    example: 'true',
    description:
      'Mặc định tự động quét & hủy các đơn QR đã quá hạn trước khi trả danh sách (true | false)',
  })
  @IsOptional()
  @IsBooleanString()
  autoSweepExpired?: string;
}

export class TrackOrderPaymentQueryDto {
  @ApiProperty({ example: 'CB-20261219-1234' })
  @IsString()
  @IsNotEmpty()
  orderCode!: string;

  @ApiProperty({ example: 'customer@example.com' })
  @IsEmail()
  email!: string;

  @ApiPropertyOptional({
    example: 'false',
    description:
      'Truyền true nếu trang chờ thanh toán cần lấy lại chuỗi QR khi F5 (chỉ trả khi đơn còn UNPAID và chưa hết hạn)',
  })
  @IsOptional()
  @IsBooleanString()
  includeQr?: string;
}
