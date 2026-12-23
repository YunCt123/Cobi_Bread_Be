import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import {
  CreateManagerStaffDto,
  QueryManagerStaffDto,
  UpdateManagerStaffDto,
  UpdateManagerStaffStatusDto,
} from './dto/manager-staff.dto.js';
import { ManagerStaffService } from './manager-staff.service.js';

@ApiTags('Manager Staff')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.BRANCH_MANAGER)
@Controller('manager/staff')
export class ManagerStaffController {
  constructor(private readonly managerStaffService: ManagerStaffService) {}

  @Get()
  @ApiOperation({
    summary:
      'Danh sách nhân viên (STAFF) thuộc chi nhánh của Quản lý chi nhánh (BRANCH_MANAGER)',
  })
  async listStaff(
    @CurrentUser('userId') managerUserId: string,
    @Query() query: QueryManagerStaffDto,
  ) {
    return this.managerStaffService.listStaff(managerUserId, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Tạo tài khoản nhân viên (STAFF) thuộc chi nhánh của Quản lý chi nhánh (ép cứng role=STAFF và branchId theo manager)',
  })
  async createStaff(
    @CurrentUser('userId') managerUserId: string,
    @Body() dto: CreateManagerStaffDto,
  ) {
    return this.managerStaffService.createStaff(managerUserId, dto);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Cập nhật họ tên và số điện thoại cho STAFF thuộc chi nhánh mình',
  })
  async updateStaff(
    @CurrentUser('userId') managerUserId: string,
    @Param('id') id: string,
    @Body() dto: UpdateManagerStaffDto,
  ) {
    return this.managerStaffService.updateStaff(managerUserId, id, dto);
  }

  @Patch(':id/status')
  @ApiOperation({
    summary:
      'Khóa / mở khóa tài khoản STAFF thuộc chi nhánh mình (khóa chặn ngay cả JWT cũ)',
  })
  async updateStaffStatus(
    @CurrentUser('userId') managerUserId: string,
    @Param('id') id: string,
    @Body() dto: UpdateManagerStaffStatusDto,
  ) {
    return this.managerStaffService.updateStaffStatus(managerUserId, id, dto);
  }

  @Post(':id/reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Đặt lại mật khẩu tạm ngẫu nhiên (14 ký tự, hiệu lực 7 ngày, bắt đổi mật khẩu khi đăng nhập) cho STAFF thuộc chi nhánh mình',
  })
  async resetStaffPassword(
    @CurrentUser('userId') managerUserId: string,
    @Param('id') id: string,
  ) {
    return this.managerStaffService.resetStaffPassword(managerUserId, id);
  }
}
