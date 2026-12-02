import { ApiProperty } from '@nestjs/swagger';
import { ArrayMinSize, IsArray, IsString } from 'class-validator';

export class BatchBranchAvailabilityDto {
  @ApiProperty({
    type: [String],
    example: ['prod-uuid-1', 'prod-uuid-2'],
    description: 'Danh sách ID sản phẩm trong giỏ hàng cần kiểm tra tồn kho theo chi nhánh',
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'productIds phải chứa ít nhất 1 sản phẩm' })
  @IsString({ each: true })
  productIds!: string[];
}
