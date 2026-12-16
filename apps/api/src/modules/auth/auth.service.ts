import {
  Injectable,
  BadRequestException,
  ConflictException,
  UnauthorizedException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import bcrypt from 'bcrypt';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ChangePasswordDto, RegisterDto, LoginDto } from './dto/auth.dto.js';
import type { JwtPayload } from './jwt.strategy.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase().trim();

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      throw new ConflictException('Email đã tồn tại trong hệ thống');
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(dto.password, salt);

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        fullName: dto.fullName.trim(),
        phone: dto.phone?.trim() || null,
        role: Role.CUSTOMER,
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        isActive: true,
        mustChangePassword: true,
        tempPasswordExpiresAt: true,
        addresses: true,
        role: true,
        branchId: true,
        createdAt: true,
      },
    });

    return {
      message: 'Đăng ký tài khoản thành công',
      user,
    };
  }

  async login(dto: LoginDto) {
    const email = dto.email.toLowerCase().trim();

    const user = await this.prisma.user.findUnique({
      where: { email },
      include: {
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            city: true,
            cityEn: true,
          },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException('Email hoặc mật khẩu không chính xác');
    }

    const isPasswordValid = await bcrypt.compare(
      dto.password,
      user.passwordHash,
    );
    if (!isPasswordValid) {
      throw new UnauthorizedException('Email hoặc mật khẩu không chính xác');
    }

    if (user.isActive === false) {
      throw new ForbiddenException(
        'Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên.',
      );
    }

    if (
      user.mustChangePassword &&
      user.tempPasswordExpiresAt &&
      user.tempPasswordExpiresAt.getTime() <= Date.now()
    ) {
      throw new UnauthorizedException(
        'Mật khẩu tạm đã hết hạn (quá 7 ngày). Vui lòng liên hệ Cobi Bread để được cấp lại.',
      );
    }

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      branchId: user.branchId,
      mustChangePassword: Boolean(user.mustChangePassword),
    };

    const accessToken = await this.jwtService.signAsync(payload);

    // Bỏ trường passwordHash khi trả về client
    const { passwordHash: _, ...userWithoutPassword } = user;

    return {
      accessToken,
      mustChangePassword: Boolean(user.mustChangePassword),
      user: userWithoutPassword,
    };
  }

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            city: true,
            cityEn: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('Người dùng không tồn tại');
    }

    if (user.isActive === false) {
      throw new ForbiddenException(
        'Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên.',
      );
    }

    if (
      user.mustChangePassword &&
      user.tempPasswordExpiresAt &&
      user.tempPasswordExpiresAt.getTime() <= Date.now()
    ) {
      throw new UnauthorizedException(
        'Mật khẩu tạm đã hết hạn (quá 7 ngày). Vui lòng liên hệ Cobi Bread để được cấp lại.',
      );
    }

    const isCurrentValid = await bcrypt.compare(
      dto.currentPassword,
      user.passwordHash,
    );
    if (!isCurrentValid) {
      throw new UnauthorizedException('Mật khẩu hiện tại không chính xác');
    }

    if (dto.newPassword === dto.currentPassword) {
      throw new BadRequestException(
        'Mật khẩu mới phải khác mật khẩu hiện tại',
      );
    }

    const salt = await bcrypt.genSalt(10);
    const newPasswordHash = await bcrypt.hash(dto.newPassword, salt);

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash: newPasswordHash,
        mustChangePassword: false,
        tempPasswordExpiresAt: null,
      },
      include: {
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            city: true,
            cityEn: true,
          },
        },
      },
    });

    const payload: JwtPayload = {
      sub: updated.id,
      email: updated.email,
      role: updated.role,
      branchId: updated.branchId,
      mustChangePassword: false,
    };

    const accessToken = await this.jwtService.signAsync(payload);
    const { passwordHash: _, ...userWithoutPassword } = updated;

    return {
      message: 'Đổi mật khẩu thành công',
      accessToken,
      mustChangePassword: false,
      user: userWithoutPassword,
    };
  }

  logout() {
    return {
      message: 'Đăng xuất thành công',
    };
  }

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        isActive: true,
        mustChangePassword: true,
        tempPasswordExpiresAt: true,
        addresses: true,
        role: true,
        branchId: true,
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            address: true,
            addressEn: true,
            city: true,
            cityEn: true,
            openHours: true,
            phone: true,
            mapEmbedUrl: true,
            isActive: true,
          },
        },
        createdAt: true,
      },
    });

    if (!user) {
      throw new NotFoundException('Người dùng không tồn tại');
    }

    return user;
  }
}
