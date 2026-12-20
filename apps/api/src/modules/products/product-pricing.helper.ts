import { OrderSource, Role } from '@prisma/client';

/**
 * Tỷ lệ chiết khấu sỉ mặc định (15%) khi sản phẩm chưa được Admin cấu hình `wholesalePrice` riêng.
 * Khi Admin đã nhập `product.wholesalePrice`, hệ thống luôn ưu tiên dùng chính xác `product.wholesalePrice`.
 */
export const DEFAULT_B2B_WHOLESALE_DISCOUNT_RATE = 0.15;

export function resolveWholesaleUnitPrice(product: {
  price: number;
  wholesalePrice?: number | null;
}): number {
  if (
    typeof product.wholesalePrice === 'number' &&
    Number.isFinite(product.wholesalePrice) &&
    product.wholesalePrice >= 0
  ) {
    return product.wholesalePrice;
  }
  return Math.max(
    0,
    Math.round(product.price * (1 - DEFAULT_B2B_WHOLESALE_DISCOUNT_RATE)),
  );
}

export function resolveEffectiveUnitPriceForRole(
  product: { price: number; wholesalePrice?: number | null },
  buyerRole?: Role | null,
): number {
  if (buyerRole === Role.B2B) {
    return resolveWholesaleUnitPrice(product);
  }
  return product.price;
}

/**
 * Suy luận nguồn đơn (`RETAIL` | `POS` | `B2B`) nhất quán cho cả đơn mới và dữ liệu cũ (backfill):
 * - Có `source` hợp lệ -> giữ nguyên `source`
 * - Có `staffId` -> `POS`
 * - Người đặt có role `B2B` -> `B2B`
 * - Còn lại -> `RETAIL`
 */
export function inferOrderSource(input: {
  source?: OrderSource | null;
  staffId?: string | null;
  userRole?: Role | string | null;
}): OrderSource {
  if (
    input.source === OrderSource.RETAIL ||
    input.source === OrderSource.POS ||
    input.source === OrderSource.B2B
  ) {
    return input.source;
  }
  if (input.staffId) {
    return OrderSource.POS;
  }
  if (input.userRole === Role.B2B) {
    return OrderSource.B2B;
  }
  return OrderSource.RETAIL;
}
