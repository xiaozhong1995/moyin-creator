// REAL-HTTP end-to-end test for the STAGED episode-generation path
// （full-script-service.generateEpisodeShots —— 用户实际报错的「第X集分镜生成失败」路径）。
// 本地起真实 OpenAI 兼容 HTTP 服务；走 importFullScript（真实剧本解析）→
// generateEpisodeShots（真实骨架请求 → 按输出预算分批的细节请求 → 空正文截断恢复 →
// 部分成果落库）全链路，验证 max_tokens=7000 截断场景下 staged 路径不再整集失败。
//
// ⚠️ 第一条 import 必须是 localStorage polyfill（在 store 模块求值前设置全局）。
import './local-storage-polyfill.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { importFullScript, generateEpisodeShots } from '../../src/lib/script/full-script-service.ts';
import { useScriptStore } from '../../src/stores/script-store.ts';
import { startFakeProvider } from './fake-provider.ts';

const PROJECT_ID = 'e2e-staged-project';

const REAL_SCRIPT = `《雨夜茶馆》

**大纲：**
林舟追查信物下落，夜访茶馆。

**人物小传：**
林舟：[25岁]，[青年]，[冷静果断]，[黑色长衫]

**第1集**

**1-1 日 内 茶馆**
人物：林舟、掌柜

△林舟推门走进茶馆，环顾四周。
林舟：（低沉）来一壶茶。
掌柜：（应声）客官稍等。

**1-2 夜 外 街道**
人物：林舟

△林舟独自行走在昏暗的街道上，握紧信物。
林舟：（自语）必须找到他。`;

function optionsFor(providerUrl: string, model: string) {
  return {
    apiKey: 'test-key',
    provider: 'openai',
    baseUrl: providerUrl,
    model,
    styleId: '写实',
    targetDuration: '60s',
    promptLanguage: 'zh', // 中文项目只输出中文字段，避免中英文镜像翻倍
  };
}

test('[real HTTP staged] 导入真实剧本并生成第1集分镜：骨架→分批细节→截断恢复→落库', async () => {
  const provider = await startFakeProvider({
    // 场景1（2镜头批次）：批次截断 → 拆批 → 单镜头截断 → 紧凑成功 → 第二镜头成功；
    // 场景2（2镜头批次）：无截断 flag → 一次成功。
    expansionTruncations: [true, true, false, false, false],
  });
  try {
    const imported = await importFullScript(REAL_SCRIPT, PROJECT_ID, { styleId: '写实', promptLanguage: 'zh' });
    assert.equal(imported.success, true, imported.error || '导入失败');
    assert.ok(imported.scriptData && imported.scriptData.scenes.length >= 2, '解析出至少 2 个场景');
    assert.equal(imported.scriptData!.episodes.length, 1);

    const result = await generateEpisodeShots(1, PROJECT_ID, optionsFor(provider.url, 'deepseek-v3'), () => {});

    assert.equal(result.shots.length, 4, '每场景 2 个骨架镜头 → 4 个最终分镜');
    for (const shot of result.shots) {
      assert.ok(shot.visualDescription && shot.visualDescription.length > 0, 'visualDescription 非空');
      assert.ok(shot.imagePromptZh && shot.imagePromptZh.length >= 120, 'imagePromptZh ≥ 120 字');
      // 两版视频动作提示词：简化版一句话 + 详细版按时段分段
      assert.ok(shot.videoPromptSimpleZh && shot.videoPromptSimpleZh.length > 0, '简化版视频提示词非空');
      assert.ok(shot.videoPromptSimple && shot.videoPromptSimple.length > 0, '简化版视频提示词(EN)非空');
      assert.ok(shot.videoPromptZh && shot.videoPromptZh.includes('秒'), '详细版视频提示词包含时段分段');
      assert.ok(shot.videoPrompt && shot.videoPrompt.includes('s:'), '详细版视频提示词(EN)包含时段分段');
      assert.ok(Number.isInteger(shot.duration) && shot.duration! >= 4 && shot.duration! <= 15, 'duration 4-15');
      assert.equal(shot.episodeId, 'ep_1');
    }

    // 已落库（store）
    const saved = useScriptStore.getState().projects[PROJECT_ID]?.shots || [];
    assert.equal(saved.length, 4, 'store 中已保存 4 个分镜');

    // 细节请求序列：批次截断×2 → 单镜头截断×2 → 紧凑成功 → 单镜头成功 → 场景2批次成功
    const details = provider.requests.filter((entry) => entry.type === 'detail');
    assert.equal(details.length, 5);
    // zh 模式：字段清单只含中文字段（无英文镜像 → 单镜头输出减半）
    assert.ok(details[0].system.includes('imagePromptZh'), 'zh 模式要求 imagePromptZh');
    assert.ok(!details[0].system.includes(', imagePrompt,'), 'zh 模式不要求英文 imagePrompt');
    assert.ok(!details[0].system.includes(', visualPrompt,'), 'zh 模式不要求英文 visualPrompt');
    assert.ok(details.slice(0, 2).every((entry) => entry.truncated), '批次与拆批后的单镜头被截断');
    assert.equal(details[2].truncated, false, '紧凑重试成功');
    assert.ok(details[2].user.includes('输出预算紧张'), '紧凑重试请求携带紧凑指令');
    assert.equal(details[3].truncated, false);
    assert.equal(details[4].truncated, false);
    assert.ok(provider.requests.some((entry) => entry.type === 'skeleton'), '收到骨架请求');
  } finally {
    await provider.close();
  }
});

