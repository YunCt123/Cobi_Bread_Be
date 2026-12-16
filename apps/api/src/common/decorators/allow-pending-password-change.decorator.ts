import { SetMetadata } from '@nestjs/common';

export const ALLOW_PENDING_PASSWORD_CHANGE_KEY = 'allowPendingPasswordChange';

/**
 * Cho phép truy cập endpoint ngay cả khi tài khoản đang có cờ `mustChangePassword = true`
 * (chỉ gắn trên endpoint đổi mật khẩu và đăng xuất).
 */
export const AllowPendingPasswordChange = () =>
  SetMetadata(ALLOW_PENDING_PASSWORD_CHANGE_KEY, true);
