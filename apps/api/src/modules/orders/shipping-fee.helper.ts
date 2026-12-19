import { DeliveryType } from '@prisma/client';

/**
 * Phí giao hàng tiêu chuẩn (VNĐ) cho các đơn giao tận nơi (EXPRESS_NOW / SCHEDULED).
 * Đơn nhận tại cửa hàng (PICKUP) có phí giao hàng = 0đ.
 */
export const STANDARD_DELIVERY_SHIPPING_FEE = 25000;

/**
 * Tính phí giao hàng dựa theo hình thức nhận hàng (đồng bộ quy tắc với Checkout FE):
 * - PICKUP: 0đ
 * - EXPRESS_NOW / SCHEDULED: 25.000đ
 */
export function calculateShippingFee(deliveryType: DeliveryType): number {
  return deliveryType === DeliveryType.PICKUP
    ? 0
    : STANDARD_DELIVERY_SHIPPING_FEE;
}

/**
 * Tính tổng tiền thanh toán cuối cùng của đơn hàng:
 * - Áp dụng giảm giá trên tạm tính (không để tiền hàng bị âm khi discountAmount > subtotal)
 * - Cộng thêm phí giao hàng (shippingFee) sau cùng
 */
export function calculateOrderTotalAmount(
  subtotal: number,
  discountAmount: number,
  shippingFee: number,
): number {
  return Math.max(0, subtotal - discountAmount) + shippingFee;
}

/**
 * Tính đầy đủ breakdown (subtotal, discountAmount, shippingFee, totalAmount) từ đơn hàng
 * để gắn vào webhook payload (order-created, order-status) và response một cách nhất quán.
 * Ưu tiên tính subtotal trực tiếp từ danh sách items (quantity * unitPrice) nếu có đủ;
 * fallback suy ngược từ totalAmount - shippingFee + discountAmount khi không có items.
 */
export function resolveOrderBreakdown(order: {
  totalAmount: number;
  discountAmount?: number | null;
  shippingFee?: number | null;
  items?: Array<{ quantity: number; unitPrice?: number | null }> | null;
}): {
  subtotal: number;
  discountAmount: number;
  shippingFee: number;
  totalAmount: number;
} {
  const discountAmount = order.discountAmount ?? 0;
  const shippingFee = order.shippingFee ?? 0;
  const hasPricedItems =
    Array.isArray(order.items) &&
    order.items.length > 0 &&
    order.items.every((it) => typeof it.unitPrice === 'number');

  const subtotal = hasPricedItems
    ? order.items!.reduce(
        (sum, it) => sum + it.quantity * (it.unitPrice as number),
        0,
      )
    : Math.max(0, order.totalAmount - shippingFee + discountAmount);

  return {
    subtotal,
    discountAmount,
    shippingFee,
    totalAmount: order.totalAmount,
  };
}
