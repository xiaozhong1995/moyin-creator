// Fake OpenAI-compatible provider for REAL-HTTP end-to-end tests.
// 这是一个真实的 HTTP 服务（node:http + 真实 fetch 往返），只是扮演远端服务商：
// 根据 system prompt 内容路由到「规划 / 骨架 / 细节展开 / 审查」响应，
// 并按测试给定的计划返回 finish_reason:'length' 空正文（模拟 max_tokens=7000 截断）。
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ProviderRequestLogEntry {
  type: 'plan' | 'skeleton' | 'detail' | 'expand' | 'review' | 'other';
  system: string;
  user: string;
  truncated: boolean;
}

export interface FakeProviderOptions {
  /** 展开/细节类请求的截断计划（true=返回空正文 length 响应）。按请求顺序消费。 */
  expansionTruncations?: boolean[];
  /** 规划响应的场景 ID（默认从用户内容中解析）。 */
  planSceneIds?: string[];
  /** 骨架响应是否截断（staged 路径）。 */
  skeletonTruncated?: boolean;
  /** 未识别类型（other）的请求是否返回空正文 length 响应。 */
  otherTruncated?: boolean;
  /**
   * 细节响应「校验不通过」计划：true=返回可解析但缺必填字段的细节（用于测试
   * 校验失败 → 拆批 → 跳过失败镜头的恢复路径）。按细节请求顺序消费。
   */
  detailInvalid?: boolean[];
  onRequest?: (entry: ProviderRequestLogEntry) => void;
}

export interface FakeProvider {
  url: string;
  requests: ProviderRequestLogEntry[];
  close: () => Promise<void>;
}

const DETAIL_FIELD = (seed: string, min: number): string => {
  // 文案需覆盖校验器要求的五组画面要素：场景环境/时间光线/人物状态/构图景别/视觉风格。
  const base = `${seed}：场景位于茶馆室内，窗外街道人来人往；时间白天，光源为窗口侧光；人物服装发型表情姿态清晰，道具状态明确，景别构图讲究，视觉焦点突出，写实电影风格与色调。`;
  if (base.length >= min) return base;
  // 填充单位 17 字，按真实单位长度计算重复次数，保证结果 ≥ min。
  const padUnit = '，光线质感与人物状态刻画细致入微。';
  return base + padUnit.repeat(Math.ceil((min - base.length) / padUnit.length));
};

function truncatedResponse(): Record<string, unknown> {
  return {
    id: 'chatcmpl-e2e-truncated',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'capped-7000',
    choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }],
    usage: { prompt_tokens: 100, completion_tokens: 7000, total_tokens: 7100 },
  };
}

function validResponse(content: string): Record<string, unknown> {
  return {
    id: 'chatcmpl-e2e-ok',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'capped-7000',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 },
  };
}

function extractSceneIds(user: string): string[] {
  const ids: string[] = [];
  for (const match of user.matchAll(/场景\s+\d+（([^）]+)）/g)) ids.push(match[1]);
  return ids;
}

function extractPlannedShotIds(user: string): string[] {
  const ids: string[] = [];
  for (const match of user.matchAll(/^\s*\d+\.\s+([\w-]+)（/gm)) ids.push(match[1]);
  return ids;
}

function extractSkeletonShots(user: string): Array<Record<string, unknown>> {
  // staged 细节请求的用户内容里每镜头有一行 "固定骨架: {...}"。
  const shots: Array<Record<string, unknown>> = [];
  for (const match of user.matchAll(/固定骨架:\s*(\{[\s\S]*?\})\s*$/gm)) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && typeof parsed === 'object') shots.push(parsed);
    } catch {
      // 忽略解析失败的骨架行
    }
  }
  return shots;
}

