// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * Storyboard prompt builders — 为分镜生成管线构建「大小有界」的提示词。
 *
 * 原则（见 design 2026-08-14-resilient-detailed-storyboard-design.md §5/§6.2）：
 * - 每次请求的镜头数是确定的（由模型输出上限推导）；
 * - 每个字段都有明确的字符上限，避免单次响应超出输出预算被截断；
 * - 只携带紧凑的连续性状态，不重复拼接全部历史输出。
 */

import { safeTruncate } from "@/lib/ai/model-registry";
import type { ScriptCharacter, ScriptData, ScriptScene } from "@/types/script";
import type {
  ContinuityState,
  PlannedShot,
  StoryboardPlan,
} from "./storyboard-contracts";

/** 详细展开的字段上限（正常模式）。 */
export const STORYBOARD_DETAIL_CAPS = {
  visualDescription: 180, // 中文字符
  actionSummary: 80,      // 中文字符
  dialogue: 120,          // 中文字符
  ambientSound: 120,      // 中文字符
  soundEffect: 120,       // 中文字符
  visualPromptWords: 40,  // 英文词数
  videoPromptSimpleZh: 60, // 简化版视频提示词（中文）
  videoPromptSimple: 30,  // 简化版视频提示词（英文词数）
} as const;

/** 详细展开的字段上限（紧凑模式：整体缩减 25%，字段一个不少）。 */
export const STORYBOARD_COMPACT_CAPS = {
  visualDescription: 135,
  actionSummary: 60,
  dialogue: 90,
  ambientSound: 90,
  soundEffect: 90,
  visualPromptWords: 30,
  videoPromptSimpleZh: 45,
  videoPromptSimple: 22,
} as const;

/** 单镜头详细输出的 token 估算（含字段上限内的中英文字段）。 */
const SHOT_OUTPUT_TOKEN_ESTIMATE = 1200;

/**
 * 由模型输出上限推导单次展开请求的计划镜头数。
 *
 * 策略：每镜头按约 1200 输出 token 估算，预留 30% 给格式/JSON 开销；
 * 上限 6 个、下限 1 个。7000 → 4、8192 → 4、16384 → 6（被上限截断）。
 * 批次越大请求次数越少；即使某批超出预算，恢复阶梯会拆批降级，不会丢工作。
 */
export function getStoryboardBatchSize(maxOutput: number): number {
  if (!Number.isFinite(maxOutput) || maxOutput <= 0) return 1;
  return Math.min(6, Math.max(1, Math.floor((maxOutput * 0.7) / SHOT_OUTPUT_TOKEN_ESTIMATE)));
}

function describeEpisode(input: {
  episode: { id: string; index: number; title?: string; description?: string };
  language: string;
  targetDuration?: string;
  styleId?: string;
}): string {
  const { episode, language, targetDuration, styleId } = input;
  const lines: string[] = [];
  lines.push(`第 ${episode.index} 集（${episode.id}）`);
  if (episode.title) lines.push(`标题：${episode.title}`);
  if (episode.description) lines.push(`概述：${safeTruncate(episode.description, 300)}`);
  lines.push(`输出语言：${language}`);
  if (targetDuration) lines.push(`目标时长：${targetDuration}`);
  if (styleId) lines.push(`视觉风格：${styleId}`);
  return lines.join('\n');
}

function rawContentByScene(scriptData: ScriptData): Record<string, string> {
  const map: Record<string, string> = {};
  for (const paragraph of scriptData.storyParagraphs || []) {
    const key = String(paragraph.sceneRefId);
    map[key] = map[key] ? `${map[key]}\n${paragraph.text}` : paragraph.text;
  }
  return map;
}

function describeScenes(scenes: ScriptScene[], rawByScene: Record<string, string>): string {
  return scenes
    .slice(0, 12)
    .map((scene, index) => {
      const raw = rawByScene[scene.id];
      const head = [
        `场景 ${index + 1}（${scene.id}）：${scene.name || scene.location}`,
        `地点：${safeTruncate(scene.location, 120)} | 时间：${scene.time} | 氛围：${safeTruncate(scene.atmosphere || '', 60)}`,
      ];
      if (scene.visualPrompt) head.push(`场景视觉参考：${safeTruncate(scene.visualPrompt, 200)}`);
      if (raw) head.push(`原文节选：${safeTruncate(raw, 600)}`);
      return head.join('\n');
    })
    .join('\n\n');
}

