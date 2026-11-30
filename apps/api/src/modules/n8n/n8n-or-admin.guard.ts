import {
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '@prisma/client';

interface AuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  user?: {
    role?: Role;
  };
}

@Injectable()
export class N8nOrAdminGuard extends AuthGuard('jwt') {
  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const rawHeader = request.headers['x-n8n-api-key'];
    const apiKey = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;

    if (apiKey !== undefined) {
      const expectedKey = process.env.N8N_API_KEY;
      if (!expectedKey || apiKey !== expectedKey) {
        throw new UnauthorizedException('x-n8n-api-key không hợp lệ');
      }
      return true;
    }

    const authenticated = await Promise.resolve(super.canActivate(context));
    if (!authenticated) {
      return false;
    }

    if (request.user?.role !== Role.ADMIN) {
      throw new ForbiddenException(
        'Truy cập bị từ chối: Yêu cầu quyền ADMIN hoặc x-n8n-api-key hợp lệ',
      );
    }

    return true;
  }
}