function buildSkeletonResponse(user: string): unknown[] {
  // 逐行解析「场景 N: sceneId」与随后的剧情节拍行，按出现顺序归属到对应场景。
  const scenes: Array<{ id: string; beatIds: string[]; firstAction: string }> = [];
  let current: { id: string; beatIds: string[]; firstAction: string } | null = null;
  for (const line of user.split(/\r?\n/)) {
    const sceneMatch = line.match(/场景\s+\d+:\s+(\S+)/);
    if (sceneMatch) {
      current = { id: sceneMatch[1], beatIds: [], firstAction: '' };
      scenes.push(current);
      continue;
    }
    const beatMatch = line.match(/^([\w]+)\s+\[(action|dialogue|subtitle)\]\s*(.*)$/);
    if (beatMatch && current) {
      current.beatIds.push(beatMatch[1]);
      if (beatMatch[2] === 'action' && !current.firstAction) current.firstAction = beatMatch[3] || '动作';
    }
  }
  if (scenes.length === 0) {
    // 兜底：找不到场景行时给一个通用骨架，避免服务端 500 干扰主链路。
    return [{ sceneId: 'scene_1', beatIds: [], duration: 8, shotSize: 'MS', actionSummary: '动作', dialogue: '', characters: [] }];
  }
  const result: unknown[] = [];
  for (const scene of scenes) {
    // 一个场景的节拍拆成最多两个骨架镜头（节拍多时才拆），让 staged 细节请求
    // 能形成多镜头批次，从而真实触发「批次截断 → 拆批 → 单镜头紧凑重试」。
    if (scene.beatIds.length >= 2) {
      const mid = Math.ceil(scene.beatIds.length / 2);
      result.push({
        sceneId: scene.id,
        beatIds: scene.beatIds.slice(0, mid),
        duration: 8,
        shotSize: 'MS',
        actionSummary: scene.firstAction || '动作',
        dialogue: '',
        characters: [],
      });
      result.push({
        sceneId: scene.id,
        beatIds: scene.beatIds.slice(mid),
        duration: 8,
        shotSize: 'MS',
        actionSummary: scene.firstAction || '动作',
        dialogue: '',
        characters: [],
      });
    } else {
      result.push({
        sceneId: scene.id,
        beatIds: scene.beatIds,
        duration: 8,
        shotSize: 'MS',
        actionSummary: scene.firstAction || '动作',
        dialogue: '',
        characters: [],
      });
    }
  }
  return result;
}

/** 最小字段模式（staged 细节）：只返回必要字段，其他省略。 */
function buildMinimalDetailResponse(user: string): unknown[] {
  const skeletons = extractSkeletonShots(user);
  if (skeletons.length === 0) {
    throw new Error('fake-provider: 最小模式细节请求中没有可解析的固定骨架');
  }
  return skeletons.map((skeleton, index) => ({
    sceneId: skeleton.sceneId,
    beatIds: skeleton.beatIds,
    duration: skeleton.duration ?? 8,
    shotSize: skeleton.shotSize ?? 'MS',
    actionSummary: skeleton.actionSummary ?? '动作',
    dialogue: skeleton.dialogue ?? '',
    characters: skeleton.characters ?? [],
    cameraMovement: 'Static',
    visualDescription: `最小模式镜头${index + 1}：${skeleton.actionSummary || '动作'}，光线昏暗，人物神情专注，镜头固定。`,
    videoPromptSimpleZh: '动作自然发展',
    needsEndFrame: false,
  }));
}

