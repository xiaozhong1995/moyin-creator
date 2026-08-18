// REAL-HTTP end-to-end tests for the resilient storyboard pipeline.
// 与单元测试不同：这里启动一个真实的本地 OpenAI 兼容 HTTP 服务，用真实 fetch 走
// callChatAPI → AIOutputTruncatedError → generateShotList（公开适配器）完整链路，
// 验证 7000 输出上限场景下的「关推理 → 拆批 → 紧凑重试」恢复在真实 HTTP 上生效。
import assert from 'node:assert/strict';
import test from 'node:test';
import { callChatAPI, generateShotList } from '../../src/lib/script/script-parser.ts';
import { injectDiscoveryCache } from '../../src/lib/ai/model-registry.ts';
import { startFakeProvider } from './fake-provider.ts';
import type { ScriptData, Shot } from '../../src/types/script.ts';

const scriptData: ScriptData = {
  title: '端到端测试短剧',
  genre: '悬疑',
  logline: '测试',
  language: '中文',
  characters: [{ id: 'char_1', name: '林舟', personality: '冷静果断' }],
  scenes: [
    { id: 'scene_1', name: '茶馆', location: '老城茶馆', time: 'day', atmosphere: '紧张' },
    { id: 'scene_2', name: '街道', location: '雨夜街道', time: 'night', atmosphere: '压抑' },
  ],
  episodes: [{ id: 'ep_1', index: 1, title: '第1集', sceneIds: ['scene_1', 'scene_2'] }],
  storyParagraphs: [
    { id: 1, text: '林舟推门走进茶馆。', sceneRefId: 'scene_1' },
    { id: 2, text: '林舟走进雨夜街道。', sceneRefId: 'scene_2' },
  ],
};

const eightSceneScript: ScriptData = {
  title: '八镜头端到端',
  genre: '悬疑',
  logline: '测试',
  language: '中文',
  characters: [{ id: 'char_1', name: '林舟' }],
  scenes: Array.from({ length: 8 }, (_, i) => ({
    id: `scene_${i + 1}`,
    name: `场景${i + 1}`,
    location: `地点${i + 1}`,
    time: 'day',
    atmosphere: '紧张',
  })),
  episodes: [{ id: 'ep_1', index: 1, title: '第1集', sceneIds: Array.from({ length: 8 }, (_, i) => `scene_${i + 1}`) }],
  storyParagraphs: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, text: `场景${i + 1}的动作。`, sceneRefId: `scene_${i + 1}` })),
};

// 只对 capped-7000 生效的“发现缓存”，模拟用户模型被 400 错误学到 maxOutput=7000；
// small-model 模拟输出上限 2000（批大小 1），用于验证跨批次状态携带。
injectDiscoveryCache(
  (model) => {
    if (model === 'capped-7000') return { maxOutput: 7000, discoveredAt: Date.now() };
    if (model === 'small-model') return { maxOutput: 2000, discoveredAt: Date.now() };
    return undefined;
  },
  () => {},
);

test('[real HTTP] callChatAPI 返回空正文 length 时抛类型化截断错误', async () => {
  const provider = await startFakeProvider({ otherTruncated: true });
  try {
    await assert.rejects(
      callChatAPI('你是测试系统', '请输出 JSON', {
        apiKey: 'test-key',
        provider: 'openai',
        baseUrl: provider.url,
        model: 'capped-7000',
        maxTokens: 8192, // 被 clamp 到 7000
      }),
      (error: unknown) => {
        const typed = error as { code?: string; effectiveMaxTokens?: number; hasVisibleContent?: boolean; stage?: string; message?: string };
        assert.equal(typed.code, 'AI_OUTPUT_TRUNCATED');
        assert.equal(typed.effectiveMaxTokens, 7000);
        assert.equal(typed.hasVisibleContent, false);
        assert.equal(typed.stage, 'chat');
        assert.match(typed.message || '', /max_tokens=7000/);
        return true;
      },
    );
  } finally {
    await provider.close();
  }
});

