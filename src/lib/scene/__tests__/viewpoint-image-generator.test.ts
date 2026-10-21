import { describe, expect, it, vi } from 'vitest';
import { selectAnchor, buildViewpointPromptForViewpoint } from '@/lib/scene/viewpoint-image-generator';

// node 环境没有 Image()/DOM，也没有真实网络：把生图与尺寸体检替掉，
// 只验证「补跑只花几次额度、参考图怎么传」这类编排契约。
vi.mock('@/lib/ai/image-generator', () => ({
  generateSceneImage: vi.fn(async () => ({ imageUrl: 'data:image/png;base64,IMAGE' })),
  getExpectedImageDimensions: vi.fn(() => ({ width: 2048, height: 1152 })),
}));

vi.mock('@/lib/scene/image-size', () => ({
  verifyImageSize: vi.fn(async () => ({ ok: true, actual: { width: 1280, height: 720 }, expected: null })),
  probeImageSize: vi.fn(async () => ({ width: 1280, height: 720 })),
}));

vi.mock('@/lib/image-storage', () => ({
  readImageAsBase64: vi.fn(async (src: string) => (src.startsWith('data:') ? src : 'data:image/png;base64,REF')),
}));

describe('anchor selection', () => {
  it('picks the overview viewpoint when the AI analysis produced one', () => {
    const anchor = selectAnchor([
      { id: 'road_approach', name: '村口土路纵深视角' },
      { id: 'overview', name: '全景', nameEn: 'Overview' },
      { id: 'face_emotion', name: '面部微表情特写' },
    ]);
    expect(anchor.viewpointId).toBe('overview');
    expect(anchor.reason).toBe('overview');
  });

  it('matches the overview by Chinese name too', () => {
    const anchor = selectAnchor([
      { id: 'vp_1', name: '灵堂全景' },
      { id: 'vp_2', name: '手部特写' },
    ]);
    expect(anchor.viewpointId).toBe('vp_1');
    expect(anchor.reason).toBe('overview');
  });

  it('falls back to a wide-shot viewpoint instead of blindly taking index 0', () => {
    // 第一个是特写 —— 用当锚图会把整个空间锚错，必须跳到宽景视角
    const anchor = selectAnchor([
      { id: 'face_emotion', name: '面部微表情特写' },
      { id: 'hand_detail', name: '手部受力细节视角' },
      { id: 'altar_wide', name: '灵堂远景氛围视角' },
    ]);
    expect(anchor.viewpointId).toBe('altar_wide');
    expect(anchor.reason).toBe('wide-shot');
  });

  it('requests a dedicated establishing shot when no wide viewpoint exists', () => {
    const anchor = selectAnchor([
      { id: 'face_emotion', name: '面部微表情特写' },
      { id: 'hand_detail', name: '手部受力细节视角' },
    ]);
    // 不挂到任何视角上：否则这张大全景会被当成「手部特写」的成片保存
    expect(anchor.viewpointId).toBeNull();
    expect(anchor.reason).toBe('dedicated');
    expect(anchor.cameraHint).toContain('establishing shot');
  });

  it('handles real AI-analyzed viewpoints that use 「纵深」 instead of 「全景」', () => {
    // 真实工程里的视角命名（柳溪村村口），没有任何 overview 视角，
    // 必须靠「纵深」这个宽景关键词命中第一人称的建立镜头
    const anchor = selectAnchor([
      { id: 'road_approach', name: '村口土路纵深视角', nameEn: 'Village Road Approach' },
      { id: 'face_emotion', name: '面部微表情特写', nameEn: 'Facial Micro-expression Close-up' },
      { id: 'hand_detail', name: '手部受力细节视角', nameEn: 'Hand Tension Detail' },
      { id: 'altar_atmosphere', name: '灵堂远景氛围视角', nameEn: 'Altar Atmosphere' },
      { id: 'soul_banner_aoi', name: '仰视招魂幡视角', nameEn: 'Soul Banner Low Angle' },
    ]);
    expect(anchor.viewpointId).toBe('road_approach');
    expect(anchor.reason).toBe('wide-shot');
  });

  it('always produces a usable camera hint', () => {
    for (const vps of [
      [{ id: 'overview', name: '全景' }],
      [{ id: 'a', name: '远景' }],
      [{ id: 'a', name: '特写' }],
    ]) {
      expect(selectAnchor(vps).cameraHint.length).toBeGreaterThan(10);
    }
  });
});