function describeCharacters(characters: ScriptCharacter[]): string {
  return characters
    .slice(0, 12)
    .map((character) => {
      const detail = safeTruncate(
        [character.personality, character.appearance, character.role].filter(Boolean).join('，'),
        200,
      );
      return `- ${character.name}：${detail || '（无详细描述）'}`;
    })
    .join('\n') || '（无角色信息）';
}

export interface StoryboardPlanPromptInput {
  scriptData: ScriptData;
  episode: { id: string; index: number; title?: string; description?: string; sceneIds: string[] };
  episodeScenes: ScriptScene[];
  language: string;
  targetDuration?: string;
  styleId?: string;
}

/** 构建单集「紧凑蓝图」提示词。蓝图无详细画面文字，输出量小。 */
export function buildStoryboardPlanPrompt(input: StoryboardPlanPromptInput): { system: string; user: string } {
  const { scriptData, episode, episodeScenes, language, targetDuration, styleId } = input;
  const rawByScene = rawContentByScene(scriptData);

  const system = `你是短剧总导演和分镜规划师。为指定的一集生成「分镜规划蓝图」——只规划镜头边界与叙事意图，不写详细画面描述。

只输出一个 JSON 对象，不要 Markdown、代码围栏或任何解释文字。JSON 结构必须为：
{
  "episodeId": "集ID",
  "episodeIntent": "本集的戏剧功能与结尾钩子（60字内）",
  "initialState": {
    "sceneId": "开场场景ID",
    "activeCharacters": [{"name": "角色名", "position": "位置", "poseOrAction": "动作", "emotion": "情绪"}],
    "props": [{"name": "道具名", "holderOrLocation": "持有者或位置", "state": "状态"}],
    "environment": {"time": "day/night/dawn/dusk/noon/midnight", "weather": "天气", "lighting": "光线", "locationState": "场景状态"},
    "unresolvedInformation": ["开场未揭示的信息"],
    "completedBeatIds": [],
    "previousShot": null
  },
  "beats": [{"id": "beat_1", "sequence": 1, "sceneId": "场景ID", "purpose": "节拍作用", "plannedShotIds": ["plan-shot-1"]}],
  "plannedShots": [
    {
      "id": "plan-shot-1", "sequence": 1, "sceneId": "场景ID", "beatId": "beat_1",
      "purpose": "该镜头的叙事目的", "requiredInformation": ["本镜头必须呈现的信息"],
      "startState": "镜头开始时的世界状态", "expectedEndState": "镜头结束时的世界状态",
      "targetDuration": 8, "shotSize": "MS",
      "continuityGroupId": "连续动作组ID（可省略）", "cutReason": "切镜原因（可省略）"
    }
  ]
}

规则：
1. plannedShots 按故事顺序排列，每个镜头恰好属于一个 beat；beats 按 sequence 有序并覆盖本集全部剧情节拍。
2. 镜头数量由整集节奏决定，不要凑数也不要遗漏必要叙事镜头；本集建议不超过 18 个计划镜头。
3. targetDuration 必须是 4-15 的整数（仅供参考，最终仍以 4-15 秒校验为准）。
4. shotSize 只允许 WS / MS / CU / ECU 之一。
5. initialState 描述第一个计划镜头之前的世界状态；unresolvedInformation 列出后续需要揭示的悬念。
6. 只输出规划信息，任何字段都不要写详细画面描写。`;

  const user = [
    describeEpisode({ episode, language, targetDuration, styleId }),
    '',
    '=== 本集场景 ===',
    describeScenes(episodeScenes, rawByScene),
    '',
    '=== 角色 ===',
    describeCharacters(scriptData.characters || []),
    '',
    '请输出本集的分镜规划蓝图 JSON。',
  ].join('\n');

  return { system, user };
}

