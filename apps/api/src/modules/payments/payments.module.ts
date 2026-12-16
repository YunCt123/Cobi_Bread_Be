import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { VnpayService } from './vnpay.service.js';

@Module({
  controllers: [PaymentsController],
  providers: [VnpayService, PaymentsService],
  exports: [VnpayService, PaymentsService],
})
export class PaymentsModule {}
