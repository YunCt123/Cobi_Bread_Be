import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { PayosService } from './payos.service.js';
import { VietQrService } from './vietqr.service.js';
import { VnpayService } from './vnpay.service.js';

@Module({
  imports: [
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'cobi_bread_super_secret_jwt_key_2025',
    }),
  ],
  controllers: [PaymentsController],
  providers: [VnpayService, VietQrService, PayosService, PaymentsService],
  exports: [VnpayService, VietQrService, PayosService, PaymentsService],
})
export class PaymentsModule {}