function buildDetailResponse(user: string): unknown[] {
  const skeletons = extractSkeletonShots(user);
  if (skeletons.length === 0) {
    throw new Error('fake-provider: 细节请求中没有可解析的固定骨架');
  }
  return skeletons.map((skeleton, index) => ({
    sceneId: skeleton.sceneId,
    beatIds: skeleton.beatIds,
    duration: skeleton.duration ?? 8,
    shotSize: skeleton.shotSize ?? 'MS',
    actionSummary: skeleton.actionSummary ?? '动作',
    dialogue: skeleton.dialogue ?? '',
    characters: skeleton.characters ?? [],
    continuityGroupId: skeleton.continuityGroupId,
    cutReason: skeleton.cutReason,
    cameraMovement: 'Dolly In',
    visualDescription: `镜头${index + 1}：${skeleton.actionSummary || '动作'}，室内光线从窗口斜射，人物神情专注，气氛紧张，镜头缓缓推进。`,
    ambientSound: '茶馆里人声与雨声交织',
    soundEffect: '木门吱呀一声',
    visualPrompt: 'Ancient teahouse interior, warm window light, tense mood, medium shot, cinematic',
    // 两版视频动作提示词：简化版一句话 + 详细版按时段分段（8s → 3 段）
    videoPromptSimple: 'Lin Zhou enters the teahouse and orders tea',
    videoPromptSimpleZh: '林舟进茶馆落座点茶',
    videoPrompt: '0-2.67s: Lin Zhou enters and looks around; 2.67-5.33s: he sits and raises a hand; 5.33-8s: the shopkeeper serves tea',
    videoPromptZh: '0-2.67秒：林舟进门环顾四周；2.67-5.33秒：落座抬手示意；5.33-8秒：掌柜应声端茶',
    imagePrompt: 'A detailed static frame of the teahouse interior with the character standing at the entrance.',
    imagePromptZh: DETAIL_FIELD(`首帧：${skeleton.actionSummary || '动作'}`, 120),
    endFramePromptZh: DETAIL_FIELD(`尾帧：${skeleton.actionSummary || '动作'}完成后的静止画面`, 120),
    needsEndFrame: false,
  }));
}

/** 最小字段模式：只返回必要字段（对应提示词中的「输出预算严重不足/最小模式」）。 */
function buildMinimalExpansionResponse(user: string, planSceneIds: string[]): string {
  const ids = extractPlannedShotIds(user);
  const fallbackIds = planSceneIds.map((_, index) => `plan-shot-${index + 1}`);
  const batchIds = ids.length > 0 ? ids : fallbackIds;
  const records: Record<string, unknown> = {};
  batchIds.forEach((id, index) => {
    records[id] = {
      duration: 8,
      shotSize: 'MS',
      actionSummary: `林舟走进茶馆（最小模式镜头${index + 1}）`,
      visualDescription: `林舟撑伞走进茶馆，灯光昏暗，神情凝重（镜头${index + 1}）`,
      cameraMovement: 'Dolly In',
      dialogue: '林舟（低沉）：来一壶茶。',
      characters: ['林舟'],
      videoPromptSimpleZh: '林舟进茶馆点茶',
    };
  });
  return JSON.stringify(records);
}

function buildExpansionResponse(user: string, planSceneIds: string[]): string {
  const ids = extractPlannedShotIds(user);
  const fallbackIds = planSceneIds.map((_, index) => `plan-shot-${index + 1}`);
  const batchIds = ids.length > 0 ? ids : fallbackIds;
  const records: Record<string, unknown> = {};
  batchIds.forEach((id, index) => {
    records[id] = {
      visualDescription: `细雨中的青石板路，林舟撑伞而立，神情凝重（镜头${index + 1}）`,
      actionSummary: `林舟走进茶馆（镜头${index + 1}）`,
      cameraMovement: 'Dolly In',
      dialogue: '林舟（低沉）：来一壶茶。',
      ambientSound: '雨声与茶馆人声',
      soundEffect: '木门吱呀声',
      characters: ['林舟'],
      visualPrompt: 'Ancient teahouse entrance, rain, man with umbrella, tense mood, medium shot, cinematic',
      duration: 8,
      // 两版视频动作提示词：简化版一句话 + 详细版按时段分段（8s → 3 段）
      videoPromptSimple: 'Lin Zhou enters the teahouse and orders tea',
      videoPromptSimpleZh: '林舟进茶馆落座点茶',
      videoPrompt: '0-2.67s: Lin Zhou enters and looks around; 2.67-5.33s: he sits and raises a hand; 5.33-8s: the shopkeeper serves tea',
      videoPromptZh: '0-2.67秒：林舟进门环顾四周；2.67-5.33秒：落座抬手示意；5.33-8秒：掌柜应声端茶',
      ...(index === 0 ? {
        endState: {
          activeCharacters: [{ name: '林舟', position: '茶馆门口' }],
          props: [{ name: '信物', holderOrLocation: '林舟手中' }],
        },
      } : {}),
    };
  });
  return JSON.stringify(records);
}

