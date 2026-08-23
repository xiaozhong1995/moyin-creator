import assert from 'node:assert/strict';
import test from 'node:test';
import { callChatAPI } from '../../src/lib/script/script-parser.ts';
import { injectDiscoveryCache } from '../../src/lib/ai/model-registry.ts';

test('callChatAPI omits unsupported reasoning controls for gateway GPT-5 models', async () => {
  let requestBody: Record<string, unknown> | undefined;
  const fakeFetch = async (_url: string, init?: RequestInit): Promise<Response> => {
    requestBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: 'translated prompt' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const result = await callChatAPI('sys', 'user', {
    apiKey: 'k',
    provider: 'openai',
    baseUrl: 'https://example.com/v1',
    model: 'gpt-5.6-luna',
    disableThinking: true,
    fetchImpl: fakeFetch,
  });

  assert.equal(result, 'translated prompt');
  assert.equal(requestBody?.thinking, undefined);
  assert.equal(requestBody?.reasoning_effort, undefined);
});

test('callChatAPI omits gateway-specific thinking controls for generic compatible models', async () => {
  let requestBody: Record<string, unknown> | undefined;
  const fakeFetch = async (_url: string, init?: RequestInit): Promise<Response> => {
    requestBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: 'translated prompt' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  await callChatAPI('sys', 'user', {
    apiKey: 'k',
    provider: 'openai',
    baseUrl: 'https://example.com/v1',
    model: 'deepseek-v4-flash',
    disableThinking: true,
    fetchImpl: fakeFetch,
  });

  assert.equal(requestBody?.thinking, undefined);
  assert.equal(requestBody?.reasoning_effort, undefined);
});

test('callChatAPI does not retry 429 invalid request errors', async () => {
  let attempts = 0;
  const startedAt = Date.now();
  const fakeFetch = async (): Promise<Response> => {
    attempts += 1;
    return new Response(JSON.stringify({
      error: {
        message: 'Unrecognized request argument supplied: thinking',
        type: 'invalid_request_error',
      },
    }), { status: 429, headers: { 'Content-Type': 'application/json' } });
  };

  await assert.rejects(callChatAPI('sys', 'user', {
    apiKey: 'k',
    provider: 'openai',
    baseUrl: 'https://example.com/v1',
    model: 'gpt-5.6-luna',
    fetchImpl: fakeFetch,
  }), /API request failed: 429/);

  assert.equal(attempts, 1);
  assert.ok(Date.now() - startedAt < 1000);
});

test('callChatAPI throws a typed truncation error with budget/model metadata on empty length responses', async () => {
  // 模拟一次 400 错误学到的模型限制：maxOutput=7000（正是用户遇到的 capped 模型）。
  injectDiscoveryCache(() => ({ maxOutput: 7000, discoveredAt: Date.now() }), () => {});

  const fakeFetch = async (): Promise<Response> => new Response(
    JSON.stringify({
      choices: [{ finish_reason: 'length', message: { content: '' } }],
      usage: {},
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );

  await assert.rejects(
    callChatAPI('sys', 'user', {
      apiKey: 'k',
      provider: 'openai',
      baseUrl: 'https://example.com',
      model: 'capped-model',
      maxTokens: 8192, // 请求超过 7000 → 被 clamp 到 7000
      fetchImpl: fakeFetch,
    }),
    (error: unknown) => {
      const typed = error as {
        code?: string;
        name?: string;
        effectiveMaxTokens?: number;
        requestedMaxTokens?: number;
        model?: string;
        hasVisibleContent?: boolean;
        stage?: string;
        message?: string;
      };
      assert.equal(typed.code, 'AI_OUTPUT_TRUNCATED');
      assert.equal(typed.name, 'AIOutputTruncatedError');
      assert.equal(typed.effectiveMaxTokens, 7000);
      assert.equal(typed.requestedMaxTokens, 8192);
      assert.equal(typed.model, 'capped-model');
      assert.equal(typed.hasVisibleContent, false);
      assert.equal(typed.stage, 'chat');
      assert.match(typed.message || '', /max_tokens=7000/);
      return true;
    },
  );
});
