import { Injectable } from '@nestjs/common';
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
    return user;
  }
}
