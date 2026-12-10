import { Controller, Get, HttpCode, HttpStatus, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PaymentsService } from './payments.service.js';

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get('vnpay/ipn')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'VNPAY IPN Callback (nguồn sự thật duy nhất về thanh toán, xác thực HMAC-SHA512 & idempotent)',
  })
  async handleVnpayIpn(@Query() query: Record<string, unknown>) {
    return this.paymentsService.handleVnpayIpn(query);
  }

  @Get('vnpay/verify-return')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Kiểm tra chữ ký VNPAY Return URL cho FE và trả kèm trạng thái thanh toán hiện tại từ DB',
  })
  async verifyVnpayReturn(@Query() query: Record<string, unknown>) {
    return this.paymentsService.verifyVnpayReturn(query);
  }
}
