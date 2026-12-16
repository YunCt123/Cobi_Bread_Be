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
import { BranchScopeGuard } from '../../common/guards/branch-scope.guard.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { CreatePosOrderDto } from '../orders/dto/create-pos-order.dto.js';
import {
  CreateStockReportDto,
  QueryStockReportsDto,
  StaffSalesReportQueryDto,
} from './dto/staff.dto.js';
import { StaffService } from './staff.service.js';

@ApiTags('Staff Operations (POS & Stock Reports)')
@ApiBearerAuth()
@Controller('staff')
export class StaffController {
  constructor(private readonly staffService: StaffService) {}

  @Post('pos-orders')
  @UseGuards(JwtAuthGuard, RolesGuard, BranchScopeGuard)
  @Roles(Role.STAFF)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Tạo đơn bán hàng tại quầy (POS) cho nhân viên chi nhánh (STAFF) — trừ tồn FEFO, hoàn tất ngay',
  })
  async createPosOrder(
    @Body() dto: CreatePosOrderDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.staffService.createPosOrder(dto, user.userId, user.branchId);
  }

  @Get('reports/sales')
  @UseGuards(JwtAuthGuard, RolesGuard, BranchScopeGuard)
  @Roles(Role.STAFF, Role.BRANCH_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary:
      'Báo cáo tổng hợp bán tại quầy (POS) theo ngày/khoảng ngày (STAFF/BRANCH_MANAGER chỉ thấy chi nhánh mình)',
  })
  async getSalesReport(
    @Query() query: StaffSalesReportQueryDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.staffService.getSalesReport(
      query,
      user.role as Role,
      user.branchId,
    );
  }

  @Post('stock-reports')
  @UseGuards(JwtAuthGuard, RolesGuard, BranchScopeGuard)
  @Roles(Role.STAFF)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Nhân viên gửi báo cáo tồn kho bánh còn lại & đề xuất nhập thêm (STAFF) — lưu DB và bắn webhook n8n staff-stock-report',
  })
  async createStockReport(
    @Body() dto: CreateStockReportDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.staffService.createStockReport(dto, user.userId, user.branchId);
  }

  @Get('stock-reports')
  @UseGuards(JwtAuthGuard, RolesGuard, BranchScopeGuard)
  @Roles(Role.STAFF, Role.BRANCH_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary:
      'Danh sách báo cáo tồn kho từ nhân viên (STAFF/BRANCH_MANAGER chỉ thấy chi nhánh mình; ADMIN xem tất cả)',
  })
  async listStockReports(
    @Query() query: QueryStockReportsDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.staffService.listStockReports(
      query,
      user.role as Role,
      user.branchId,
    );
  }

  @Patch('stock-reports/:id/read')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.BRANCH_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary:
      'Đánh dấu báo cáo tồn kho đã đọc (BRANCH_MANAGER đúng chi nhánh / ADMIN)',
  })
  async markStockReportAsRead(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.staffService.markStockReportAsRead(
      id,
      user.role as Role,
      user.userId,
      user.branchId,
    );
  }
}