export interface ShotExpansionPromptInput {
  plan: StoryboardPlan;
  plannedShots: PlannedShot[];
  state: ContinuityState;
  nextShot: PlannedShot | null;
  language: string;
  /** 紧凑模式：字段上限缩减 25%，用于输出预算紧张的恢复重试。 */
  compact?: boolean;
  /** 最小字段模式：只输出必要字段（约 1/3 输出量），用于预算严重不足的最后一次重试。 */
  minimal?: boolean;
  /** 连续性审查后的修正要求（修复重试时携带）。 */
  correction?: string;
  /** 相邻镜头摘要，用于修复时保持局部连续性。 */
  neighbors?: Array<{ plannedShotId: string; actionSummary: string }>;
}

/** 将紧凑连续性状态格式化为可读文本。 */
export function formatContinuityState(state: ContinuityState): string {
  const lines: string[] = [];
  lines.push(`当前场景：${state.sceneId}`);
  lines.push(
    `出场角色：${state.activeCharacters
      .map((character) => {
        const bits = [character.name];
        if (character.position) bits.push(`位置@${character.position}`);
        if (character.poseOrAction) bits.push(`动作（${character.poseOrAction}）`);
        if (character.emotion) bits.push(`情绪[${character.emotion}]`);
        if (character.costumeOrCondition) bits.push(`状态（${character.costumeOrCondition}）`);
        return bits.join(' ');
      })
      .join('、') || '无'}`,
  );
  lines.push(
    `道具：${state.props
      .map((prop) => {
        const bits = [prop.name];
        if (prop.holderOrLocation) bits.push(`位置@${prop.holderOrLocation}`);
        if (prop.state) bits.push(`状态（${prop.state}）`);
        return bits.join(' ');
      })
      .join('、') || '无'}`,
  );
  lines.push(
    `环境：${[state.environment.time, state.environment.weather, state.environment.lighting, state.environment.locationState]
      .filter(Boolean)
      .join('，') || '未知'}`,
  );
  lines.push(`未揭示信息：${state.unresolvedInformation.join('、') || '无'}`);
  lines.push(`已完成节拍：${state.completedBeatIds.join('、') || '无'}`);
  if (state.previousShot) {
    lines.push(
      `上一镜头：${state.previousShot.id}${state.previousShot.endingAction ? `（结束动作：${state.previousShot.endingAction}）` : ''}`,
    );
  }
  return lines.join('\n');
}

