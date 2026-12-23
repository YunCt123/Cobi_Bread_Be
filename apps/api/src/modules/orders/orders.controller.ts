import {
  Controller,
  ForbiddenException,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtService } from '@nestjs/jwt';
import { PaymentMethod, Role } from '@prisma/client';
import { OrdersService } from './orders.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { QuoteOrderDto } from './dto/quote-order.dto.js';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto.js';
import { QueryOrdersDto } from './dto/query-orders.dto.js';
import { AssignOrderBranchDto } from './dto/assign-order-branch.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator.js';

@ApiTags('Orders')
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly paymentsService: PaymentsService,
    private readonly jwtService: JwtService,
  ) {}

  @Post('quote')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Tính lại giá giỏ hàng theo lô FEFO & giảm giá cận date tại chi nhánh (Public + Optional JWT nhận diện B2B)',
  })
  async quoteOrder(@Body() dto: QuoteOrderDto, @Req() req: Request) {
    let userId: string | null = null;
    const authHeader = req.headers.authorization;
    if (
      authHeader &&
      typeof authHeader === 'string' &&
      authHeader.startsWith('Bearer ')
    ) {
      const token = authHeader.substring(7);
      try {
        const decoded: any = await this.jwtService.verifyAsync(token);
        userId = decoded?.sub ?? decoded?.userId ?? null;
      } catch {
        userId = null;
      }
    }

    return this.ordersService.quoteOrder(dto, userId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Đặt hàng B2C theo chi nhánh (bắt buộc branchId, trừ tồn kho AVAILABLE theo FEFO trong transaction; chỉ chấp nhận COD / BANK_TRANSFER)',
  })
  async createOrder(@Body() dto: CreateOrderDto, @Req() req: Request) {
    let userId: string | null = null;
    const authHeader = req.headers.authorization;
    if (
      authHeader &&
      typeof authHeader === 'string' &&
      authHeader.startsWith('Bearer ')
    ) {
      const token = authHeader.substring(7);
      let decoded: any = null;
      try {
        decoded = await this.jwtService.verifyAsync(token);
      } catch {
        decoded = null;
      }
      if (decoded?.mustChangePassword) {
        throw new ForbiddenException(
          'Tài khoản đang sử dụng mật khẩu tạm, vui lòng đổi mật khẩu trước khi tiếp tục sử dụng hệ thống',
        );
      }
      userId = decoded?.sub ?? decoded?.userId ?? null;
    }

    const created = await this.ordersService.createOrder(dto, userId);
    if (created.paymentMethod === PaymentMethod.VIETQR) {
      const vietQr = await this.paymentsService.getVietQrForOrder(created);
      return { ...created, vietQr };
    }
    return created;
  }

  @Get('my-orders')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Danh sách đơn hàng của tài khoản đang đăng nhập' })
  async getMyOrders(@CurrentUser('userId') userId: string) {
    return this.ordersService.getMyOrders(userId);
  }

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER, Role.STAFF)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Danh sách đơn hàng quản trị (ADMIN xem tất cả; BRANCH_MANAGER & STAFF xem mọi đơn thuộc chi nhánh mình gồm online và POS; mặc định ẩn đơn đã lưu trữ trừ khi includeArchived=true)',
  })
  async findAll(
    @Query() query: QueryOrdersDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.ordersService.findAll(
      query,
      user.role as Role,
      user.branchId,
      user.userId,
    );
  }

  @Post(':id/pay/vnpay')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Khởi tạo link thanh toán VNPAY Sandbox/Production (chỉ chủ đơn / Admin, cho đơn BANK_TRANSFER chưa PAID)',
  })
  async payWithVnpay(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
    @Body() body?: { locale?: 'vn' | 'en' },
  ) {
    const forwardedFor = req.headers['x-forwarded-for'];
    const rawIp =
      (Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor) ??
      req.ip ??
      req.socket?.remoteAddress;

    return this.paymentsService.createVnpayPaymentForOrder(
      id,
      user.role as Role,
      user.userId,
      rawIp,
      body?.locale,
    );
  }

  @Get(':id/payment-info')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Lấy trạng thái thanh toán hiện tại của đơn hàng từ DB (chủ đơn / Admin / Branch Manager)',
  })
  async getPaymentInfo(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.paymentsService.getOrderPaymentInfo(
      id,
      user.role as Role,
      user.userId,
      user.branchId,
    );
  }

  @Get(':id/packing-slip')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER, Role.STAFF)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Dữ liệu chuẩn hóa cho in phiếu soạn bánh (ADMIN / BRANCH_MANAGER / STAFF đúng chi nhánh)',
  })
  async getPackingSlip(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.ordersService.getPackingSlip(
      id,
      user.role as Role,
      user.userId,
      user.branchId,
    );
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Chi tiết đơn hàng theo ID' })
  async findOne(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.ordersService.findOne(
      id,
      user.role as Role,
      user.userId,
      user.branchId,
    );
  }

  @Patch(':id/assign-branch')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Gán chi nhánh xử lý cho đơn hàng mới (ADMIN gán bất kỳ chi nhánh; BRANCH_MANAGER nhận về chi nhánh mình)',
  })
  async assignBranch(
    @Param('id') id: string,
    @Body() dto: AssignOrderBranchDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.ordersService.assignBranch(
      id,
      dto,
      user.role as Role,
      user.branchId,
    );
  }

  @Post(':id/restore')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER, Role.STAFF)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Khôi phục đơn hàng CANCELLED về trạng thái trước hủy (hoặc PENDING), kiểm tra & trừ lại tồn kho FEFO trong transaction (ADMIN / BRANCH_MANAGER / STAFF đúng chi nhánh)',
  })
  async restoreOrder(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.ordersService.restoreOrder(
      id,
      user.role as Role,
      user.branchId,
    );
  }

  @Post(':id/recreate')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER, Role.STAFF)
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Tạo đơn mới ở trạng thái PENDING từ đơn CANCELLED (tính lại giá hiện tại gồm giảm cận date, giữ nguyên đơn gốc CANCELLED) (ADMIN / BRANCH_MANAGER / STAFF đúng chi nhánh)',
  })
  async recreateOrder(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.ordersService.recreateOrder(
      id,
      user.role as Role,
      user.userId,
      user.branchId,
    );
  }

  @Patch(':id/archive')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER, Role.STAFF)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Lưu trữ đơn hàng CANCELLED để ẩn khỏi danh sách mặc định (ADMIN / BRANCH_MANAGER / STAFF đúng chi nhánh)',
  })
  async archiveOrder(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.ordersService.archiveOrder(
      id,
      user.role as Role,
      user.branchId,
    );
  }

  @Patch(':id/status')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Cập nhật trạng thái đơn hàng (kiểm tra/trừ tồn kho khi CONFIRMED, hoàn kho khi hủy đơn đã xác nhận)',
  })
  async updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateOrderStatusDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.ordersService.updateStatus(
      id,
      dto,
      user.role as Role,
      user.userId,
      user.branchId,
    );
  }
}
