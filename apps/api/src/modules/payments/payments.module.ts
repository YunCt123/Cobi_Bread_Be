import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { VietQrService } from './vietqr.service.js';
import { VnpayService } from './vnpay.service.js';

@Module({
  controllers: [PaymentsController],
  providers: [VnpayService, VietQrService, PaymentsService],
  exports: [VnpayService, VietQrService, PaymentsService],
})
export class PaymentsModule {}
