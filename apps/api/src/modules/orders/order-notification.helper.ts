import {
  DeliveryType,
  OrderSource,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  StorageType,
} from '@prisma/client';

export interface OrderCreatedWebhookItem {
  productId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  storageType: StorageType;
  remainingBranchStock: number;
}

export function formatVietnamDateTime(date: Date): string {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

/**
 * Gom nhóm các dòng `order_items` (có thể tách theo nhiều lô FEFO) thành danh sách món chuẩn cho webhook `order-created`.
 */
export function buildWebhookItemsFromOrderItems(
  orderItems: Array<{
    productId: string;
    quantity: number;
    unitPrice: number;
    product?: {
      name?: string | null;
      storageType?: StorageType | null;
    } | null;
  }>,
  branchStockByProductId?: Map<string, number>,
): OrderCreatedWebhookItem[] {
  const grouped = new Map<string, OrderCreatedWebhookItem>();

  for (const item of orderItems) {
    const lineTotal = item.quantity * item.unitPrice;
    const existing = grouped.get(item.productId);
    if (existing) {
      existing.quantity += item.quantity;
      existing.lineTotal += lineTotal;
    } else {
      grouped.set(item.productId, {
        productId: item.productId,
        name: item.product?.name ?? item.productId,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        lineTotal,
        storageType: item.product?.storageType ?? StorageType.AMBIENT,
        remainingBranchStock:
          branchStockByProductId?.get(item.productId) ?? 0,
      });
    }
  }

  return Array.from(grouped.values());
}

/**
 * Tạo payload chuẩn cho webhook `order-created` (giữ nguyên cấu trúc tương thích n8n Telegram + Gmail).
 * Dùng chung giữa OrdersService (COD/CASH khi tạo, BANK_TRANSFER khi admin xác nhận PAID)
 * và PaymentsService (BANK_TRANSFER khi IPN VNPAY chuyển UNPAID -> PAID).
 */
export function buildOrderCreatedWebhookPayload(params: {
  order: {
    id: string;
    orderCode: string;
    createdAt: Date | string;
    customerEmail?: string | null;
    shippingAddress: unknown;
    branchId: string | null;
    branch?: {
      id: string;
      name: string;
      region?: string | null;
      address?: string | null;
    } | null;
    status: OrderStatus;
    source?: OrderSource | null;
    paymentMethod: PaymentMethod;
    paymentStatus: PaymentStatus;
    deliveryType: DeliveryType;
    totalAmount: number;
    note?: string | null;
    user?: {
      fullName?: string | null;
      email?: string | null;
      phone?: string | null;
    } | null;
  };
  items: OrderCreatedWebhookItem[];
  subtotal: number;
  discountAmount: number;
  shippingFee: number;
  fallbackCustomerEmail?: string | null;
}): Record<string, unknown> {
  const { order, items, subtotal, discountAmount, shippingFee } = params;
  const hasFreshItems = items.some(
    (item) => item.storageType === StorageType.FRESH,
  );
  const hasFrozenItems = items.some(
    (item) => item.storageType === StorageType.FROZEN,
  );
  const totalItems = items.reduce((sum, it) => sum + it.quantity, 0);

  const shipping = (order.shippingAddress ?? {}) as Record<string, unknown>;
  const customerName = String(
    shipping.recipientName ??
      shipping.fullName ??
      shipping.name ??
      order.user?.fullName ??
      '',
  );
  const customerPhone = String(
    shipping.phone ?? shipping.phoneNumber ?? order.user?.phone ?? '',
  );
  const createdAtDate =
    order.createdAt instanceof Date
      ? order.createdAt
      : new Date(order.createdAt ?? Date.now());

  return {
    event: 'order-created',
    orderId: order.id,
    orderCode: order.orderCode,
    createdAt: createdAtDate.toISOString(),
    createdAtFormatted: formatVietnamDateTime(createdAtDate),
    customerName,
    customerEmail:
      order.customerEmail ??
      params.fallbackCustomerEmail ??
      order.user?.email ??
      null,
    customerPhone,
    shippingAddress: order.shippingAddress,
    branchId: order.branchId,
    branch: order.branch
      ? {
          id: order.branch.id,
          name: order.branch.name,
          region: order.branch.region ?? null,
          address: order.branch.address ?? null,
        }
      : null,
    status: order.status,
    source: order.source ?? OrderSource.RETAIL,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    deliveryType: order.deliveryType,
    items,
    totalItems,
    subtotal,
    discountAmount,
    shippingFee,
    totalAmount: order.totalAmount,
    note: order.note ?? null,
    hasFreshItems,
    hasFrozenItems,
  };
}
