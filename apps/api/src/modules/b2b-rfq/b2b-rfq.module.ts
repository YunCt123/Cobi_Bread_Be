import { Module } from '@nestjs/common';
import { B2bRfqController } from './b2b-rfq.controller.js';
import { B2bRfqService } from './b2b-rfq.service.js';

@Module({
  controllers: [B2bRfqController],
  providers: [B2bRfqService],
  exports: [B2bRfqService],
})
export class B2bRfqModule {}
