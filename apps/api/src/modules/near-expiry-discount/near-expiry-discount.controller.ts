import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { PutNearExpiryDiscountConfigDto } from './dto/near-expiry-discount.dto.js';
import { NearExpiryDiscountService } from './near-expiry-discount.service.js';

@ApiTags('Near-Expiry Discount Config')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.BRANCH_MANAGER)
@Controller('branches/:branchId/near-expiry-discount')
export class NearExpiryDiscountController {
  constructor(
    private readonly nearExpiryDiscountService: NearExpiryDiscountService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Xem cấu hình giảm giá lô cận date của chi nhánh (ADMIN mọi chi nhánh; BRANCH_MANAGER chỉ chi nhánh mình)',
  })
  async getConfig(
    @Param('branchId') branchId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.nearExpiryDiscountService.getBranchConfig(
      branchId,
      user.role as Role,
      user.branchId,
    );
  }

  @Put()
  @ApiOperation({
    summary:
      'Cập nhật toàn bộ cấu hình giảm giá lô cận date của chi nhánh trong 1 transaction (ADMIN mọi chi nhánh; BRANCH_MANAGER chỉ chi nhánh mình)',
  })
  async replaceConfig(
    @Param('branchId') branchId: string,
    @Body() dto: PutNearExpiryDiscountConfigDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.nearExpiryDiscountService.replaceBranchConfig(
      branchId,
      dto,
      user.role as Role,
      user.userId,
      user.branchId,
    );
  }
}
