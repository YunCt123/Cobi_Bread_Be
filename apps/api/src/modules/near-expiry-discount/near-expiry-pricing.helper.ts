import { Role } from '@prisma/client';
import { resolveWholesaleUnitPrice } from '../products/product-pricing.helper.js';

export const NEAR_EXPIRY_DISCOUNT_REASON = 'NEAR_EXPIRY';
export const MIN_HOURS_BEFORE_EXPIRY = 1;
export const MAX_HOURS_BEFORE_EXPIRY = 720;
export const MIN_DISCOUNT_PERCENT = 0;
export const MAX_DISCOUNT_PERCENT = 90;

export interface NearExpiryRuleLike {
  hoursBeforeExpiry: number;
  discountPercent: number;
  isActive: boolean;
}

export interface BranchNearExpiryConfigLike {
  programEnabled: boolean;
  applyToB2b: boolean;
  rules: NearExpiryRuleLike[];
}

export interface BatchPricingResult {
  originalUnitPrice: number;
  unitPrice: number;
  discountPercent: number;
  nearExpiryUnitDiscount: number;
  discountReason: string | null;
  isNearExpiryApplied: boolean;
  matchedRuleHours: number | null;
  hoursRemaining: number | null;
}

/**
 * Làm tròn giá VND theo chuẩn dự án (Math.round, khớp product-pricing.helper.ts),
 * đảm bảo không âm và không vượt quá giá gốc.
 */
export function roundVndDiscountedPrice(
  basePrice: number,
  discountPercent: number,
): number {
  const safeBase = Math.max(0, Math.round(basePrice));
  const safePercent = Math.min(
    MAX_DISCOUNT_PERCENT,
    Math.max(MIN_DISCOUNT_PERCENT, Math.round(discountPercent)),
  );
  if (safePercent <= 0) {
    return safeBase;
  }
  const discounted = Math.round((safeBase * (100 - safePercent)) / 100);
  return Math.max(0, Math.min(safeBase, discounted));
}

/**
 * Tính giờ còn lại đến hạn dùng (UTC epoch delta trùng hoàn toàn với Asia/Ho_Chi_Minh).
 */
export function calculateHoursRemaining(expiresAt: Date, now: Date): number {
  return (expiresAt.getTime() - now.getTime()) / 3_600_000;
}

/**
 * Chọn mốc active có `hoursBeforeExpiry` nhỏ nhất nhưng vẫn `>= hoursRemaining`.
 */
export function findMatchingNearExpiryRule(
  rules: NearExpiryRuleLike[],
  hoursRemaining: number,
): NearExpiryRuleLike | null {
  if (!Number.isFinite(hoursRemaining) || hoursRemaining <= 0) {
    return null;
  }

  let best: NearExpiryRuleLike | null = null;
  for (const rule of rules) {
    if (!rule.isActive) continue;
    if (rule.hoursBeforeExpiry >= hoursRemaining) {
      if (!best || rule.hoursBeforeExpiry < best.hoursBeforeExpiry) {
        best = rule;
      }
    }
  }
  return best;
}

/**
 * Nguồn sự thật duy nhất tính giá cho 1 đơn vị sản phẩm theo lô FEFO & cấu hình chi nhánh.
 * - Tắt chương trình (`programEnabled = false`): trả giá gốc (hoặc giá sỉ nếu B2B).
 * - Lô đã hết hạn (`expiresAt <= now`): không giảm giá.
 * - B2B: mặc định KHÔNG áp cận date (`applyToB2b = false`). Khi bật `applyToB2b = true`:
 *   so sánh giá sỉ vs giá cận date (tính từ giá bán lẻ), lấy mức THẤP HƠN, KHÔNG cộng dồn.
 */
