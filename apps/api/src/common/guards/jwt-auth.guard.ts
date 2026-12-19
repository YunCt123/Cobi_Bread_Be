import {
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { ALLOW_PENDING_PASSWORD_CHANGE_KEY } from '../decorators/allow-pending-password-change.decorator.js';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const activated = (await super.canActivate(context)) as boolean;
    if (!activated) {
      return false;
    }

    const allowPending = this.reflector?.getAllAndOverride<boolean>(
      ALLOW_PENDING_PASSWORD_CHANGE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (allowPending) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    if (request?.user?.mustChangePassword) {
      throw new ForbiddenException(
        'Tài khoản đang sử dụng mật khẩu tạm, vui lòng đổi mật khẩu trước khi tiếp tục sử dụng hệ thống',
      );
    }

    return true;
  }
}
