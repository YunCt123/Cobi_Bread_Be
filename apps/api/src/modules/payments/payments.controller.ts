import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { N8nOrAdminGuard } from '../n8n/n8n-or-admin.guard.js';
import {
  ConfirmManualPaymentDto,
  QueryPendingTransfersDto,
  TrackOrderPaymentQueryDto,
  UpdateBranchPaymentConfigDto,
  UpsertBranchPaymentConfigDto,
} from './dto/branch-payment-config.dto.js';
import { PaymentsService } from './payments.service.js';

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get('banks')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Danh mục ngân hàng NAPAS 247 phổ biến (bankCode, bankBin, bankName) hỗ trợ form cấu hình VietQR',
  })
  listSupportedBanks() {
    return this.paymentsService.listSupportedBanks();
  }

  @Get('qr-availability')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Kiểm tra trạng thái bật VietQR của các chi nhánh trên Storefront (KHÔNG trả số tài khoản)',
  })
  getPublicQrAvailability(@Query('branchId') branchId?: string) {
    return this.paymentsService.getPublicQrAvailability(branchId);
  }

  @Get('branches/:branchId/qr-availability')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Kiểm tra chi nhánh cụ thể có bật VietQR hay không cho Checkout (KHÔNG trả số tài khoản)',
  })
  getBranchQrAvailability(@Param('branchId') branchId: string) {
    return this.paymentsService.getPublicQrAvailability(branchId);
  }

  @Get('track')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Polling trạng thái chờ thanh toán cho khách vãng lai hoặc khách đăng nhập (khớp orderCode + email)',
  })
  trackOrderPayment(@Query() query: TrackOrderPaymentQueryDto) {
    return this.paymentsService.trackOrderPayment(query);
  }

  @Get('branch-configs')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Danh sách cấu hình thanh toán QR của toàn bộ chi nhánh (chỉ ADMIN, số tài khoản đã được che một phần)',
  })
  listAdminBranchConfigs() {
    return this.paymentsService.listAdminBranchConfigs();
  }

  @Get('branch-configs/:branchId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Chi tiết cấu hình thanh toán QR của một chi nhánh cho form chỉnh sửa (chỉ ADMIN)',
  })
  getAdminBranchConfig(@Param('branchId') branchId: string) {
    return this.paymentsService.getAdminBranchConfig(branchId);
  }

  @Put('branch-configs/:branchId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Tạo mới hoặc cập nhật cấu hình thanh toán QR cho chi nhánh (chỉ ADMIN, có lưu audit người sửa)',
  })
  upsertBranchConfig(
    @Param('branchId') branchId: string,
    @Body() dto: UpsertBranchPaymentConfigDto,
    @CurrentUser('userId') adminUserId: string,
  ) {
    return this.paymentsService.upsertBranchConfig(branchId, dto, adminUserId);
  }

  @Patch('branch-configs/:branchId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Cập nhật từng trường cấu hình thanh toán QR của chi nhánh, ví dụ bật/tắt nhanh isEnabled (chỉ ADMIN)',
  })
  updateBranchConfig(
    @Param('branchId') branchId: string,
    @Body() dto: UpdateBranchPaymentConfigDto,
    @CurrentUser('userId') adminUserId: string,
  ) {
    return this.paymentsService.updateBranchConfig(branchId, dto, adminUserId);
  }

  @Delete('branch-configs/:branchId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Xóa cấu hình thanh toán QR của một chi nhánh (chỉ ADMIN)',
  })
  deleteBranchConfig(
    @Param('branchId') branchId: string,
    @CurrentUser('userId') adminUserId: string,
  ) {
    return this.paymentsService.deleteBranchConfig(branchId, adminUserId);
  }

  @Get('pending-transfers')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Danh sách đơn chờ chuyển khoản (VIETQR / BANK_TRANSFER đang UNPAID) để đối chiếu sao kê và bấm xác nhận',
  })
  listPendingTransfers(
    @Query() query: QueryPendingTransfersDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.paymentsService.listPendingTransfers(
      query,
      user.role as Role,
      user.branchId,
    );
  }

  @Post('orders/:orderId/confirm')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Xác nhận đã nhận tiền chuyển khoản / VietQR (Phương án 1: idempotent, kích hoạt gửi Telegram/Gmail đúng 1 lần)',
  })
  confirmManualTransferPayment(
    @Param('orderId') orderId: string,
    @Body() dto: ConfirmManualPaymentDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.paymentsService.confirmManualTransferPayment(orderId, dto, {
      userId: user.userId,
      role: user.role as Role,
      branchId: user.branchId,
    });
  }

  @Post('expire-overdue')
  @HttpCode(HttpStatus.OK)
  @UseGuards(N8nOrAdminGuard)
  @ApiBearerAuth()
  @ApiHeader({
    name: 'x-n8n-api-key',
    required: false,
    description: 'Cho phép n8n / cron gọi quét đơn VietQR quá hạn định kỳ',
  })
  @ApiOperation({
    summary:
      'Quét & hủy các đơn VietQR quá hạn chưa thanh toán (2h bánh tươi / 24h bánh đông lạnh-khô), hoàn tồn kho theo đúng batchId còn hạn',
  })
  expireOverdueQrOrders() {
    return this.paymentsService.expireOverdueQrOrders();
  }

  @Get('vnpay/ipn')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'VNPAY IPN Callback (nguồn sự thật duy nhất về thanh toán, xác thực HMAC-SHA512 & idempotent)',
  })
  async handleVnpayIpn(@Query() query: Record<string, unknown>) {
    return this.paymentsService.handleVnpayIpn(query);
  }

  @Get('vnpay/verify-return')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Kiểm tra chữ ký VNPAY Return URL cho FE và trả kèm trạng thái thanh toán hiện tại từ DB',
  })
  async verifyVnpayReturn(@Query() query: Record<string, unknown>) {
    return this.paymentsService.verifyVnpayReturn(query);
  }
}