function expansionSystemPrompt(compact: boolean, minimal = false): string {
  const caps = compact ? STORYBOARD_COMPACT_CAPS : STORYBOARD_DETAIL_CAPS;
  const budgetNote = compact
    ? `【输出预算紧张】必须精简，但所有字段仍必须完整输出，不得省略任何 key；简化版视频提示词 ≤ ${caps.videoPromptSimpleZh}字/${caps.videoPromptSimple}词，详细版分段必须保留（每段 ≤ 40 字）。`
    : '必须严格遵守各字段上限；超出上限会导致输出被截断。';

  if (minimal) {
    return `你是影视分镜细化师。输出预算严重不足，只能输出每个镜头的最简必要字段，保证镜头可被视频工具使用。

只输出一个 JSON 对象，不要 Markdown、代码围栏或任何解释文字。JSON 的 key 是每个计划镜头的 id（必须与输入完全一致），value 只允许包含以下字段（其余字段一律不输出）：
{
  "duration": "4-15 秒整数",
  "shotSize": "WS/MS/CU/ECU",
  "actionSummary": "简短动作概述（不超过50字）",
  "visualDescription": "中文画面描述（40-100字，含场景与人物动作）",
  "cameraMovement": "镜头运动（如 Static / Dolly In / Pan Right）",
  "dialogue": "对白（无则省略该字段）",
  "characters": ["出场角色名"],
  "videoPromptSimpleZh": "中文一句话动作核心（不超过30字）"
}

规则：
1. 必须为请求中的每一个 planned shot id 输出且只输出一次；key 完全一致。
2. duration 必须是 4-15 秒整数；shotSize 只允许 WS/MS/CU/ECU。
3. 只输出上述字段，禁止输出 visualPrompt、videoPrompt、videoPromptZh、imagePrompt、endState、ambientSound、soundEffect 等其他任何字段。`;
  }

  return `你是影视分镜细化师。根据给定的分镜规划与当前连续性状态，为一组计划镜头生成可直接用于视频制作的详细分镜字段。

只输出一个 JSON 对象，不要 Markdown、代码围栏或任何解释文字。JSON 的 key 是每个计划镜头的 id（必须与输入完全一致），value 结构为：
{
  "visualDescription": "详细中文画面描述，包含场景光影、角色状态、气氛、动作（不超过${caps.visualDescription}字）",
  "actionSummary": "简短动作概述（不超过${caps.actionSummary}字）",
  "cameraMovement": "镜头运动（如 Static / Dolly In / Dolly Out / Pan Left / Pan Right / Tilt Up / Tilt Down / Tracking / Crane / Handheld / Zoom In / Zoom Out）",
  "dialogue": "对白，含说话人和语气（不超过${caps.dialogue}字；无对白时为空字符串）",
  "ambientSound": "环境声描述（不超过${caps.ambientSound}字）",
  "soundEffect": "音效描述（不超过${caps.soundEffect}字）",
  "characters": ["出场角色名"],
  "visualPrompt": "英文视觉描述，用于图片生成（${caps.visualPromptWords}词以内）",
  "videoPrompt": "英文详细视频动作描述，按时段分段（如 0-3s: ...; 3-5s: ...），每段含时间+画面+动作",
  "videoPromptZh": "中文详细视频动作描述，按时段分段（如 0-3秒：<画面动作>；3-5秒：...），每段含时间、场景、画面、动作",
  "videoPromptSimple": "英文一句话动作核心（${caps.videoPromptSimple}词以内）",
  "videoPromptSimpleZh": "中文一句话动作核心（不超过${caps.videoPromptSimpleZh}字）",
  "endState": {
    "activeCharacters": [{"name": "角色名", "position": "位置", "poseOrAction": "动作", "emotion": "情绪"}],
    "props": [{"name": "道具名", "holderOrLocation": "持有者或位置", "state": "状态"}],
    "environment": {"time": "时间", "weather": "天气", "lighting": "光线", "locationState": "场景状态"},
    "unresolvedInformation": ["仍未揭示的信息"]
  }
}

规则：
1. 必须为请求中的每一个 planned shot id 输出且只输出一次；key 完全一致，不得新增、删除、合并或重排镜头。
2. duration 可在 4-15 秒整数范围内微调，不得超出该范围。
3. ${budgetNote}
4. endState 描述该镜头结束后世界的确定性状态（供下一镜头使用），可以省略；省略时系统会依据镜头信息自动推导。
5. 必须与 continuityState 保持连续：人物位置、道具状态、时间光线不得与上一镜头矛盾。
6. visualPrompt 按格式："[场景设定], [光线], [角色外貌与动作], [氛围], [机位/景别], [风格关键词]"
7. 视频动作提示词必须输出两个版本：
   - 简化版（videoPromptSimple / videoPromptSimpleZh）：一句话概括本镜头动作核心，用于快速预览，绝不能复制详细版。
   - 详细版（videoPromptZh / videoPrompt）：必须按时段分段描述。段数规则：4-6秒=2段、7-9秒=3段、10-15秒=4段；每段格式 "开始秒-结束秒：<该时间段的场景、画面与动作>"；首段始于 0 秒、末段止于镜头总时长；上一段结束状态作为下一段起点。`;
}

export interface ExpansionPromptResult {
  system: string;
  user: string;
}

