import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { B2bRfqService } from './b2b-rfq.service.js';
import {
  CreateB2bRfqDto,
  QueryB2bRfqDto,
  UpdateB2bRfqStatusDto,
} from './dto/b2b-rfq.dto.js';

@ApiTags('B2B RFQ')
@Controller('b2b-rfq')
export class B2bRfqController {
  constructor(private readonly b2bRfqService: B2bRfqService) {}

  @Post()
  @ApiOperation({
    summary: 'Gửi yêu cầu báo giá sỉ B2B (Public)',
  })
  async create(@Body() dto: CreateB2bRfqDto) {
    return this.b2bRfqService.create(dto);
  }

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Danh sách yêu cầu báo giá sỉ B2B (Chỉ Admin)',
  })
  async findAll(@Query() query: QueryB2bRfqDto) {
    return this.b2bRfqService.findAll(query);
  }

  @Patch(':id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Cập nhật trạng thái yêu cầu báo giá sỉ B2B (Chỉ Admin)',
  })
  async updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateB2bRfqStatusDto,
  ) {
    return this.b2bRfqService.updateStatus(id, dto);
  }
}