function buildPlanResponse(user: string, planSceneIds: string[]): string {
  const sceneIds = planSceneIds.length > 0 ? planSceneIds : extractSceneIds(user);
  const plannedShots = (sceneIds.length > 0 ? sceneIds : ['scene_1']).map((sceneId, index) => ({
    id: `plan-shot-${index + 1}`,
    sequence: index + 1,
    sceneId,
    beatId: 'beat_1',
    purpose: `test shot ${index + 1}`,
    requiredInformation: [],
    startState: 'start',
    expectedEndState: 'end',
    targetDuration: 8,
    shotSize: 'MS',
  }));
  return JSON.stringify({
    episodeId: 'ep_1',
    episodeIntent: 'establish danger',
    initialState: {
      sceneId: plannedShots[0].sceneId,
      activeCharacters: [],
      props: [],
      environment: {},
      unresolvedInformation: [],
      completedBeatIds: [],
      previousShot: null,
    },
    beats: [{
      id: 'beat_1',
      sequence: 1,
      sceneId: plannedShots[0].sceneId,
      purpose: 'test beat',
      plannedShotIds: plannedShots.map((shot) => shot.id),
    }],
    plannedShots,
  });
}

export async function startFakeProvider(options: FakeProviderOptions = {}): Promise<FakeProvider> {
  const requests: ProviderRequestLogEntry[] = [];
  const truncationQueue = [...(options.expansionTruncations ?? [])];
  const invalidQueue = [...(options.detailInvalid ?? [])];
  const planSceneIds = options.planSceneIds ?? [];

  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const messages = Array.isArray(payload.messages) ? payload.messages : [];
        const system = String(messages.find((m) => m.role === 'system')?.content ?? '');
        const user = String(messages.find((m) => m.role === 'user')?.content ?? '');

        let type: ProviderRequestLogEntry['type'] = 'other';
        let content: string;
        let truncated = false;
        let invalid = false;

        if (system.includes('分镜规划蓝图')) {
          type = 'plan';
          content = buildPlanResponse(user, planSceneIds);
        } else if (system.includes('最终镜头边界')) {
          type = 'skeleton';
          truncated = options.skeletonTruncated === true;
          content = truncated ? '' : JSON.stringify(buildSkeletonResponse(user));
        } else if (system.includes('镜头骨架')) {
          type = 'detail';
          truncated = truncationQueue.shift() === true;
          invalid = invalidQueue.shift() === true;
          // 最小模式请求只返回必要字段。
          const minimalRequest = system.includes('输出预算严重不足') || user.includes('最小模式');
          if (truncated) {
            content = '';
          } else if (invalid) {
            // 可解析但缺 videoPromptZh/imagePromptZh → 严格校验必然失败
            const skeletons = extractSkeletonShots(user);
            content = JSON.stringify(skeletons.map((skeleton) => ({
              sceneId: skeleton.sceneId,
              beatIds: skeleton.beatIds,
              duration: skeleton.duration ?? 8,
              shotSize: skeleton.shotSize ?? 'MS',
              actionSummary: skeleton.actionSummary ?? '动作',
              characters: skeleton.characters ?? [],
            })));
          } else {
            content = JSON.stringify(minimalRequest ? buildMinimalDetailResponse(user) : buildDetailResponse(user));
          }
        } else if (system.includes('影视分镜细化师')) {
          type = 'expand';
          truncated = truncationQueue.shift() === true;
          const minimalRequest = system.includes('输出预算严重不足');
          content = truncated ? '' : (minimalRequest ? buildMinimalExpansionResponse(user, planSceneIds) : buildExpansionResponse(user, planSceneIds));
        } else if (system.includes('连续性审查员')) {
          type = 'review';
          content = '{"issues":[]}';
        } else {
          type = 'other';
          truncated = options.otherTruncated === true;
          content = truncated ? '' : '{"issues":[],"viewpoints":[],"viewpointIndexes":[]}';
        }

        requests.push({ type, system, user, truncated });
        options.onRequest?.({ type, system, user, truncated });

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(truncated ? truncatedResponse() : validResponse(content)));
      } catch (error) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
