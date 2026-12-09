import { nanoid } from 'nanoid';
import { z } from 'zod';
import { getPlanningSkill } from '@/lib/skills/builtin';
import {
  PlannedShotSchema,
  SceneBudgetSchema,
  SceneUnderstandingSchema,
  StoryBeatSchema,
  type ArtifactMeta,
  type SceneUnderstanding,
  type ShotPlan,
  type StoryBeatPlan,
} from './contracts';
import { canonicalHash } from './hash';
import { createArtifactMeta } from './metadata';
import { callStructured } from './structured-call';
import type { PlanningSceneInput } from './types';

const FastShotInputSchema = PlannedShotSchema.omit({
  id: true,
  order: true,
  durationSource: true,
}).extend({
  id: z.string().optional(),
  order: z.number().int().positive().optional(),
  durationSource: z.enum(['ai', 'user', 'fallback']).optional(),
});

const FastSceneStoryboardSchema = z.object({
  understanding: SceneUnderstandingSchema.partial().extend({
    objective: z.string().min(1),
    conflict: z.string().default(''),
    emotionalStart: z.string().default(''),
    emotionalEnd: z.string().default(''),
  }),
  sceneBudget: SceneBudgetSchema.optional(),
  beats: z.array(StoryBeatSchema).min(1).optional(),
  shots: z.array(FastShotInputSchema).min(1),
});

type FastSceneStoryboard = z.infer<typeof FastSceneStoryboardSchema>;

function compactScene(input: PlanningSceneInput['scene']): Record<string, unknown> {
  const scene = input as unknown as Record<string, unknown>;
  return {
    id: scene.id,
    episodeIndex: scene.episodeIndex,
    name: scene.name,
    location: scene.location,
    time: scene.time,
    atmosphere: scene.atmosphere,
    visualPrompt: scene.visualPrompt,
    architectureStyle: scene.architectureStyle,
    lightingDesign: scene.lightingDesign,
    colorPalette: scene.colorPalette,
    keyProps: scene.keyProps,
    spatialLayout: scene.spatialLayout,
    eraDetails: scene.eraDetails,
  };
}

