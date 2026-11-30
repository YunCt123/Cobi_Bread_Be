import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class N8nService {
  private readonly logger = new Logger(N8nService.name);
  private static readonly TIMEOUT_MS = 5000;

  async emit(path: string, payload: Record<string, unknown>): Promise<void> {
    if (process.env.N8N_ENABLED !== 'true') {
      return;
    }

    const baseUrl = process.env.N8N_WEBHOOK_BASE_URL?.trim();
    if (!baseUrl) {
      this.logger.warn(
        `N8N_WEBHOOK_BASE_URL chưa được cấu hình, bỏ qua webhook '${path}'`,
      );
      return;
    }

    const normalizedBase = baseUrl.replace(/\/+$/, '');
    const normalizedPath = path.replace(/^\/+/, '');
    const targetUrl = `${normalizedBase}/${normalizedPath}`;

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, N8nService.TIMEOUT_MS);

    try {
      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-n8n-api-key': process.env.N8N_API_KEY ?? '',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        this.logger.warn(
          `n8n webhook '${path}' trả về HTTP ${response.status} ${response.statusText}`,
        );
      }
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Không thể gửi n8n webhook '${path}' tới ${targetUrl}: ${reason}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
