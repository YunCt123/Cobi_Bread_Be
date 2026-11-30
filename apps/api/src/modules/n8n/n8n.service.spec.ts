import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { N8nService } from './n8n.service.js';

describe('N8nService', () => {
  let service: N8nService;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    service = new N8nService();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('should skip fetch when N8N_ENABLED is not true', async () => {
    process.env.N8N_ENABLED = 'false';
    process.env.N8N_WEBHOOK_BASE_URL = 'http://localhost:5678/webhook';
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await service.emit('order-created', { orderCode: 'CB-001' });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('should warn and skip fetch when N8N_WEBHOOK_BASE_URL is missing', async () => {
    process.env.N8N_ENABLED = 'true';
    delete process.env.N8N_WEBHOOK_BASE_URL;
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await service.emit('order-created', { orderCode: 'CB-001' });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('should POST JSON payload with x-n8n-api-key header when enabled', async () => {
    process.env.N8N_ENABLED = 'true';
    process.env.N8N_WEBHOOK_BASE_URL = 'http://localhost:5678/webhook/';
    process.env.N8N_API_KEY = 'secret-n8n-key';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    await service.emit('/order-created', { orderCode: 'CB-123' });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('http://localhost:5678/webhook/order-created');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      'Content-Type': 'application/json',
      'x-n8n-api-key': 'secret-n8n-key',
    });
    expect(init?.body).toBe(JSON.stringify({ orderCode: 'CB-123' }));
  });

  it('should warn and never throw on network error or non-OK response', async () => {
    process.env.N8N_ENABLED = 'true';
    process.env.N8N_WEBHOOK_BASE_URL = 'http://localhost:5678/webhook';
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(
      service.emit('order-created', { orderCode: 'CB-ERR-1' }),
    ).resolves.toBeUndefined();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' }),
    );
    await expect(
      service.emit('order-status', { orderCode: 'CB-ERR-2' }),
    ).resolves.toBeUndefined();

    expect(warnSpy).toHaveBeenCalledTimes(2);
  });
});
