import { BadRequestException, Injectable } from '@nestjs/common';

export interface SupportedVietQrBank {
  bankCode: string;
  bankBin: string;
  bankName: string;
}

/**
 * Danh mục BIN NAPAS 247 phổ biến tại Việt Nam để Admin chọn nhanh trên trang quản trị
 * (vẫn hỗ trợ nhập BIN 6 chữ số bất kỳ nếu ngân hàng nằm ngoài danh sách gợi ý).
 */
export const VIETQR_SUPPORTED_BANKS: readonly SupportedVietQrBank[] = [
  { bankCode: 'VCB', bankBin: '970436', bankName: 'Vietcombank' },
  { bankCode: 'ICB', bankBin: '970415', bankName: 'VietinBank' },
  { bankCode: 'CTG', bankBin: '970415', bankName: 'VietinBank' },
  { bankCode: 'BIDV', bankBin: '970418', bankName: 'BIDV' },
  { bankCode: 'VBA', bankBin: '970405', bankName: 'Agribank' },
  { bankCode: 'TCB', bankBin: '970407', bankName: 'Techcombank' },
  { bankCode: 'MB', bankBin: '970422', bankName: 'MB Bank' },
  { bankCode: 'ACB', bankBin: '970416', bankName: 'ACB' },
  { bankCode: 'VPB', bankBin: '970432', bankName: 'VPBank' },
  { bankCode: 'TPB', bankBin: '970423', bankName: 'TPBank' },
  { bankCode: 'STB', bankBin: '970403', bankName: 'Sacombank' },
  { bankCode: 'HDB', bankBin: '970437', bankName: 'HDBank' },
  { bankCode: 'VIB', bankBin: '970441', bankName: 'VIB' },
  { bankCode: 'SHB', bankBin: '970443', bankName: 'SHB' },
  { bankCode: 'MSB', bankBin: '970426', bankName: 'MSB' },
  { bankCode: 'OCB', bankBin: '970448', bankName: 'OCB' },
  { bankCode: 'SEAB', bankBin: '970440', bankName: 'SeABank' },
  { bankCode: 'LPB', bankBin: '970449', bankName: 'LPBank' },
  { bankCode: 'EIB', bankBin: '970431', bankName: 'Eximbank' },
  { bankCode: 'NAB', bankBin: '970428', bankName: 'Nam A Bank' },
  { bankCode: 'BAB', bankBin: '970409', bankName: 'Bac A Bank' },
  { bankCode: 'BVB', bankBin: '970438', bankName: 'BaoViet Bank' },
  { bankCode: 'VCCB', bankBin: '970454', bankName: 'BVBank' },
  { bankCode: 'SHBVN', bankBin: '970424', bankName: 'Shinhan Bank' },
  { bankCode: 'WOO', bankBin: '970457', bankName: 'Woori Bank' },
];

export interface BuildVietQrInput {
  bankBin: string;
  accountNumber: string;
  amount: number;
  transferContent: string;
}

function tlv(id: string, value: string): string {
  const byteLength = Buffer.byteLength(value, 'utf8');
  if (byteLength > 99) {
    throw new BadRequestException(
      `Trường dữ liệu VietQR (tag ${id}) vượt quá độ dài tối đa 99 byte`,
    );
  }
  return `${id}${String(byteLength).padStart(2, '0')}${value}`;
}

/**
 * CRC-16/CCITT-FALSE theo đặc tả EMVCo QRCPS & NAPAS 247 VietQR v1.0:
 * - Polynomial: 0x1021
 * - Initial value: 0xFFFF
 * - Reflect In/Out: false, XorOut: 0x0000
 */
export function computeEmvCoCrc16(input: string): string {
  const bytes = Buffer.from(input, 'utf8');
  let crc = 0xffff;

  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }

  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export function parseEmvCoTlv(payload: string): Map<string, string> {
  const result = new Map<string, string>();
  let idx = 0;
  while (idx + 4 <= payload.length) {
    const tag = payload.slice(idx, idx + 2);
    const len = Number(payload.slice(idx + 2, idx + 4));
    if (!Number.isInteger(len) || len < 0 || idx + 4 + len > payload.length) {
      break;
    }
    result.set(tag, payload.slice(idx + 4, idx + 4 + len));
    idx += 4 + len;
  }
  return result;
}

@Injectable()
export class VietQrService {
  listSupportedBanks(): SupportedVietQrBank[] {
    const seenBins = new Set<string>();
    const unique: SupportedVietQrBank[] = [];
    for (const bank of VIETQR_SUPPORTED_BANKS) {
      const key = `${bank.bankCode}:${bank.bankBin}`;
      if (seenBins.has(key)) continue;
      seenBins.add(key);
      unique.push(bank);
    }
    return unique;
  }