/**
 * 补跑模式（onlyViewpointIds）—— 用户实际遇到的那次就是「6 张里挂了 1 张」。
 * 修那一张必须只花 1 次生图额度、且要与已经成片的兄弟图保持一致。
 */
describe('retry only the failed viewpoints', () => {
  const viewpoints = [
    { id: 'coffin_front', name: '棺前正面视角' },
    { id: 'coffin_surface', name: '棺盖表面特写' },
    { id: 'entrance_backlit', name: '灵堂门口逆光视角' },
    { id: 'incense_villagers', name: '香案与村民窥视视角' },
    { id: 'over_shoulder_daughter', name: '孔雨绵过肩视角' },
    { id: 'coffin_sitting', name: '坐棺全景视角' },
  ];

  it('generates only the requested viewpoints and reuses the anchor verbatim', async () => {
    const { generateViewpointImages } = await import('@/lib/scene/viewpoint-image-generator');
    const { generateSceneImage } = await import('@/lib/ai/image-generator');

    const calls: Array<{ prompt: string; referenceImages?: string[] }> = [];
    vi.mocked(generateSceneImage).mockImplementation(async (params: { prompt: string; referenceImages?: string[] }) => {
      calls.push({ prompt: params.prompt, referenceImages: params.referenceImages });
      return { imageUrl: `data:image/png;base64,IMAGE_${calls.length}` };
    });

    const result = await generateViewpointImages({
      scene: { name: '1-2 灵堂', location: '灵堂', time: 'night', atmosphere: 'peaceful' },
      viewpoints,
      onlyViewpointIds: ['over_shoulder_daughter'],
      aspectRatio: '16:9',
      styleId: undefined,
      // 父场景封面 = 第一批用的那张锚图（1280x720，不达 2K）
      anchorImage: 'local-image://scenes/anchor.png',
      framingRefs: { over_shoulder_daughter: 'local-image://scenes/degraded-cell.png' },
      retryFailed: false,
    });

    // 只发出 1 次生图请求 —— 补跑不该重跑锚图，也不该动已成功的 5 张
    expect(calls).toHaveLength(1);
    // 锚图不达标也必须原样复用（重新生成会与兄弟图不是同一个世界）
    expect(result.anchorGenerated).toBe(false);
    // 请求里 image 1 = 原锚图，image 2 = 该视角原来的切割小图（构图锁定不变）
    expect(calls[0].referenceImages?.[0]).toContain('data:image/png');
    expect(calls[0].referenceImages).toHaveLength(2);
    // 成片只挂在被补跑的那个视角上，不会顶替成锚图所属的「坐棺全景视角」
    expect(Object.keys(result.images)).toEqual(['over_shoulder_daughter']);
    expect(result.anchorViewpointId).toBeNull();
    expect(result.failures).toEqual([]);
  });

  it('returns nothing to do when the requested viewpoints are not in the list', async () => {
    const { generateViewpointImages } = await import('@/lib/scene/viewpoint-image-generator');
    const { generateSceneImage } = await import('@/lib/ai/image-generator');
    vi.mocked(generateSceneImage).mockClear();

    const result = await generateViewpointImages({
      scene: { name: '1-2 灵堂', location: '灵堂' },
      viewpoints,
      onlyViewpointIds: ['does_not_exist'],
      aspectRatio: '16:9',
    });

    expect(result.images).toEqual({});
    expect(generateSceneImage).not.toHaveBeenCalled();
  });

  it('keeps the prop ledger identical to the first run (siblings must stay consistent)', async () => {
    // 抓过的 bug：补跑时把 viewpoints 收窄成「失败的那几个」，
    // 于是物件台账少了兄弟视角的道具，补出来的图与旁边的图不是一个世界。
    // 契约：身份块/台账用完整列表，只有「生成哪几张」由 onlyViewpointIds 收敛。
    const { generateViewpointImages } = await import('@/lib/scene/viewpoint-image-generator');
    const { generateSceneImage } = await import('@/lib/ai/image-generator');

    const prompts: string[] = [];
    vi.mocked(generateSceneImage).mockImplementation(async (params: { prompt: string }) => {
      prompts.push(params.prompt);
      return { imageUrl: 'data:image/png;base64,IMAGE' };
    });

    await generateViewpointImages({
      scene: { name: '1-2 灵堂', location: '灵堂', time: 'night', atmosphere: 'peaceful' },
      viewpoints: [
        { id: 'coffin_front', name: '棺前正面视角', keyPropsEn: ['black lacquer coffin'] },
        { id: 'over_shoulder_daughter', name: '孔雨绵过肩视角', keyPropsEn: ['white mourning banner'] },
        { id: 'coffin_sitting', name: '坐棺全景视角', keyPropsEn: ['incense burner'] },
      ],
      onlyViewpointIds: ['over_shoulder_daughter'],
      aspectRatio: '16:9',
      anchorImage: 'local-image://scenes/anchor.png',
    });

    expect(prompts).toHaveLength(1);
    // 兄弟视角的道具仍在台账里（虽然这次不生成它们）
    expect(prompts[0]).toContain('black lacquer coffin');
    expect(prompts[0]).toContain('incense burner');
    expect(prompts[0]).toContain('white mourning banner');
  });

  it('honors promptOverrides and returns the actual prompts used (single-viewpoint regen)', async () => {
    // 用户在某一张不合要求时：看到它的提示词 → 编辑 → 单独重生成。
    // 契约：覆盖的提示词原样发送；每张图实际用的提示词随结果返回，供 UI 展示/落盘。
    const { generateViewpointImages } = await import('@/lib/scene/viewpoint-image-generator');
    const { generateSceneImage } = await import('@/lib/ai/image-generator');

    const calls: Array<{ prompt: string }> = [];
    vi.mocked(generateSceneImage).mockImplementation(async (params: { prompt: string }) => {
      calls.push({ prompt: params.prompt });
      return { imageUrl: 'data:image/png;base64,IMAGE' };
    });

    const override = '[USER EDITED] A custom prompt for this single viewpoint only.';
    const result = await generateViewpointImages({
      scene: { name: '1-2 灵堂', location: '灵堂', time: 'night', atmosphere: 'peaceful' },
      viewpoints: [
        { id: 'coffin_front', name: '棺前正面视角', keyPropsEn: ['black lacquer coffin'] },
        { id: 'over_shoulder_daughter', name: '孔雨绵过肩视角', keyPropsEn: ['white mourning banner'] },
      ],
      onlyViewpointIds: ['over_shoulder_daughter'],
      promptOverrides: { over_shoulder_daughter: override },
      aspectRatio: '16:9',
      anchorImage: 'local-image://scenes/anchor.png',
      retryFailed: false,
    });

    expect(calls).toHaveLength(1);
    // 覆盖提示词被「参考锁 + 输出约束」包裹后原样发送（锚图锁定指令必须保留，否则重生成不像同一场景）
    expect(calls[0].prompt).toContain('[REFERENCE LOCK — HIGHEST PRIORITY]');
    expect(calls[0].prompt).toContain(override);
    // 实际使用的提示词要随结果返回（父场景落盘 + 右侧详情展示都用它）
    expect(result.prompts['over_shoulder_daughter']).toContain(override);
    expect(result.prompts['over_shoulder_daughter']).toContain('[REFERENCE LOCK — HIGHEST PRIORITY]');
    // 未覆盖的视角不生成，也不污染提示词台账
    expect(result.prompts['coffin_front']).toBeUndefined();
    expect(Object.keys(result.images)).toEqual(['over_shoulder_daughter']);
  });
});

