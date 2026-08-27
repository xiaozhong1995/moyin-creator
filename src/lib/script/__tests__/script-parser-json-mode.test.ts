import { beforeEach, describe, expect, it, vi } from 'vitest';
import { corsFetch } from '@/lib/cors-fetch';
import { callChatAPI } from '@/lib/script/script-parser';

vi.mock('@/lib/cors-fetch', () => ({
  corsFetch: vi.fn(),
}));

const options = {
  apiKey: 'test-key',
  provider: 'openai',
  baseUrl: 'https://provider.example/v1',
  model: 'test-model',
  disableThinking: true,
};

function successResponse(content = '{"ok":true}'): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content }, finish_reason: 'stop' }],
  }), { status: 200 });
}

describe('callChatAPI JSON mode', () => {
  beforeEach(() => {
    vi.mocked(corsFetch).mockReset();
  });

  it('sends the OpenAI-compatible JSON object constraint when requested', async () => {
    vi.mocked(corsFetch).mockResolvedValue(successResponse());

    await callChatAPI('system', 'user', { ...options, jsonMode: true });

    const body = JSON.parse(String(vi.mocked(corsFetch).mock.calls[0]?.[1]?.body));
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.thinking).toEqual({ type: 'disabled' });
  });

  it('retries once without JSON mode when a provider rejects response_format', async () => {
    vi.mocked(corsFetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({
        error: { message: 'response_format json_object is not supported by this model' },
      }), { status: 400 }))
      .mockResolvedValueOnce(successResponse('{"fallback":true}'));

    await expect(callChatAPI('system', 'user', { ...options, jsonMode: true }))
      .resolves.toBe('{"fallback":true}');

    expect(vi.mocked(corsFetch)).toHaveBeenCalledTimes(2);
    const initialBody = JSON.parse(String(vi.mocked(corsFetch).mock.calls[0]?.[1]?.body));
    const fallbackBody = JSON.parse(String(vi.mocked(corsFetch).mock.calls[1]?.[1]?.body));
    expect(initialBody.response_format).toEqual({ type: 'json_object' });
    expect(fallbackBody.response_format).toBeUndefined();
  });

  it('reports an empty fallback response without reading its body twice', async () => {
    vi.mocked(corsFetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({
        error: { message: 'response_format json_object is not supported by this model' },
      }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: {}, finish_reason: 'stop' }],
      }), { status: 200 }));

    await expect(callChatAPI('system', 'user', { ...options, jsonMode: true }))
      .rejects.toThrow('API request succeeded but did not return content');
  });
});
