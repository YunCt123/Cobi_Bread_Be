/**
 * Chuyển đổi giá trị `BigInt` (ví dụ `payosOrderCode` / `orderCode`) sang `number`
 * an toàn cho `JSON.stringify` (khớp contract payOS `create-link` & `unmatched`).
 */
export function serializeBigIntCode(
  value: bigint | number | null | undefined,
): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  return value;
}

/**
 * Trả bản sao đơn hàng đã chuyển `payosOrderCode` từ `BigInt` sang `number`
 * để không gây `TypeError: Do not know how to serialize a BigInt` khi serialize JSON.
 * Chỉ ghi đè khi object có thuộc tính `payosOrderCode` để tương thích ngược.
 */
export function serializeOrderBigInts<
  T extends { payosOrderCode?: bigint | number | null },
>(order: T): T {
  if (!order || !('payosOrderCode' in order)) {
    return order;
  }
  return {
    ...order,
    payosOrderCode: serializeBigIntCode(order.payosOrderCode),
  };
}