describe('buildViewpointPromptForViewpoint (UI 展示/编辑起点)', () => {
  it('produces a prompt containing the identity block, camera section and props', () => {
    const prompt = buildViewpointPromptForViewpoint(
      { name: '1-2 灵堂', location: '灵堂', time: 'night', atmosphere: 'peaceful' },
      [
        { id: 'coffin_front', name: '棺前正面视角', nameEn: 'Coffin Front View', keyPropsEn: ['black lacquer coffin'] },
        { id: 'over_shoulder_daughter', name: '孔雨绵过肩视角', nameEn: 'Over-shoulder View' },
      ],
      { id: 'coffin_front', name: '棺前正面视角', nameEn: 'Coffin Front View', keyPropsEn: ['black lacquer coffin'] },
      { aspectRatio: '16:9' },
    );

    expect(prompt).toContain('[SCENE IDENTITY');
    expect(prompt).toContain('[CAMERA — THIS SHOT ONLY]');
    expect(prompt).toContain('Coffin Front View');
    expect(prompt).toContain('black lacquer coffin');
    // 与生成链路使用同一套「锚图 = Image 1」的锁定语义
    expect(prompt).toContain('[REFERENCE LOCK — HIGHEST PRIORITY]');
  });
});

/**
 * 「锚图生成后，其他视角能不能多线程」—— 直接对编排层验证。
 * 用户把并发调成 4 却依旧十几分钟没跑完，第一步必须排除「客户端其实只发了一条」。
 */
