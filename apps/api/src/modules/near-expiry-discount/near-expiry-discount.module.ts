import { Global, Module } from '@nestjs/common';
import { NearExpiryDiscountController } from './near-expiry-discount.controller.js';
import { NearExpiryDiscountService } from './near-expiry-discount.service.js';

@Global()
@Module({
  controllers: [NearExpiryDiscountController],
  providers: [NearExpiryDiscountService],
  exports: [NearExpiryDiscountService],
})
export class NearExpiryDiscountModule {}