  resolveBankMetadata(input: {
    bankCode: string;
    bankBin?: string | null;
    bankName?: string | null;
  }): SupportedVietQrBank {
    const normalizedCode = input.bankCode.trim().toUpperCase();
    if (!/^[A-Z0-9]{2,20}$/.test(normalizedCode)) {
      throw new BadRequestException(
        'Mã ngân hàng (bankCode) phải gồm 2–20 ký tự chữ hoặc số',
      );
    }

    const matchedByCode = VIETQR_SUPPORTED_BANKS.find(
      (b) => b.bankCode === normalizedCode,
    );

    const resolvedBin = (input.bankBin?.trim() || matchedByCode?.bankBin || '').trim();
    if (!/^\d{6}$/.test(resolvedBin)) {
      throw new BadRequestException(
        'Mã BIN ngân hàng (bankBin) bắt buộc đúng 6 chữ số chuẩn NAPAS (ví dụ 970436)',
      );
    }

    const matchedByBin = VIETQR_SUPPORTED_BANKS.find(
      (b) => b.bankBin === resolvedBin,
    );
    const resolvedName = (
      input.bankName?.trim() ||
      matchedByCode?.bankName ||
      matchedByBin?.bankName ||
      normalizedCode
    ).trim();

    return {
      bankCode: normalizedCode,
      bankBin: resolvedBin,
      bankName: resolvedName,
    };
  }

  /**
   * Chuẩn hóa và kiểm tra định dạng số tài khoản ngân hàng.
   * TUYỆT ĐỐI KHÔNG đưa giá trị số tài khoản vào message lỗi hay log.
   */
  normalizeAccountNumber(raw: string): string {
    const compact = raw.replace(/\s+/g, '').trim();
    if (!/^[A-Za-z0-9]{6,25}$/.test(compact)) {
      throw new BadRequestException(
        'Số tài khoản ngân hàng không hợp lệ (chỉ chấp nhận 6–25 ký tự chữ hoặc số, không ký tự đặc biệt)',
      );
    }
    return compact;
  }

  /**
   * Che một phần số tài khoản khi hiển thị ở danh sách Admin (chỉ giữ 4 ký tự cuối, hoặc 3 ký tự nếu ngắn <= 7).
   */
  maskAccountNumber(accountNumber: string): string {
    const trimmed = accountNumber.trim();
    if (trimmed.length <= 4) {
      return '****';
    }
    const visibleCount = trimmed.length <= 7 ? 3 : 4;
    const maskedLen = Math.max(4, trimmed.length - visibleCount);
    return `${'*'.repeat(maskedLen)}${trimmed.slice(-visibleCount)}`;
  }

  /**
   * Chuẩn hóa tên chủ tài khoản sang chữ in hoa không dấu chuẩn ngân hàng (2–70 ký tự).
   */
  normalizeAccountName(raw: string): string {
    const ascii = raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();

    if (!/^[A-Z0-9 .,&'-]{2,70}$/.test(ascii)) {
      throw new BadRequestException(
        'Tên chủ tài khoản không hợp lệ (2–70 ký tự chữ cái, số, khoảng trắng)',
      );
    }
    return ascii;
  }

  /**
   * Sinh chuỗi EMVCo / NAPAS 247 VietQR động (Point of Initiation = 12) hoàn toàn local, không gọi dịch vụ ngoài.
   */
  buildQrPayload(input: BuildVietQrInput): string {
    const bankBin = input.bankBin.trim();
    if (!/^\d{6}$/.test(bankBin)) {
      throw new BadRequestException('bankBin không hợp lệ khi sinh VietQR');
    }

    const accountNumber = this.normalizeAccountNumber(input.accountNumber);
    const roundedAmount = Math.round(input.amount);
    if (!Number.isFinite(roundedAmount) || roundedAmount <= 0) {
      throw new BadRequestException(
        'Số tiền thanh toán VietQR phải lớn hơn 0 VNĐ',
      );
    }

    const sanitizedContent = input.transferContent
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .replace(/[^A-Za-z0-9 -]/g, '')
      .trim()
      .slice(0, 50);

    if (!sanitizedContent) {
      throw new BadRequestException(
        'Nội dung chuyển khoản VietQR không được để trống',
      );
    }

    const beneficiaryOrg = tlv('00', bankBin) + tlv('01', accountNumber);
    const merchantAccountInfo =
      tlv('00', 'A000000727') +
      tlv('01', beneficiaryOrg) +
      tlv('02', 'QRIBFTTA');

    const additionalData = tlv('08', sanitizedContent);

    const bodyWithoutCrc =
      tlv('00', '01') +
      tlv('01', '12') +
      tlv('38', merchantAccountInfo) +
      tlv('53', '704') +
      tlv('54', String(roundedAmount)) +
      tlv('58', 'VN') +
      tlv('62', additionalData) +
      '6304';

    const crc = computeEmvCoCrc16(bodyWithoutCrc);
    return `${bodyWithoutCrc}${crc}`;
  }

  verifyQrPayloadCrc(qrPayload: string): boolean {
    if (typeof qrPayload !== 'string' || qrPayload.length < 12) {
      return false;
    }
    const crcTagIndex = qrPayload.length - 8;
    if (qrPayload.slice(crcTagIndex, crcTagIndex + 4) !== '6304') {
      return false;
    }
    const expected = computeEmvCoCrc16(qrPayload.slice(0, crcTagIndex + 4));
    return qrPayload.slice(-4).toUpperCase() === expected;
  }
}