test('[real HTTP] generateShotList：双镜头批次截断两次后拆批恢复，结果完整有序', async () => {
  const provider = await startFakeProvider({
    expansionTruncations: [true, true, false, false], // 批次×2 截断 → 两个单镜头成功
  });
  try {
    const streamed: Shot[][] = [];
    const result = await generateShotList(
      scriptData,
      {
        apiKey: 'test-key',
        provider: 'openai',
        baseUrl: provider.url,
        model: 'deepseek-v3', // maxOutput 8192 → 批大小 2
        targetDuration: '60s',
        styleId: '写实',
      },
      undefined,
      (shots) => streamed.push(shots),
    );

    assert.equal(result.length, 2);
    assert.equal(result[0].id, 'shot-1');
    assert.equal(result[1].id, 'shot-2');
    assert.equal(result[0].sceneRefId, 'scene_1');
    assert.equal(result[1].sceneRefId, 'scene_2');
    assert.ok(result[0].visualDescription && result[0].visualDescription.length > 0);
    assert.ok(result[0].actionSummary.length > 0);
    assert.ok(Number.isInteger(result[0].duration) && result[0].duration! >= 4 && result[0].duration! <= 15);
    assert.ok(result[0].characterNames?.includes('林舟'));
    // 每批校验通过后流式交付一次
    assert.equal(streamed.length, 1);
    assert.equal(streamed[0].length, 2);

    // 恢复阶梯顺序（真实 HTTP 请求日志）：plan → expand(batch) → expand(batch no-reasoning) → 单镜头×2 → review
    const expandTypes = provider.requests.filter((entry) => entry.type === 'expand');
    assert.equal(expandTypes.length, 4);
    assert.equal(expandTypes[0].truncated, true);
    assert.equal(expandTypes[1].truncated, true);
    assert.equal(expandTypes[2].truncated, false);
    assert.equal(expandTypes[3].truncated, false);
    // 第二次批次请求确实带了“关推理”的用户内容（无新增字段，system 相同；用请求计数佐证）
    assert.ok(provider.requests.some((entry) => entry.type === 'plan'), '收到规划请求');
    assert.ok(provider.requests.some((entry) => entry.type === 'review'), '收到连续性审查请求');
  } finally {
    await provider.close();
  }
});

test('[real HTTP] capped-7000 模型：完整恢复阶梯（关推理→拆批→紧凑→最小字段兜底）', async () => {
  // capped-7000（发现 maxOutput=7000 → 批大小 4，2 镜头计划为单批）：
  // 批次截断×2 → 拆批 → 单镜头正常/关推理/紧凑全部截断 → 最小字段兜底成功 → 第二镜头正常成功
  const provider = await startFakeProvider({
    expansionTruncations: [true, true, true, true, true, false, false],
  });
  try {
    const result = await generateShotList(
      scriptData,
      {
        apiKey: 'test-key',
        provider: 'openai',
        baseUrl: provider.url,
        model: 'capped-7000',
        targetDuration: '60s',
        styleId: '写实',
      },
    );

    assert.equal(result.length, 2);
    assert.ok(result[0].visualDescription && result[1].visualDescription);

    const expandTypes = provider.requests.filter((entry) => entry.type === 'expand');
    assert.equal(expandTypes.length, 7);
    // 前 5 次（批次×2 + 单镜头正常/关推理/紧凑）被截断
    assert.ok(expandTypes.slice(0, 5).every((entry) => entry.truncated), '前五次展开均被截断');
    // 第 6 次是最小字段兜底请求且成功
    assert.equal(expandTypes[5].truncated, false);
    assert.match(expandTypes[5].system, /输出预算严重不足/, '第六个请求应是最小字段提示');
    assert.equal(expandTypes[6].truncated, false);
  } finally {
    await provider.close();
  }
});

test('[real HTTP] 连续性状态通过真实请求携带到下一批：人物位置与道具', async () => {
  const provider = await startFakeProvider({
    expansionTruncations: [false, false],
  });
  try {
    await generateShotList(
      scriptData,
      {
        apiKey: 'test-key',
        provider: 'openai',
        baseUrl: provider.url,
        model: 'small-model', // maxOutput 2000 → 批大小 1，逐镜头请求
        targetDuration: '60s',
        styleId: '写实',
      },
    );

    const expandTypes = provider.requests.filter((entry) => entry.type === 'expand');
    assert.equal(expandTypes.length, 2);
    const secondShotRequest = expandTypes[1].user;
    assert.match(secondShotRequest, /林舟/);
    assert.match(secondShotRequest, /茶馆门口/);
    assert.match(secondShotRequest, /信物/);
    // 不把上一镜头原文追加进下一个请求
    assert.ok(!secondShotRequest.includes('细雨中的青石板路'));
  } finally {
    await provider.close();
  }
});


test('[real HTTP] 8 镜头一集在 8192 上限模型下只发 2 次展开请求（4+4）', async () => {
  const provider = await startFakeProvider({});
  try {
    const result = await generateShotList(
      eightSceneScript,
      {
        apiKey: 'test-key',
        provider: 'openai',
        baseUrl: provider.url,
        model: 'deepseek-v3', // maxOutput 8192 → 批大小 4
        targetDuration: '60s',
        styleId: '写实',
      },
    );

    assert.equal(result.length, 8, '8 个最终分镜');
    const expands = provider.requests.filter((entry) => entry.type === 'expand');
    assert.equal(expands.length, 2, '8 镜头只发 2 次展开请求（每批 4 镜头）');
    assert.match(expands[0].user, /共 4 个/);
    assert.match(expands[1].user, /共 4 个/);
    const totalRequests = provider.requests.length;
    assert.ok(totalRequests <= 4, `总请求数（plan+2×expand+review）应 ≤4，实际 ${totalRequests}`);
  } finally {
    await provider.close();
  }
});