function expansionUserPrompt(input: ShotExpansionPromptInput): string {
  const { plan, plannedShots, state, nextShot, language, correction, neighbors } = input;
  const lines: string[] = [];
  lines.push(`输出语言：${language}`);
  lines.push('');
  lines.push(`=== 本集意图 ===`);
  lines.push(plan.episodeIntent || '（无）');
  lines.push('');
  lines.push(`=== 当前连续性状态 ===`);
  lines.push(formatContinuityState(state));
  lines.push('');
  lines.push(`=== 本次需要生成的镜头（共 ${plannedShots.length} 个，按顺序） ===`);
  plannedShots.forEach((shot, index) => {
    lines.push(
      [
        `${index + 1}. ${shot.id}（场景 ${shot.sceneId}，节拍 ${shot.beatId}，景别 ${shot.shotSize}，目标时长 ${shot.targetDuration}秒）`,
        `   目的：${shot.purpose}`,
        `   开始状态：${shot.startState}`,
        `   期望结束状态：${shot.expectedEndState}`,
        `   必须呈现信息：${shot.requiredInformation.join('、') || '无'}`,
        shot.continuityGroupId ? `   连续组：${shot.continuityGroupId}` : '',
        shot.cutReason ? `   切镜原因：${shot.cutReason}` : '',
      ].filter(Boolean).join('\n'),
    );
  });
  if (nextShot) {
    lines.push('');
    lines.push('=== 下一个镜头的入场条件（仅用于衔接，不要输出该镜头） ===');
    lines.push(
      `${nextShot.id}：${nextShot.purpose}；开始状态：${nextShot.startState}`,
    );
  }
  if (neighbors && neighbors.length > 0) {
    lines.push('');
    lines.push('=== 相邻镜头摘要（仅用于保持局部连续性） ===');
    neighbors.forEach((neighbor) => {
      lines.push(`${neighbor.plannedShotId}：${neighbor.actionSummary}`);
    });
  }
  if (correction && correction.trim()) {
    lines.push('');
    lines.push('=== 审查修正要求（必须执行） ===');
    lines.push(correction.trim());
  }
  lines.push('');
  lines.push('请输出上述镜头的详细分镜 JSON 对象。');
  return lines.join('\n');
}

/** 构建正常模式的镜头展开提示词。 */
export function buildShotExpansionPrompt(input: ShotExpansionPromptInput): ExpansionPromptResult {
  return {
    system: expansionSystemPrompt(false, input.minimal),
    user: expansionUserPrompt(input),
  };
}

/** 构建紧凑模式的镜头展开提示词（字段上限缩减 25%，保留全部 key）。 */
export function buildCompactShotExpansionPrompt(input: ShotExpansionPromptInput): ExpansionPromptResult {
  return {
    system: expansionSystemPrompt(true, input.minimal),
    user: expansionUserPrompt(input),
  };
}

export interface ContinuityReviewShotSummary {
  plannedShotId: string;
  actionSummary: string;
  visualDescription: string;
}

/** 构建单次连续性审查提示词：只报告允许的问题类型，输出量小。 */
export function buildContinuityReviewPrompt(
  plan: StoryboardPlan,
  shots: ContinuityReviewShotSummary[],
  language: string,
): { system: string; user: string } {
  const system = `你是分镜连续性审查员。检查一组最终分镜的相邻连续性，只报告以下七类问题：
- action_jump（动作跳跃：前镜结束与后镜开始的动作不衔接）
- character_position_conflict（人物位置冲突）
- prop_state_conflict（道具状态冲突）
- time_or_lighting_conflict（时间/光线冲突）
- premature_or_missing_information（信息过早揭示或缺失）
- emotional_discontinuity（情绪不连续）
- scene_transition_gap（场景转场缺失衔接）

只输出一个 JSON 对象，不要 Markdown 或解释文字：
{ "issues": [ { "type": "问题类型", "shotIds": ["受影响的计划镜头ID"], "correction": "一条具体、可执行的修正要求（一句话）" } ] }
没有问题就输出 { "issues": [] }。

规则：
1. shotIds 必须来自输入镜头，且只点名需要修复的镜头。
2. 只报真实矛盾，不要报风格偏好或剧情质量主观意见。
3. 每个问题只给一条 correction，直接告诉细化师怎么改。`;

  const user = [
    `输出语言：${language}`,
    '',
    `=== 本集意图 ===`,
    plan.episodeIntent || '（无）',
    '',
    '=== 最终分镜摘要（按顺序） ===',
    ...shots.map((shot, index) => {
      const description = safeTruncate(shot.visualDescription || shot.actionSummary || '', 140);
      return `${index + 1}. ${shot.plannedShotId}：${shot.actionSummary}｜${description}`;
    }),
    '',
    '请输出连续性审查 JSON。',
  ].join('\n');

  return { system, user };
}
