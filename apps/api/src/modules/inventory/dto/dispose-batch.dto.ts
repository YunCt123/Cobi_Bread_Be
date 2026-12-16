import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class DisposeBatchDto {
  @ApiProperty({
    example: 'Bánh hết hạn sử dụng, đã tiêu hủy theo quy trình VSATTP',
    description: 'Lý do xuất hủy lô hàng đã hết hạn',
  })
  @IsString()
  @IsNotEmpty({ message: 'Lý do xuất hủy (reason) không được để trống' })
  @MaxLength(1000)
  reason!: string;
}
