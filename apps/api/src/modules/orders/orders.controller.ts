import {
  Controller,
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
import { Role } from '@prisma/client';
import { OrdersService } from './orders.service.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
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
    private readonly jwtService: JwtService,
  ) {}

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
      try {
        const decoded: any = this.jwtService.decode(token);
        userId = decoded?.sub ?? decoded?.userId ?? null;
      } catch {
        userId = null;
      }
    }

    return this.ordersService.createOrder(dto, userId);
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
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Danh sách đơn hàng quản trị (ADMIN xem tất cả; BRANCH_MANAGER chỉ xem đơn thuộc đúng chi nhánh mình, kèm currentBranchRemainingQty)',
  })
  async findAll(
    @Query() query: QueryOrdersDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.ordersService.findAll(
      query,
      user.role as Role,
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
