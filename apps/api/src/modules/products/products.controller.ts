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
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { ProductsService } from './products.service.js';
import { QueryProductDto } from './dto/query-product.dto.js';
import { CreateProductDto } from './dto/create-product.dto.js';
import { UpdateProductDto } from './dto/update-product.dto.js';
import { BatchBranchAvailabilityDto } from './dto/branch-availability.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';

@ApiTags('Products')
@Controller('products')
export class ProductsController {
  constructor(
    private readonly productsService: ProductsService,
    private readonly jwtService: JwtService,
  ) {}

  private async isPrivilegedRequest(req: Request): Promise<boolean> {
    const authHeader = req.headers.authorization;
    if (
      !authHeader ||
      typeof authHeader !== 'string' ||
      !authHeader.startsWith('Bearer ')
    ) {
      return false;
    }

    try {
      const token = authHeader.substring(7);
      const payload = await this.jwtService.verifyAsync<{ role?: Role }>(token);
      return (
        payload?.role === Role.ADMIN || payload?.role === Role.BRANCH_MANAGER
      );
    } catch {
      return false;
    }
  }

  @Get('admin')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Danh sách sản phẩm cho Admin/Manager (bao gồm tồn kho quantity & sản phẩm ẩn)',
  })
  async findAllAdmin(@Query() query: QueryProductDto) {
    return this.productsService.findAll(query, {
      includeQuantity: true,
      includeInactive: true,
    });
  }

  @Get()
  @ApiOperation({
    summary:
      'Danh sách sản phẩm Storefront (ẩn quantity đối với khách, hiện quantity nếu có token ADMIN/BRANCH_MANAGER)',
  })
  async findAll(@Query() query: QueryProductDto, @Req() req: Request) {
    const includeQuantity = await this.isPrivilegedRequest(req);
    return this.productsService.findAll(query, { includeQuantity });
  }

  @Post('branch-availability')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Kiểm tra tồn kho khả dụng (AVAILABLE, chưa hết hạn) theo chi nhánh cho nhiều sản phẩm trong giỏ hàng (Public)',
  })
  async getBatchBranchAvailability(@Body() dto: BatchBranchAvailabilityDto) {
    return this.productsService.getBatchBranchAvailability(dto.productIds);
  }

  @Get(':id/branch-availability')
  @ApiOperation({
    summary:
      'Kiểm tra tồn kho khả dụng (AVAILABLE, chưa hết hạn) của sản phẩm trên từng chi nhánh (Public)',
  })
  async getBranchAvailability(@Param('id') id: string) {
    return this.productsService.getBranchAvailability(id);
  }

  @Get(':slug')
  @ApiOperation({
    summary:
      'Chi tiết sản phẩm theo slug (?lang=vi|en, ẩn quantity đối với khách)',
  })
  @ApiQuery({ name: 'lang', required: false, enum: ['vi', 'en'] })
  async findBySlug(
    @Param('slug') slug: string,
    @Req() req: Request,
    @Query('lang') lang?: string,
  ) {
    const includeQuantity = await this.isPrivilegedRequest(req);
    return this.productsService.findBySlug(slug, lang, includeQuantity);
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Tạo sản phẩm mới kèm tồn kho quantity (ADMIN)' })
  async create(@Body() dto: CreateProductDto) {
    return this.productsService.create(dto);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.BRANCH_MANAGER)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Cập nhật thông tin hoặc số lượng tồn kho quantity sản phẩm (ADMIN / BRANCH_MANAGER)',
  })
  async update(@Param('id') id: string, @Body() dto: UpdateProductDto) {
    return this.productsService.update(id, dto);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Xóa sản phẩm (ADMIN)' })
  async remove(@Param('id') id: string) {
    return this.productsService.remove(id);
  }
}