test('[real HTTP staged] 截断全阶梯仍失败的镜头被跳过，其余成果全部落库（不再整集失败）', async () => {
  const provider = await startFakeProvider({
    // 场景1（2镜头批次）：批次截断 → 拆批 → 单镜头截断 → 紧凑成功 → 第二镜头成功
    // 场景2：批次截断 → 拆批 → shot1 正常/紧凑/最小 全截断（跳过）；shot2 单镜头成功
    // 注：批次失败后场景层会拆成单镜头重试，因此失败镜头会再被请求 3 次（正常/紧凑/最小）。
    expansionTruncations: [true, true, false, false, true, true, true, true, true, true, true, false],
  });
  try {
    await importFullScript(REAL_SCRIPT, `${PROJECT_ID}-skip`, { styleId: '写实', promptLanguage: 'zh' });

    const result = await generateEpisodeShots(1, `${PROJECT_ID}-skip`, optionsFor(provider.url, 'deepseek-v3'), () => {});

    // 场景1 2 个 + 场景2 1 个（shot1 被跳过）= 3 个，整集完成不再失败
    assert.equal(result.shots.length, 3, '失败的镜头被跳过，其余 3 个分镜正常产出');
    const saved = useScriptStore.getState().projects[`${PROJECT_ID}-skip`]?.shots || [];
    assert.equal(saved.length, 3, '全部产出已落库');
    assert.ok(saved.every((shot) => shot.visualDescription && shot.visualDescription.length > 0));

    const details = provider.requests.filter((entry) => entry.type === 'detail');
    const minimalTruncated = details.filter((entry) => entry.truncated && entry.user.includes('最小模式'));
    assert.ok(minimalTruncated.length >= 1, '最小字段兜底被真实尝试过');
  } finally {
    await provider.close();
  }
});

test('[real HTTP staged] 批次校验不通过 → 拆成单镜头逐个重试，全部成功', async () => {
  const provider = await startFakeProvider({
    // 场景1 批次（2镜头）：两次校验都不通过（缺 videoPromptZh/imagePromptZh）→ 拆单镜头（各自成功）
    detailInvalid: [true, true, false, false],
  });
  try {
    await importFullScript(REAL_SCRIPT, `${PROJECT_ID}-validation`, { styleId: '写实', promptLanguage: 'zh' });

    const result = await generateEpisodeShots(1, `${PROJECT_ID}-validation`, optionsFor(provider.url, 'deepseek-v3'), () => {});

    assert.equal(result.shots.length, 4, '校验失败批次拆成单镜头后全部成功，4 个分镜');
    const saved = useScriptStore.getState().projects[`${PROJECT_ID}-validation`]?.shots || [];
    assert.equal(saved.length, 4, '全部落库');
    // 场景1 的批次被请求了 2 次（正常+反馈重试），随后拆成 2 个单镜头请求
    const scene1Details = provider.requests.filter((entry) => entry.type === 'detail' && entry.user.includes('scene_1'));
    assert.ok(scene1Details.length >= 4, `场景1 细节请求数应 ≥4（批次×2 + 单镜头×2），实际 ${scene1Details.length}`);
    const finalShots = saved.filter((shot) => shot.visualDescription && shot.visualDescription.length > 0);
    assert.equal(finalShots.length, 4);
  } finally {
    await provider.close();
  }
});

test('[real HTTP staged] 最小字段兜底的镜头保留可持久化降级标记', async () => {
  const provider = await startFakeProvider({
    // 场景 1 的批次被截断；第一个单镜头依次走正常、紧凑、最小模式后成功。
    // 第二个单镜头和场景 2 的批次正常完成。
    expansionTruncations: [true, true, true, false, false, false],
  });
  try {
    await importFullScript(REAL_SCRIPT, `${PROJECT_ID}-minimal`, { styleId: '写实', promptLanguage: 'zh' });

    const result = await generateEpisodeShots(1, `${PROJECT_ID}-minimal`, optionsFor(provider.url, 'deepseek-v3'), () => {});

    assert.equal(result.shots.length, 4);
    assert.equal(result.shots.filter((shot) => shot.promptDetailStatus === 'degraded').length, 1);
    assert.equal(result.shots.filter((shot) => shot.promptDetailStatus === 'complete').length, 3);
  } finally {
    await provider.close();
  }
});
