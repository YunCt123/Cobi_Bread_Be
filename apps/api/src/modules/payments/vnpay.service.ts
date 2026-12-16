import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import crypto from 'node:crypto';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const PAYMENT_EXPIRE_MINUTES = 15;

export interface VnpayConfig {
  tmnCode: string;
  hashSecret: string;
  paymentUrl: string;
  returnUrl: string;
  ipnUrl: string;
}

export interface CreateVnpayUrlInput {
  orderCode: string;
  totalAmount: number;
  ipAddr?: string;
  locale?: 'vn' | 'en';
  now?: Date;
}

export interface CreateVnpayUrlResult {
  paymentUrl: string;
  txnRef: string;
  createDate: string;
  expireDate: string;
  expiresAt: string;
}

function encodeVnpayParam(value: string): string {
  return encodeURIComponent(value).replace(/%20/g, '+');
}

function formatVnpayDate(date: Date): string {
  const vn = new Date(date.getTime() + VN_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    String(vn.getUTCFullYear()) +
    pad(vn.getUTCMonth() + 1) +
    pad(vn.getUTCDate()) +
    pad(vn.getUTCHours()) +
    pad(vn.getUTCMinutes()) +
    pad(vn.getUTCSeconds())
  );
}

export function parseVnpayPayDate(vnpPayDate?: string | null): Date | null {
  if (!vnpPayDate || !/^\d{14}$/.test(vnpPayDate)) {
    return null;
  }
  const year = Number(vnpPayDate.slice(0, 4));
  const month = Number(vnpPayDate.slice(4, 6));
  const day = Number(vnpPayDate.slice(6, 8));
  const hour = Number(vnpPayDate.slice(8, 10));
  const minute = Number(vnpPayDate.slice(10, 12));
  const second = Number(vnpPayDate.slice(12, 14));
  return new Date(
    Date.UTC(year, month - 1, day, hour, minute, second) - VN_OFFSET_MS,
  );
}

export function normalizeIpv4(raw?: string | string[]): string {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (!first) return '127.0.0.1';
  const candidate = first.split(',')[0]?.trim() ?? '';
  if (!candidate || candidate === '::1') return '127.0.0.1';
  if (candidate.startsWith('::ffff:')) {
    return candidate.slice(7);
  }
  return candidate;
}

@Injectable()
export class VnpayService {
  getConfig(): VnpayConfig {
    const requiredVars: Array<[keyof VnpayConfig, string]> = [
      ['tmnCode', 'VNPAY_TMN_CODE'],
      ['hashSecret', 'VNPAY_HASH_SECRET'],
      ['paymentUrl', 'VNPAY_PAYMENT_URL'],
      ['returnUrl', 'VNPAY_RETURN_URL'],
      ['ipnUrl', 'VNPAY_IPN_URL'],
    ];

    const missing: string[] = [];
    const values: Partial<VnpayConfig> = {};

    for (const [field, envName] of requiredVars) {
      const val = process.env[envName]?.trim();
      if (!val) {
        missing.push(envName);
      } else {
        values[field] = val;
      }
    }

    if (missing.length > 0) {
      throw new ServiceUnavailableException(
        `Chưa cấu hình đầy đủ biến môi trường VNPAY (thiếu: ${missing.join(', ')})`,
      );
    }

    return values as VnpayConfig;
  }

  getHashSecret(): string {
    const secret = process.env.VNPAY_HASH_SECRET?.trim();
    if (!secret) {
      throw new ServiceUnavailableException(
        'Chưa cấu hình đầy đủ biến môi trường VNPAY (thiếu: VNPAY_HASH_SECRET)',
      );
    }
    return secret;
  }

  private buildSignData(params: Record<string, unknown>): string {
    const sortedKeys = Object.keys(params)
      .filter((key) => {
        if (key === 'vnp_SecureHash' || key === 'vnp_SecureHashType') {
          return false;
        }
        const val = params[key];
        return val !== undefined && val !== null && String(val) !== '';
      })
      .sort();

    return sortedKeys
      .map((key) => {
        const rawValue = params[key];
        const strValue = Array.isArray(rawValue)
          ? String(rawValue[0] ?? '')
          : String(rawValue ?? '');
        return `${encodeVnpayParam(key)}=${encodeVnpayParam(strValue)}`;
      })
      .join('&');
  }

  signParams(params: Record<string, unknown>, hashSecret: string): {
    signData: string;
    secureHash: string;
  } {
    const signData = this.buildSignData(params);
    const secureHash = crypto
      .createHmac('sha512', hashSecret)
      .update(Buffer.from(signData, 'utf-8'))
      .digest('hex');
    return { signData, secureHash };
  }

  createPaymentUrl(input: CreateVnpayUrlInput): CreateVnpayUrlResult {
    const config = this.getConfig();
    const now = input.now ?? new Date();
    const expireAtDate = new Date(
      now.getTime() + PAYMENT_EXPIRE_MINUTES * 60 * 1000,
    );

    const createDate = formatVnpayDate(now);
    const expireDate = formatVnpayDate(expireAtDate);
    const uniqueSuffix = `${now.getTime()}${Math.floor(10 + Math.random() * 90)}`;
    const txnRef = `${input.orderCode}_${uniqueSuffix}`;

    const vnpParams: Record<string, string> = {
      vnp_Version: '2.1.0',
      vnp_Command: 'pay',
      vnp_TmnCode: config.tmnCode,
      vnp_Amount: String(Math.round(input.totalAmount * 100)),
      vnp_CurrCode: 'VND',
      vnp_TxnRef: txnRef,
      vnp_OrderInfo: `Thanh toan don hang ${input.orderCode}`,
      vnp_OrderType: 'other',
      vnp_Locale: input.locale === 'en' ? 'en' : 'vn',
      vnp_ReturnUrl: config.returnUrl,
      vnp_IpAddr: normalizeIpv4(input.ipAddr),
      vnp_CreateDate: createDate,
      vnp_ExpireDate: expireDate,
    };

    const { signData, secureHash } = this.signParams(
      vnpParams,
      config.hashSecret,
    );

    const paymentUrl = `${config.paymentUrl}?${signData}&vnp_SecureHash=${secureHash}`;

    return {
      paymentUrl,
      txnRef,
      createDate,
      expireDate,
      expiresAt: expireAtDate.toISOString(),
    };
  }

  verifySignature(query: Record<string, unknown>): boolean {
    const hashSecret = this.getHashSecret();
    const rawHash = query['vnp_SecureHash'];
    const receivedHash = (
      Array.isArray(rawHash) ? String(rawHash[0] ?? '') : String(rawHash ?? '')
    )
      .trim()
      .toLowerCase();

    if (!receivedHash || !/^[a-f0-9]+$/.test(receivedHash)) {
      return false;
    }

    const { secureHash } = this.signParams(query, hashSecret);
    const expectedBuf = Buffer.from(secureHash.toLowerCase(), 'utf-8');
    const receivedBuf = Buffer.from(receivedHash, 'utf-8');

    if (expectedBuf.length !== receivedBuf.length) {
      return false;
    }

    return crypto.timingSafeEqual(expectedBuf, receivedBuf);
  }

  extractOrderCode(txnRef?: string | null): string | null {
    if (!txnRef) return null;
    const trimmed = txnRef.trim();
    const match = trimmed.match(/^(CB-\d{8}-\d{4})(?:_|$)/i);
    if (match) {
      return match[1].toUpperCase();
    }
    const prefix = trimmed.split('_')[0]?.trim();
    return prefix ? prefix.toUpperCase() : null;
  }
}
