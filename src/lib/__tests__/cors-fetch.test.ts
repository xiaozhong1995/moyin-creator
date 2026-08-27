import { afterEach, describe, expect, it, vi } from 'vitest';
import { corsFetch } from '@/lib/cors-fetch';

describe('corsFetch in Electron', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as { window?: unknown }).window;
  });

  it('uses the main-process request bridge for long-running provider calls', async () => {
    const request = vi.fn().mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true}',
    });
    const browserFetch = vi.spyOn(globalThis, 'fetch');
    (globalThis as { window?: unknown }).window = {
      electronAPI: { request },
    };

    const response = await corsFetch('https://provider.example/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer test' },
      body: '{"prompt":"test"}',
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(request).toHaveBeenCalledWith('https://provider.example/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer test' },
      body: '{"prompt":"test"}',
    });
    expect(browserFetch).not.toHaveBeenCalled();
  });
});