describe('viewpoint pool concurrency', () => {
  const sixViewpoints = [
    { id: 'coffin_front', name: '棺前正面视角' },
    { id: 'coffin_surface', name: '棺盖表面特写' },
    { id: 'entrance_backlit', name: '灵堂门口逆光视角' },
    { id: 'incense_villagers', name: '香案与村民窥视视角' },
    { id: 'over_shoulder_daughter', name: '孔雨绵过肩视角' },
    { id: 'coffin_sitting', name: '坐棺全景视角' },
  ];

  it('actually issues `concurrency` requests at the same time', async () => {
    const { generateViewpointImages } = await import('@/lib/scene/viewpoint-image-generator');
    const { generateSceneImage } = await import('@/lib/ai/image-generator');

    let inFlight = 0;
    let peak = 0;
    vi.mocked(generateSceneImage).mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 60));
      inFlight -= 1;
      return { imageUrl: 'data:image/png;base64,IMAGE' };
    });

    const result = await generateViewpointImages({
      scene: { name: '1-2 灵堂', location: '灵堂', time: 'night', atmosphere: 'peaceful' },
      viewpoints: sixViewpoints,
      aspectRatio: '16:9',
      // 复用锚图 → 锚图不占并发，6 个视角全部进池子
      anchorImage: 'local-image://scenes/anchor.png',
      concurrency: 4,
      retryFailed: false,
    });

    expect(peak).toBe(4);
    expect(Object.keys(result.images)).toHaveLength(6);
    // 体检要能证明「客户端确实并发发了 4 条」
    expect(result.parallelism?.peakInFlight).toBe(4);
  }, 20000);

  it('serializes when concurrency is 1 (the A/B baseline for a queueing endpoint)', async () => {
    const { generateViewpointImages } = await import('@/lib/scene/viewpoint-image-generator');
    const { generateSceneImage } = await import('@/lib/ai/image-generator');

    let inFlight = 0;
    let peak = 0;
    vi.mocked(generateSceneImage).mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight -= 1;
      return { imageUrl: 'data:image/png;base64,IMAGE' };
    });

    const result = await generateViewpointImages({
      scene: { name: '1-2 灵堂', location: '灵堂' },
      viewpoints: sixViewpoints.slice(0, 3),
      aspectRatio: '16:9',
      anchorImage: 'local-image://scenes/anchor.png',
      concurrency: 1,
      retryFailed: false,
    });

    expect(peak).toBe(1);
    expect(result.parallelism?.peakInFlight).toBe(1);
    // 峰值只有 1 条 → 这才是必须告警的异常（并发没生效），而不是硬说"端点串行"
    expect(result.parallelism?.peakInFlight).toBe(1);
    expect(result.warnings.some((w) => w.includes('并发没有真正生效'))).toBe(true);
  }, 20000);
});
