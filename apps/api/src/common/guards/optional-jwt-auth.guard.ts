import { ForbiddenException, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { CurrentUserPayload } from '../decorators/current-user.decorator.js';

@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  override handleRequest<TUser = CurrentUserPayload | null>(
    err: unknown,
    user: TUser | false,
  ): TUser | null {
    if (err || !user) {
      return null;
    }
    if ((user as unknown as CurrentUserPayload).mustChangePassword) {
      throw new ForbiddenException(
        'Tài khoản đang sử dụng mật khẩu tạm, vui lòng đổi mật khẩu trước khi tiếp tục sử dụng hệ thống',
      );
    }
    return user;
  }
}
