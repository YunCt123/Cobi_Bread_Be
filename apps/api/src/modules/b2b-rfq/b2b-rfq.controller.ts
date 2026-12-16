import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { B2bRfqService } from './b2b-rfq.service.js';
import {
  ApproveB2bRfqDto,
  CreateB2bRfqDto,
  QueryB2bRfqDto,
  TrackB2bRfqDto,
  UpdateB2bRfqStatusDto,
} from './dto/b2b-rfq.dto.js';

@ApiTags('B2B RFQ')
@Controller('b2b-rfq')
export class B2bRfqController {
  constructor(private readonly b2bRfqService: B2bRfqService) {}

  @Post()
  @UseGuards(OptionalJwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Gửi yêu cầu báo giá sỉ B2B (Public + Optional JWT Auth)',
  })
  async create(
    @Body() dto: CreateB2bRfqDto,
    @CurrentUser() user: CurrentUserPayload | null,
  ) {
    return this.b2bRfqService.create(dto, user?.userId ?? null);
  }

  @Get('my')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Danh sách yêu cầu báo giá sỉ của tài khoản đang đăng nhập',
  })
  async findMyRfqs(@CurrentUser() user: CurrentUserPayload) {
    return this.b2bRfqService.findMyRfqs(user.userId, user.email);
  }

  @Get('track')
  @ApiOperation({
    summary:
      'Tra cứu trạng thái & phản hồi báo giá B2B theo rfqCode và email (Public)',
  })
  async trackRfq(@Query() query: TrackB2bRfqDto) {
    return this.b2bRfqService.trackRfq(query.code, query.email);
  }

  @Patch(':id/cancel')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Chính chủ hủy yêu cầu báo giá sỉ (chỉ khi trạng thái là NEW)',
  })
  async cancelRfq(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.b2bRfqService.cancelRfq(id, user.userId, user.email);
  }

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER, Role.STAFF)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Danh sách yêu cầu báo giá sỉ B2B (ADMIN / BRANCH_MANAGER / STAFF)',
  })
  async findAll(@Query() query: QueryB2bRfqDto) {
    return this.b2bRfqService.findAll(query);
  }

  @Patch(':id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER, Role.STAFF)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Cập nhật trạng thái & adminNote RFQ B2B (chuyển sang WON tự động cấp/nâng cấp tài khoản B2B và gửi mail qua n8n)',
  })
  async updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateB2bRfqStatusDto,
  ) {
    return this.b2bRfqService.updateStatus(id, dto);
  }

  @Post(':id/approve')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER, Role.STAFF)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Duyệt RFQ B2B (chuyển trạng thái WON, tự động tạo/nâng cấp tài khoản B2B kèm mật khẩu tạm 7 ngày và bắn webhook b2b-account-created)',
  })
  async approveRfq(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveB2bRfqDto,
  ) {
    return this.b2bRfqService.approveRfq(id, dto);
  }
}
