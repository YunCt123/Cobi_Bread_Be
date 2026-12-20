import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  computeEmvCoCrc16,
  parseEmvCoTlv,
  VietQrService,
} from './vietqr.service.js';

describe('VietQrService (Mục 4)', () => {
  const service = new VietQrService();

  it('CRC16 CCITT-FALSE khớp vector chuẩn "123456789" = 29B1', () => {
    expect(computeEmvCoCrc16('123456789')).toBe('29B1');
  });

  it('buildQrPayload sinh đúng BIN, số tài khoản, số tiền gồm phí ship, nội dung = mã đơn và CRC hợp lệ', () => {
    const payload = service.buildQrPayload({
      bankBin: '970436',
      accountNumber: '0123456789',
      amount: 150000,
      transferContent: 'CB-20261219-1234',
    });

    expect(payload.startsWith('000201010212')).toBe(true);
    expect(service.verifyQrPayloadCrc(payload)).toBe(true);

    const top = parseEmvCoTlv(payload);
    expect(top.get('53')).toBe('704');
    expect(top.get('54')).toBe('150000');
    expect(top.get('58')).toBe('VN');

    const merchant = parseEmvCoTlv(top.get('38')!);
    expect(merchant.get('00')).toBe('A000000727');
    expect(merchant.get('02')).toBe('QRIBFTTA');
    const beneficiary = parseEmvCoTlv(merchant.get('01')!);
    expect(beneficiary.get('00')).toBe('970436');
    expect(beneficiary.get('01')).toBe('0123456789');

    expect(parseEmvCoTlv(top.get('62')!).get('08')).toBe('CB-20261219-1234');

    // Sửa số tiền -> CRC không còn hợp lệ
    expect(service.verifyQrPayloadCrc(payload.replace('150000', '150001'))).toBe(
      false,
    );
  });

  it('từ chối số tiền <= 0, BIN sai, số tài khoản sai (không lộ số tài khoản trong lỗi)', () => {
    expect(() =>
      service.buildQrPayload({
        bankBin: '970436',
        accountNumber: '0123456789',
        amount: 0,
        transferContent: 'CB-1',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      service.buildQrPayload({
        bankBin: '97',
        accountNumber: '0123456789',
        amount: 1000,
        transferContent: 'CB-1',
      }),
    ).toThrow(BadRequestException);
    try {
      service.normalizeAccountNumber('12-34');
    } catch (e: any) {
      expect(e.message).not.toContain('12-34');
    }
  });

  it('maskAccountNumber chỉ giữ vài ký tự cuối & resolveBankMetadata tự điền BIN từ bankCode', () => {
    expect(service.maskAccountNumber('0123456789')).toBe('******6789');
    expect(service.maskAccountNumber('12')).toBe('****');
    expect(service.resolveBankMetadata({ bankCode: 'vcb' })).toEqual({
      bankCode: 'VCB',
      bankBin: '970436',
      bankName: 'Vietcombank',
    });
    expect(() => service.resolveBankMetadata({ bankCode: 'XYZ' })).toThrow(
      BadRequestException,
    );
  });
});