function getRelevantCharacters(input: PlanningSceneInput) {
  const source = `${input.rawScene.sceneHeader}\n${input.rawScene.content}`;
  const refs = input.rawScene.characters || [];
  const clean = (s: string) => s.replace(/[*#_]/g, '').trim();
  const matched = input.characters.filter(ch => {
    const name = clean(ch.name);
    if (!name) return false;
    return source.includes(name) || refs.some(ref => {
      const cr = clean(ref);
      return cr === name || cr.includes(name) || name.includes(cr);
    });
  });
  return (matched.length > 0 ? matched : input.characters.slice(0, 6)).map(ch => ({
    id: ch.id,
    name: ch.name,
    appearance: ch.appearance,
    personality: ch.personality,
    role: ch.role,
  }));
}

export interface FastSceneStoryboardResult {
  understanding: { meta: ArtifactMeta; data: SceneUnderstanding; rawResponse: string };
  beats: { meta: ArtifactMeta; data: StoryBeatPlan; rawResponse: string };
  shots: { meta: ArtifactMeta; data: ShotPlan; rawResponse: string };
}

/**
 * Single-pass scene storyboard planner:
 * Replaces 4–5 serial LLM calls (understand -> beats -> batched shots -> merge) with 1 structured call.
 * Uses user-editable skills (`scene_understanding` + `shot_planning`) as the single source of creative rules.
 */
export async function planSceneStoryboardFast(
  input: PlanningSceneInput,
  runId: string,
  taskId: string,
  options?: {
    directorNote?: string;
    signal?: AbortSignal;
  },
): Promise<FastSceneStoryboardResult> {
  const [understandingSkill, beatSkill, shotSkill] = await Promise.all([
    getPlanningSkill('scene_understanding', input.projectId),
    getPlanningSkill('scene_beat_planning', input.projectId),
    getPlanningSkill('shot_planning', input.projectId),
  ]);

  const payload = {
    projectBackground: input.projectBackground,
    episodeIndex: input.episodeIndex,
    episodeTitle: input.episodeTitle,
    scene: compactScene(input.scene),
    rawScene: {
      sceneHeader: input.rawScene.sceneHeader,
      content: input.rawScene.content,
      characters: input.rawScene.characters,
    },
    characters: getRelevantCharacters(input),
    memory: input.memory?.text || '',
    ...(options?.directorNote ? { directorNote: options.directorNote } : {}),
  };

  const sourceHash = await canonicalHash(payload);
  const skillRefs = [
    { id: understandingSkill.id, version: understandingSkill.version, contentHash: understandingSkill.contentHash },
    { id: beatSkill.id, version: beatSkill.version, contentHash: beatSkill.contentHash },
    { id: shotSkill.id, version: shotSkill.version, contentHash: shotSkill.contentHash },
  ];

  const baseMeta = createArtifactMeta({
    artifactId: 'art_' + nanoid(),
    artifactType: 'shot-plan',
    runId,
    taskId,
    projectId: input.projectId,
    episodeIndex: input.episodeIndex,
    sceneId: input.scene.id,
    sourceHash,
    parentArtifactIds: [],
    skillRefs,
  });

  const systemPrompt = [
    '你正在执行「单场一次成镜」快速规划：通读整场戏后，一次输出场景理解、精简预算与可执行分镜表，避免相邻镜头冗余。',
    '=== 创作技能规范（用户可编辑）===',
    understandingSkill.content,
    beatSkill.content,
    shotSkill.content,
    options?.directorNote ? `=== 本次导演特别指令（最高优先级）===\n${options.directorNote}` : '',
    `=== 输出 JSON 结构 ===
直接返回一个纯 JSON 对象（不要包裹 meta/status/data，不要输出 Markdown）：
{
  "understanding": {
    "objective": "本场目标",
    "conflict": "本场冲突",
    "emotionalStart": "起始情绪",
    "emotionalEnd": "结束情绪",
    "settingFacts": [{"value":"string","sourceText":"string"}],
    "keyEvents": [{"id":"ev_1","description":"string","sourceText":"string"}],
    "props": [{"name":"string","startState":"string","endState":"string","sourceText":"string"}],
    "characters": [{"characterId":"string(可选)","name":"string","startState":"string","endState":"string","sourceText":"string"}],
    "continuityNotes": ["string"]
  },
  "sceneBudget": {"shotCountTarget": number, "maxShotDuration": number, "targetDuration": number, "mergePolicy": "string"},
  "shots": [
    {
      "beatId": "beat-1",
      "sourceText": "对应原文",
      "narrativeFunction": "setup|development|escalation|turn|climax|aftermath|transition",
      "shotPurpose": "镜头叙事目的",
      "action": "具体动作过程",
      "visualDescription": "画面视觉描述",
      "shotSize": "景别",
      "cameraAngle": "机位角度",
      "cameraPosition": "机位位置",
      "cameraMovement": "运镜方式",
      "movementSpeed": "static|slow|normal|fast|whip",
      "characterBlocking": "人物走位调度",
      "visualFocus": "视觉焦点",
      "rhythm": "节奏",
      "dialogue": "对白(可选)",
      "ambientSound": "环境音(可选)",
      "soundEffect": "音效(可选)",
      "duration": number (1-15秒),
      "durationReason": "时长依据",
      "startState": "首帧定格状态",
      "endState": "尾帧定格状态",
      "needsEndFrame": boolean,
      "continuity": {"axis": "轴线说明", "screenSide": {"角色名": "left|center|right|foreground|background"}}
    }
  ]
}`,
  ].filter(Boolean).join('\n\n');

  const result = await callStructured<FastSceneStoryboard>({
    systemPrompt,
    userPrompt: JSON.stringify(payload),
    schema: FastSceneStoryboardSchema,
    metadata: baseMeta,
    envelopeMode: 'direct',
    options: { maxTokens: 10000 },
    signal: options?.signal,
  });

  const understandingData: SceneUnderstanding = {
    objective: result.data.understanding.objective,
    conflict: result.data.understanding.conflict || '',
    emotionalStart: result.data.understanding.emotionalStart || '',
    emotionalEnd: result.data.understanding.emotionalEnd || '',
    settingFacts: result.data.understanding.settingFacts || [],
    keyEvents: result.data.understanding.keyEvents || [],
    props: result.data.understanding.props || [],
    characters: result.data.understanding.characters || [],
    continuityNotes: result.data.understanding.continuityNotes || [],
  };

  const plannedShots: ShotPlan['shots'] = result.data.shots.map((shot, index) => {
    const order = index + 1;
    const id = `${input.scene.id}-shot-${order}`;
    const prevId = index > 0 ? `${input.scene.id}-shot-${order - 1}` : undefined;
    return {
      ...shot,
      id,
      order,
      durationSource: 'ai',
      continuity: {
        ...shot.continuity,
        ...(prevId ? { previousShotId: prevId } : {}),
      },
    };
  });

  const totalDuration = plannedShots.reduce((sum, s) => sum + s.duration, 0);

  // Synthesize beat plan if model omitted optional beats array so downstream preview/budget stay 100% compatible.
  const beatsList: StoryBeatPlan['beats'] = result.data.beats?.length
    ? result.data.beats
    : plannedShots.map((shot, index) => ({
      id: shot.beatId || `beat-${index + 1}`,
      order: index + 1,
      title: shot.shotPurpose.slice(0, 24) || `节拍 ${index + 1}`,
      sourceText: shot.sourceText,
      narrativeFunction: shot.narrativeFunction,
      action: shot.action,
      emotionalChange: `${understandingData.emotionalStart || '平稳'} -> ${understandingData.emotionalEnd || '推进'}`,
      mustShow: [shot.visualFocus],
      optionalShow: [],
      durationEstimate: shot.duration,
      durationReason: shot.durationReason,
      shotCountEstimate: { min: 1, max: 1 },
    }));

  const beatsData: StoryBeatPlan = {
    totalDurationEstimate: totalDuration,
    sceneBudget: result.data.sceneBudget ?? {
      shotCountTarget: plannedShots.length,
      maxShotDuration: Math.max(...plannedShots.map(s => s.duration), 6),
      targetDuration: totalDuration,
      mergePolicy: '单场通盘规划，合并重复视角与同目标对白',
    },
    beats: beatsList,
  };

  const understandingMeta = createArtifactMeta({
    ...baseMeta,
    artifactId: 'art_' + nanoid(),
    artifactType: 'scene-understanding',
  });
  const beatsMeta = createArtifactMeta({
    ...baseMeta,
    artifactId: 'art_' + nanoid(),
    artifactType: 'story-beat-plan',
    parentArtifactIds: [understandingMeta.artifactId],
  });
  const shotsMeta = createArtifactMeta({
    ...baseMeta,
    artifactId: 'art_' + nanoid(),
    artifactType: 'shot-plan',
    parentArtifactIds: [understandingMeta.artifactId, beatsMeta.artifactId],
  });

  return {
    understanding: { meta: understandingMeta, data: understandingData, rawResponse: result.rawResponse },
    beats: { meta: beatsMeta, data: beatsData, rawResponse: result.rawResponse },
    shots: { meta: shotsMeta, data: { totalDuration, shots: plannedShots }, rawResponse: result.rawResponse },
  };
}
