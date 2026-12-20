import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { N8nOrAdminGuard } from '../n8n/n8n-or-admin.guard.js';
import { AiService } from './ai.service.js';
import { AiChatRequestDto, DailyBriefQueryDto } from './dto/ai-chat.dto.js';

interface RequestWithIp {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: {
    remoteAddress?: string;
  };
}

function resolveClientIp(req: RequestWithIp): string {
  const rawForwarded = req.headers['x-forwarded-for'];
  const forwarded = Array.isArray(rawForwarded)
    ? rawForwarded[0]
    : rawForwarded;
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    return forwarded.split(',')[0]?.trim() || 'unknown';
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

@ApiTags('ai')
@Controller('ai')
export class AiController {
  constructor(private readonly aiService: AiService) {}

  @Post('chat')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Chatbot tư vấn sản phẩm & tồn kho trên Storefront (Public, có rate limit)',
  })
  chat(@Body() dto: AiChatRequestDto, @Req() req: RequestWithIp) {
    return this.aiService.chat(dto, resolveClientIp(req));
  }

  @Get('daily-brief')
  @UseGuards(N8nOrAdminGuard)
  @ApiBearerAuth()
  @ApiHeader({
    name: 'x-n8n-api-key',
    required: false,
    description: 'Khóa nội bộ cho n8n gọi tự động mỗi sáng (thay thế JWT Admin)',
  })
  @ApiOperation({
    summary:
      'Tổng hợp doanh thu, đơn hàng, đơn treo & cảnh báo tồn kho hôm qua cho n8n Telegram (không chứa PII)',
  })
  getDailyBrief(@Query() query: DailyBriefQueryDto) {
    return this.aiService.getDailyBrief(query);
  }

  @Post('daily-brief/summarize')
  @HttpCode(HttpStatus.OK)
  @UseGuards(N8nOrAdminGuard)
  @ApiBearerAuth()
  @ApiHeader({
    name: 'x-n8n-api-key',
    required: false,
    description: 'Khóa nội bộ cho n8n gọi Gemini tóm tắt số liệu buổi sáng',
  })
  @ApiOperation({
    summary:
      'Gọi Gemini (free tier) viết đoạn tóm tắt 3–6 dòng từ số liệu tổng hợp; tự fallback về bản số liệu thô nếu lỗi/hết quota',
  })
  summarizeDailyBrief(@Body() payload: Record<string, unknown>) {
    return this.aiService.summarizeDailyBrief(payload);
  }
}
