import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class AvailabilityQueryDto {
  @ApiPropertyOptional({
    description: 'ID chi nhánh cần kiểm tra tồn kho khả dụng',
    example: '7def3842-0cc6-4acf-8f23-dbafc5626786',
  })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({
    description:
      'ID 1 sản phẩm cụ thể (nếu truyền sẽ trả về chi tiết các lô FEFO khả dụng của sản phẩm đó)',
  })
  @IsOptional()
  @IsString()
  productId?: string;

  @ApiPropertyOptional({
    description:
      'Danh sách ID sản phẩm phân tách bởi dấu phẩy (dùng khi kiểm tra nhiều món trong giỏ hàng tại chi nhánh)',
    example: 'prod-1,prod-2',
  })
  @IsOptional()
  @IsString()
  productIds?: string;

  @ApiPropertyOptional({
    enum: ['vi', 'en'],
    default: 'vi',
    description: 'Ngôn ngữ hiển thị tên chi nhánh',
  })
  @IsOptional()
  @IsString()
  lang?: string;
}
