import { describe, expect, it, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 端到端真实验证：用**真实 API 配置**在**项目数据副本**上跑完整分镜规划管线。
 * 默认跳过（不产生任何 API 费用）；显式执行：LIVE_VERIFY=1 npx vitest run src/lib/story-planning/__tests__/live-verify.test.ts
 *
 * 只规划第 1 集前 2 个场景（复制后裁剪），覆盖：理解 → 节拍(带模型预算) → 镜头 →
 * 自审合并 → 提示词 → 质检。所有写入都落在临时副本，不触碰真实项目数据。
 */
const PROJECT_ID = '2e734f1a-0920-429d-a518-904b6f5c6a96';
const REAL_ROOT = '/Users/yl/Library/Application Support/魔因漫创/projects';
const verifyRoot = path.join(os.tmpdir(), `moyin-live-verify-${Date.now()}`);

let planEpisodeShots: (projectId: string, episodeIndex: number, onProgress?: (msg: string) => void, options?: Record<string, unknown>) => Promise<any>;
let run: any;

describe.skipIf(!process.env.LIVE_VERIFY)('live storyboard pipeline verification', () => {
  beforeAll(async () => {
    console.log('[live] 复制项目数据到临时目录:', verifyRoot);
    fs.cpSync(REAL_ROOT, verifyRoot, { recursive: true });

    // 裁剪：只保留第 1 集前 2 个场景，控制 API 成本
    const scriptPath = path.join(verifyRoot, `_p/${PROJECT_ID}/script.json`);
    const script = JSON.parse(fs.readFileSync(scriptPath, 'utf-8'));
    const projectData = script.state.projectData;
    projectData.scriptData.episodes[0].sceneIds = projectData.scriptData.episodes[0].sceneIds.slice(0, 2);
    projectData.episodeRawScripts[0].scenes = projectData.episodeRawScripts[0].scenes.slice(0, 2);
    fs.writeFileSync(scriptPath, JSON.stringify(script));

    // 用磁盘上的 API 配置填充 localStorage（api-config-store 走 localStorage 持久化）
    const localStore = new Map<string, string>();
    const configPath = path.join(verifyRoot, 'opencut-api-config.json');
    if (fs.existsSync(configPath)) {
      const rawConfig = fs.readFileSync(configPath, 'utf-8');
      // 可选绑定覆盖（仅用于副本验证）：
      // - LIVE_VERIFY_BINDING='providerId:model' 直接替换 script_analysis 绑定（跨供应商可用）
      // - LIVE_VERIFY_MODEL='model' 只换同供应商的模型（当固定模型在上游无渠道时）
      if (process.env.LIVE_VERIFY_BINDING) {
        const cfg = JSON.parse(rawConfig);
        const state = cfg.state ?? cfg;
        state.featureBindings.script_analysis = [process.env.LIVE_VERIFY_BINDING];
        console.log('[live] 已用 LIVE_VERIFY_BINDING 覆盖 script_analysis 绑定:', process.env.LIVE_VERIFY_BINDING);
        localStore.set('opencut-api-config', JSON.stringify(cfg));
      } else if (process.env.LIVE_VERIFY_MODEL) {
        const cfg = JSON.parse(rawConfig);
        const state = cfg.state ?? cfg;
        const bindings = state.featureBindings?.script_analysis;
        if (Array.isArray(bindings)) {
          state.featureBindings.script_analysis = bindings.map(
            (b: string) => b.replace(/:[^:]+$/, `:${process.env.LIVE_VERIFY_MODEL!}`),
          );
          console.log('[live] 已用 LIVE_VERIFY_MODEL 覆盖 script_analysis 绑定:', process.env.LIVE_VERIFY_MODEL);
        }
        localStore.set('opencut-api-config', JSON.stringify(cfg));
      } else {
        localStore.set('opencut-api-config', rawConfig);
        console.log('[live] 已加载 API 配置（真实绑定）');
      }
    } else {
      throw new Error('副本中找不到 API 配置 opencut-api-config.json');
    }

    // 无头 Electron 存储垫片：key → verifyRoot/{key}.json
    // 注意：indexed-db-storage 内部访问的是**裸全局** localStorage（非 window.localStorage），
    // 所以两处都要垫。
    (globalThis as any).localStorage = {
      getItem: (key: string) => localStore.get(key) ?? null,
      setItem: (key: string, value: string) => localStore.set(key, value),
      removeItem: (key: string) => localStore.delete(key),
    };
    // corsFetch 在 Electron 模式下走 electronAPI.request；无头测试里注入直连 fetch 通道，
    // 避免它落到 Vite 开发代理 /__api_proxy（Node 里不存在该服务）。
    const electronRequest = async (url: string, init?: RequestInit) => {
      const res = await fetch(url, init);
      const body = await res.text();
      return {
        status: res.status,
        statusText: res.statusText,
        headers: Object.fromEntries(res.headers.entries()),
        body,
      };
    };
    (globalThis as any).window = {
      electronAPI: { request: electronRequest },
      localStorage: {
        getItem: (key: string) => localStore.get(key) ?? null,
        setItem: (key: string, value: string) => localStore.set(key, value),
        removeItem: (key: string) => localStore.delete(key),
      },
      fileStorage: {
        getItem: async (key: string) => {
          const p = path.join(verifyRoot, `${key}.json`);
          return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : null;
        },
        setItem: async (key: string, value: string) => {
          const p = path.join(verifyRoot, `${key}.json`);
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.writeFileSync(p, value, 'utf-8');
          return true;
        },
        removeItem: async () => true,
        exists: async (key: string) => fs.existsSync(path.join(verifyRoot, `${key}.json`)),
        listKeys: async () => [],
        listDirs: async () => [],
        removeDir: async () => true,
      },
    };

    // 必须在设置 window 之后动态导入（store 的 persist 在创建时触发 rehydrate）
    // 先导入 project-store 并设好活动项目，再导入项目级 store——
    // 否则 script/story-planning 等会用持久化里默认的活动项目（另一个项目）读错文件。
    const { useProjectStore } = await import('@/stores/project-store');
    const hydrate = (store: any) => new Promise<void>((resolve) => {
      if (store.persist.hasHydrated()) return resolve();
      store.persist.onFinishHydration(() => resolve());
    });
    await hydrate(useProjectStore);

    const project = useProjectStore.getState().projects.find((p: any) => p.id === PROJECT_ID);
    if (!project) throw new Error('副本中找不到浊世武尊项目');
    useProjectStore.getState().setActiveProject(PROJECT_ID);
    console.log('[live] 项目就绪:', project.name, '| 活动项目:', useProjectStore.getState().activeProjectId);

    const { useScriptStore } = await import('@/stores/script-store');
    const { useAPIConfigStore } = await import('@/stores/api-config-store');
    const { useStoryPlanningStore } = await import('@/stores/story-planning-store');
    const { useTaskCenterStore } = await import('@/stores/task-center-store');
    const orchestration = await import('@/lib/story-planning/orchestration');
    planEpisodeShots = orchestration.planEpisodeShots;

    await hydrate(useAPIConfigStore);
    await hydrate(useScriptStore);
    await hydrate(useStoryPlanningStore);
    await hydrate(useTaskCenterStore);
    console.log('[live] 全部 store 就绪');
  }, 60_000);

  it('runs the full pipeline on episode 1 (first 2 scenes) with the real API', async () => {
    run = await planEpisodeShots(
      PROJECT_ID,
      1,
      (message: string) => console.log('[live]', message),
      { mode: 'ai-plan-with-review', autoApply: false },
    );
    const summary = {
      stage: run.stage,
      canApply: run.canApply,
      previewShots: run.previewShots?.length ?? 0,
      totalDuration: run.previewShots?.reduce((sum: number, s: any) => sum + (s.duration ?? 0), 0) ?? 0,
      blocked: run.blockingShotIds?.length ?? 0,
      reviewPassed: run.review?.passed ?? null,
      score: run.review?.score ?? null,
      issues: run.review?.issues?.length ?? 0,
    };
    console.log('[live] === 结果摘要 ===\n', JSON.stringify(summary, null, 2));
    expect(run.previewShots?.length ?? 0).toBeGreaterThan(0);
    expect(run.stage).toBe('preview');
  }, 600_000);
});
