import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBooleanString,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class AiChatHistoryItemDto {
  @ApiProperty({ enum: ['user', 'assistant'], example: 'user' })
  @IsString()
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @ApiProperty({
    example: 'Bánh sừng trâu còn hàng ở Quận 1 không?',
    maxLength: 500,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  content!: string;
}

export class AiChatRequestDto {
  @ApiProperty({
    description: 'Câu hỏi của khách trên storefront (tối đa 500 ký tự)',
    example: 'Gợi ý bánh ăn sáng còn hàng ở chi nhánh này',
    maxLength: 500,
  })
  @IsString()
  @IsNotEmpty({ message: 'Tin nhắn không được để trống' })
  @MaxLength(500, { message: 'Tin nhắn không được vượt quá 500 ký tự' })
  message!: string;

  @ApiPropertyOptional({
    description: 'ID chi nhánh khách đang chọn trên storefront (nếu có)',
    example: 'branch-uuid',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  branchId?: string;

  @ApiPropertyOptional({
    description: 'Mã phiên trình duyệt để giới hạn tần suất theo phiên',
    example: 'sess_123456',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sessionId?: string;

  @ApiPropertyOptional({
    description: 'Ngôn ngữ giao diện hiện tại (vi | en)',
    enum: ['vi', 'en'],
    default: 'vi',
  })
  @IsOptional()
  @IsString()
  @IsIn(['vi', 'en'])
  lang?: 'vi' | 'en';

  @ApiPropertyOptional({
    description: 'Lịch sử hội thoại ngắn trong phiên (tối đa 8 lượt gần nhất)',
    type: [AiChatHistoryItemDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => AiChatHistoryItemDto)
  history?: AiChatHistoryItemDto[];
}

export class DailyBriefQueryDto {
  @ApiPropertyOptional({
    description:
      'Ngày báo cáo theo múi giờ Việt Nam (YYYY-MM-DD). Mặc định là ngày hôm qua.',
    example: '2026-12-18',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'date phải đúng định dạng YYYY-MM-DD',
  })
  date?: string;

  @ApiPropertyOptional({
    description:
      'Nếu true và BE có GEMINI_API_KEY, BE đính kèm thêm đoạn tóm tắt AI (3-6 dòng)',
    example: 'true',
  })
  @IsOptional()
  @IsBooleanString()
  includeAi?: string;

  @ApiPropertyOptional({
    description:
      'Nếu true, kiểm tra chống gửi trùng theo ngày ở tầng BE (mặc định false cho xem thử)',
    example: 'false',
  })
  @IsOptional()
  @IsBooleanString()
  claimSend?: string;

  @ApiPropertyOptional({
    description:
      'Nếu true, cho phép bỏ qua chống gửi trùng khi chạy thử chủ động',
    example: 'false',
  })
  @IsOptional()
  @IsBooleanString()
  force?: string;
}
