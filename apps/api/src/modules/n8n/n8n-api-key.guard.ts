import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

interface RequestWithHeaders {
  headers: Record<string, string | string[] | undefined>;
}

@Injectable()
export class N8nApiKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RequestWithHeaders>();
    const rawHeader = request.headers['x-n8n-api-key'];
    const apiKey = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    const expectedKey = process.env.N8N_API_KEY;

    if (!expectedKey || !apiKey || apiKey !== expectedKey) {
      throw new UnauthorizedException('x-n8n-api-key không hợp lệ hoặc bị thiếu');
    }

    return true;
  }
}