export function resolveNearExpiryBatchPricing(params: {
  retailPrice: number;
  wholesalePrice?: number | null;
  buyerRole?: Role | null;
  branchConfig?: BranchNearExpiryConfigLike | null;
  batchExpiresAt?: Date | null;
  now?: Date;
}): BatchPricingResult {
  const now = params.now ?? new Date();
  const retailPrice = Math.max(0, Math.round(params.retailPrice));
  const isB2bBuyer = params.buyerRole === Role.B2B;
  const wholesaleUnitPrice = isB2bBuyer
    ? resolveWholesaleUnitPrice({
        price: retailPrice,
        wholesalePrice: params.wholesalePrice,
      })
    : null;

  const hoursRemaining =
    params.batchExpiresAt instanceof Date
      ? calculateHoursRemaining(params.batchExpiresAt, now)
      : null;

  const baseDefaultPrice = isB2bBuyer
    ? (wholesaleUnitPrice as number)
    : retailPrice;

  if (
    !params.branchConfig?.programEnabled ||
    hoursRemaining === null ||
    hoursRemaining <= 0
  ) {
    return {
      originalUnitPrice: baseDefaultPrice,
      unitPrice: baseDefaultPrice,
      discountPercent: 0,
      nearExpiryUnitDiscount: 0,
      discountReason: null,
      isNearExpiryApplied: false,
      matchedRuleHours: null,
      hoursRemaining,
    };
  }

  if (isB2bBuyer && !params.branchConfig.applyToB2b) {
    return {
      originalUnitPrice: wholesaleUnitPrice as number,
      unitPrice: wholesaleUnitPrice as number,
      discountPercent: 0,
      nearExpiryUnitDiscount: 0,
      discountReason: null,
      isNearExpiryApplied: false,
      matchedRuleHours: null,
      hoursRemaining,
    };
  }

  const matchedRule = findMatchingNearExpiryRule(
    params.branchConfig.rules ?? [],
    hoursRemaining,
  );

  if (!matchedRule || matchedRule.discountPercent <= 0) {
    return {
      originalUnitPrice: baseDefaultPrice,
      unitPrice: baseDefaultPrice,
      discountPercent: 0,
      nearExpiryUnitDiscount: 0,
      discountReason: null,
      isNearExpiryApplied: false,
      matchedRuleHours: matchedRule?.hoursBeforeExpiry ?? null,
      hoursRemaining,
    };
  }

  const nearExpiryRetailPrice = roundVndDiscountedPrice(
    retailPrice,
    matchedRule.discountPercent,
  );

  if (isB2bBuyer) {
    // B2B khi bật applyToB2b: lấy giá thấp hơn giữa giá sỉ và giá cận date, KHÔNG cộng dồn
    if (nearExpiryRetailPrice < (wholesaleUnitPrice as number)) {
      const unitDiscount = Math.max(0, retailPrice - nearExpiryRetailPrice);
      return {
        originalUnitPrice: retailPrice,
        unitPrice: nearExpiryRetailPrice,
        discountPercent: matchedRule.discountPercent,
        nearExpiryUnitDiscount: unitDiscount,
        discountReason:
          unitDiscount > 0 ? NEAR_EXPIRY_DISCOUNT_REASON : null,
        isNearExpiryApplied: unitDiscount > 0,
        matchedRuleHours: matchedRule.hoursBeforeExpiry,
        hoursRemaining,
      };
    }

    return {
      originalUnitPrice: wholesaleUnitPrice as number,
      unitPrice: wholesaleUnitPrice as number,
      discountPercent: 0,
      nearExpiryUnitDiscount: 0,
      discountReason: null,
      isNearExpiryApplied: false,
      matchedRuleHours: null,
      hoursRemaining,
    };
  }

  const unitDiscount = Math.max(0, retailPrice - nearExpiryRetailPrice);
  return {
    originalUnitPrice: retailPrice,
    unitPrice: nearExpiryRetailPrice,
    discountPercent: unitDiscount > 0 ? matchedRule.discountPercent : 0,
    nearExpiryUnitDiscount: unitDiscount,
    discountReason: unitDiscount > 0 ? NEAR_EXPIRY_DISCOUNT_REASON : null,
    isNearExpiryApplied: unitDiscount > 0,
    matchedRuleHours: matchedRule.hoursBeforeExpiry,
    hoursRemaining,
  };
}
