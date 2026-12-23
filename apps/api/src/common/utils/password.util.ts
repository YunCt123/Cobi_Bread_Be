import crypto from 'node:crypto';

export const TEMP_PASSWORD_VALID_DAYS = 7;
export const TEMP_PASSWORD_TTL_MS =
  TEMP_PASSWORD_VALID_DAYS * 24 * 60 * 60 * 1000;

/**
 * Sinh mật khẩu tạm ngẫu nhiên đủ mạnh (mặc định 14 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt).
 * Dùng `crypto.randomInt` an toàn mật mã; KHÔNG ghi log hay lưu bản rõ.
 */
export function generateStrongTempPassword(length = 14): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const special = '!@#$%&*';
  const all = upper + lower + digits + special;

  const chars = [
    upper[crypto.randomInt(upper.length)],
    lower[crypto.randomInt(lower.length)],
    digits[crypto.randomInt(digits.length)],
    special[crypto.randomInt(special.length)],
  ];

  while (chars.length < length) {
    chars.push(all[crypto.randomInt(all.length)]);
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }

  return chars.join('');
}
