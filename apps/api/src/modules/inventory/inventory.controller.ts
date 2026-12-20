import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { InventoryService } from './inventory.service.js';
import { QueryBatchesDto } from './dto/query-batches.dto.js';
import { CreateBatchDto } from './dto/create-batch.dto.js';
import { UpdateBatchDto } from './dto/update-batch.dto.js';
import { AvailabilityQueryDto } from './dto/availability-query.dto.js';
import { DisposeBatchDto } from './dto/dispose-batch.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { BranchScopeGuard } from '../../common/guards/branch-scope.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator.js';
import { N8nOrAdminGuard } from '../n8n/n8n-or-admin.guard.js';

@ApiTags('Inventory')
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Get('alerts')
  @UseGuards(N8nOrAdminGuard)
  @ApiBearerAuth()
  @ApiHeader({
    name: 'x-n8n-api-key',
    required: false,
    description: 'API key dành cho n8n Cron Workflow (hoặc dùng JWT ADMIN)',
  })
  @ApiOperation({
    summary:
      'Lấy cảnh báo lô hàng sắp hết hạn (<= 2 ngày), đã hết hạn & sản phẩm sắp hết hàng (<= 10), hỗ trợ ?branchId=all|<uuid> (n8n API Key hoặc Admin)',
  })
  async getAlerts(@Query('branchId') branchId?: string) {
    return this.inventoryService.getAlerts(branchId);
  }

  @Get('availability')
  @ApiOperation({
    summary:
      'Kiểm tra tồn kho khả dụng (status=AVAILABLE, chưa hết hạn) theo chi nhánh (hỗ trợ 1 productId, nhiều productIds phân tách dấu phẩy, hoặc toàn bộ sản phẩm của chi nhánh) (Public)',
  })
  async getAvailability(@Query() query: AvailabilityQueryDto) {
    return this.inventoryService.getAvailability(query);
  }

  @Get('batches')
  @UseGuards(JwtAuthGuard, RolesGuard, BranchScopeGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER, Role.STAFF)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Danh sách lô hàng FEFO (hỗ trợ lọc branchId, productId, expiringWithinDays; STAFF/BRANCH_MANAGER chỉ xem chi nhánh mình)',
  })
  async findBatches(
    @Query() query: QueryBatchesDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.inventoryService.findBatches(
      query,
      user.role as Role,
      user.branchId,
    );
  }

  @Post('batches')
  @UseGuards(JwtAuthGuard, RolesGuard, BranchScopeGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Nhập lô hàng tồn kho mới (ADMIN / BRANCH_MANAGER)' })
  async createBatch(
    @Body() dto: CreateBatchDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.inventoryService.createBatch(
      dto,
      user.role as Role,
      user.branchId,
    );
  }

  @Patch('batches/:id/receive')
  @UseGuards(JwtAuthGuard, RolesGuard, BranchScopeGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Xác nhận chi nhánh đã nhận lô hàng (chuyển IN_TRANSIT -> AVAILABLE, ghi nhận receivedAt & receivedById)',
  })
  async receiveBatch(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.inventoryService.receiveBatch(
      id,
      user.role as Role,
      user.userId,
      user.branchId,
    );
  }

  @Post('batches/:id/dispose')
  @UseGuards(JwtAuthGuard, RolesGuard, BranchScopeGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Xuất hủy lô hàng đã hết hạn (chỉ cho phép EXPIRED -> DISPOSED, ghi nhận người xử lý, thời gian và lý do)',
  })
  async disposeBatch(
    @Param('id') id: string,
    @Body() dto: DisposeBatchDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.inventoryService.disposeBatch(
      id,
      dto,
      user.role as Role,
      user.userId,
      user.branchId,
    );
  }

  @Patch('batches/:id')
  @UseGuards(JwtAuthGuard, RolesGuard, BranchScopeGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Cập nhật số lượng hoặc hạn dùng lô hàng (ADMIN / BRANCH_MANAGER)',
  })
  async updateBatch(
    @Param('id') id: string,
    @Body() dto: UpdateBatchDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.inventoryService.updateBatch(
      id,
      dto,
      user.role as Role,
      user.branchId,
    );
  }

  @Delete('batches/:id')
  @UseGuards(JwtAuthGuard, RolesGuard, BranchScopeGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Xóa lô hàng tồn kho (ADMIN / BRANCH_MANAGER theo chi nhánh)',
  })
  async removeBatch(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.inventoryService.removeBatch(
      id,
      user.role as Role,
      user.branchId,
    );
  }
}
