import { Injectable, Logger } from '@nestjs/common';
import crypto from 'node:crypto';
import {
  PayOS,
  type CreatePaymentLinkRequest,
  type CreatePaymentLinkResponse,
  type PaymentLink,
  type Webhook,
  type WebhookData,
} from '@payos/node';

export const PAYOS_MAX_DESCRIPTION_LENGTH = 25;
const PAYOS_DESCRIPTION_ALLOWED_REGEX = /^[A-Za-z0-9 ]{1,25}$/;

export interface PayosConfigStatus {
  configured: boolean;
  reason?: 'payos_not_configured';
}

/**
 * Chuẩn hóa nội dung chuyển khoản gửi sang payOS:
 * - Bỏ dấu gạch ngang & ký tự không phải chữ/số (vd: `CB-20261224-1234` -> `CB202612241234`, 14 ký tự).
 * - MB Bank liên kết trực tiếp hỗ trợ tối đa 25 ký tự không dấu.
 * - Validate độ dài 1..25 và chỉ gồm `[A-Za-z0-9 ]`.
 */
export function formatPayosDescription(orderCode: string): string {
  const cleaned = orderCode
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'D')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, PAYOS_MAX_DESCRIPTION_LENGTH);

  if (!cleaned || !PAYOS_DESCRIPTION_ALLOWED_REGEX.test(cleaned)) {
    throw new Error(
      `Nội dung chuyển khoản payOS không hợp lệ sau khi chuẩn hóa: '${orderCode}'`,
    );
  }

  return cleaned;
}

/**
 * Sinh `orderCode` số nguyên dương duy nhất an toàn cho cả PostgreSQL `BIGINT`
 * và JavaScript `Number.MAX_SAFE_INTEGER` (9007199254740991).
 */
export function generatePayosOrderCode(nowMs: number = Date.now()): number {
  const seconds = Math.floor(nowMs / 1000);
  const randomTail = crypto.randomInt(100, 999);
  const candidate = seconds * 1000 + randomTail;
  if (!Number.isSafeInteger(candidate) || candidate <= 0) {
    throw new Error('Không thể sinh payOS orderCode hợp lệ');
  }
  return candidate;
}

export function getPayosFrontendReturnUrls(orderId: string): {
  returnUrl: string;
  cancelUrl: string;
} {
  const rawOrigins = process.env.FRONTEND_URL ?? 'http://localhost:3000';
  const firstOrigin = rawOrigins
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)[0];
  const baseUrl = (firstOrigin || 'http://localhost:3000').replace(/\/+$/, '');
  const encodedOrderId = encodeURIComponent(orderId);

  return {
    returnUrl: `${baseUrl}/checkout/result?orderId=${encodedOrderId}&provider=payos&status=success`,
    cancelUrl: `${baseUrl}/checkout/result?orderId=${encodedOrderId}&provider=payos&status=cancelled`,
  };
}

export function parsePayosTransactionDateTime(value?: string | null): Date {
  if (!value || typeof value !== 'string') {
    return new Date();
  }
  const trimmed = value.trim();
  // Format payOS thường là "YYYY-MM-DD HH:mm:ss" theo giờ VN (+07:00)
  const vnMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/,
  );
  if (vnMatch) {
    const [, y, m, d, hh, mm, ss] = vnMatch;
    const parsed = new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}+07:00`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  const fallback = new Date(trimmed);
  return Number.isNaN(fallback.getTime()) ? new Date() : fallback;
}

@Injectable()
export class PayosService {
  private readonly logger = new Logger(PayosService.name);
  private cachedSignature = '';
  private client: PayOS | null = null;

  private readCredentials(): {
    clientId: string;
    apiKey: string;
    checksumKey: string;
  } | null {
    const clientId = process.env.PAYOS_CLIENT_ID?.trim() ?? '';
    const apiKey = process.env.PAYOS_API_KEY?.trim() ?? '';
    const checksumKey = process.env.PAYOS_CHECKSUM_KEY?.trim() ?? '';

    if (!clientId || !apiKey || !checksumKey) {
      return null;
    }

    return { clientId, apiKey, checksumKey };
  }

  getConfigStatus(): PayosConfigStatus {
    if (!this.readCredentials()) {
      return { configured: false, reason: 'payos_not_configured' };
    }
    return { configured: true };
  }

  isConfigured(): boolean {
    return this.getConfigStatus().configured;
  }

  private getClient(): PayOS {
    const creds = this.readCredentials();
    if (!creds) {
      throw new Error('payos_not_configured');
    }

    const sig = `${creds.clientId.length}:${creds.apiKey.length}:${creds.checksumKey.length}`;
    if (!this.client || this.cachedSignature !== sig) {
      this.client = new PayOS({
        clientId: creds.clientId,
        apiKey: creds.apiKey,
        checksumKey: creds.checksumKey,
      });
      this.cachedSignature = sig;
    }

    return this.client;
  }

  async createPaymentLink(
    payload: CreatePaymentLinkRequest,
  ): Promise<CreatePaymentLinkResponse> {
    if (!PAYOS_DESCRIPTION_ALLOWED_REGEX.test(payload.description)) {
      throw new Error(
        `description gửi payOS không hợp lệ (tối đa ${PAYOS_MAX_DESCRIPTION_LENGTH} ký tự chữ/số không dấu)`,
      );
    }
    const client = this.getClient();
    const res = await client.paymentRequests.create(payload);
    this.logger.log(
      `payOS payment link created (orderCode=${payload.orderCode}, paymentLinkId=${res.paymentLinkId})`,
    );
    return res;
  }

  async getPaymentLink(orderCode: number): Promise<PaymentLink> {
    const client = this.getClient();
    return client.paymentRequests.get(orderCode);
  }

  async verifyWebhook(webhookBody: Webhook): Promise<WebhookData> {
    const client = this.getClient();
    return client.webhooks.verify(webhookBody);
  }
}
