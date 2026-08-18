import assert from 'node:assert/strict';
import test from 'node:test';
import { useDirectorStore } from '../../src/stores/director-store.ts';
import { buildDirectorRenderInputs } from '../../src/lib/render/director-render-input-builder.ts';

test('keeps a script shot detailed video prompt as the director render source', () => {
  const projectId = 'director-prompt-transfer';
  useDirectorStore.setState({ activeProjectId: null, projects: {} });
  useDirectorStore.getState().setActiveProjectId(projectId);

  useDirectorStore.getState().addScenesFromScript([{
    sourceShotId: 'script-shot-1',
    promptZh: '旧的视觉摘要',
    promptEn: 'legacy visual summary',
    videoPrompt: '0-5s: the detective walks toward the window',
    videoPromptZh: '0-5秒：侦探走向窗边；5-10秒：停下拉开窗帘并凝视街道。',
    videoPromptSimple: '侦探走到窗边拉开窗帘',
    videoPromptSimpleZh: '侦探走到窗边拉开窗帘',
  }]);

  const scene = useDirectorStore.getState().projects[projectId].splitScenes[0];
  assert.equal(scene.videoPromptZh, '0-5秒：侦探走向窗边；5-10秒：停下拉开窗帘并凝视街道。');
  assert.equal(scene.videoPromptSimpleZh, '侦探走到窗边拉开窗帘');
  assert.equal(scene.renderPrompt?.originalPrompt, '0-5秒：侦探走向窗边；5-10秒：停下拉开窗帘并凝视街道。');
  assert.match(buildDirectorRenderInputs(scene).inputs.originalPrompt ?? '', /0-5秒：侦探走向窗边；5-10秒：停下拉开窗帘并凝视街道。/);
});
