import { z } from 'zod';
import { jsonrepair } from 'jsonrepair';

export const STORY_PROTOCOL_VERSION = 'moyin.story-planning.v1' as const;

export const ArtifactStatusSchema = z.enum([
  'draft',
  'validated',
  'warning',
  'blocked',
  'approved',
  'superseded',
]);

export const ArtifactTypeSchema = z.enum([
  'scene-understanding',
  'story-beat-plan',
  'shot-plan',
  'shot-merge-plan',
  'prompt-bundle',
  'quality-review',
  'chapter-event-plan',
]);

const ArtifactMetaSchema = z.object({
  schemaVersion: z.literal(STORY_PROTOCOL_VERSION),
  artifactId: z.string().min(1),
  artifactType: ArtifactTypeSchema,
  runId: z.string().min(1),
  taskId: z.string().min(1),
  projectId: z.string().min(1),
  episodeIndex: z.number().int().positive().optional(),
  sceneId: z.string().min(1).optional(),
  parentArtifactIds: z.array(z.string().min(1)),
  sourceHash: z.string().min(1),
  skillRefs: z.array(z.object({
    id: z.string().min(1),
    version: z.string().min(1),
    contentHash: z.string().min(1),
  })),
  model: z.object({
    feature: z.literal('script_analysis'),
    providerId: z.string().min(1),
    modelId: z.string().min(1),
  }),
  createdAt: z.number().int().nonnegative(),
});

export const PlannedShotSchema = z.object({
  id: z.string().min(1),
  order: z.number().int().positive(),
  beatId: z.string().min(1),
  sourceText: z.string(),
  narrativeFunction: z.enum(['setup', 'development', 'escalation', 'turn', 'climax', 'aftermath', 'transition']),
  shotPurpose: z.string().min(1),
  action: z.string().min(1),
  visualDescription: z.string().min(1),
  shotSize: z.string().min(1),
  cameraAngle: z.string().min(1),
  cameraPosition: z.string().min(1),
  cameraMovement: z.string().min(1),
  movementSpeed: z.enum(['static', 'slow', 'normal', 'fast', 'whip']),
  characterBlocking: z.string().min(1),
  visualFocus: z.string().min(1),
  rhythm: z.string().min(1),
  dialogue: z.string().optional(),
  ambientSound: z.string().optional(),
  soundEffect: z.string().optional(),
  duration: z.number().min(1).max(15),
  durationReason: z.string().min(1),
  durationSource: z.enum(['ai', 'user', 'fallback']),
  startState: z.string().min(1),
  endState: z.string().min(1),
  needsEndFrame: z.boolean(),
  continuity: z.object({
    axis: z.string().min(1),
    screenSide: z.record(z.string(), z.enum(['left', 'center', 'right', 'foreground', 'background'])),
    previousShotId: z.string().optional(),
  }),
});

export const ArtifactEnvelopeSchema = z.object({
  meta: ArtifactMetaSchema,
  status: ArtifactStatusSchema,
  data: z.record(z.string(), z.unknown()),
  warnings: z.array(z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    sourceText: z.string().optional(),
  })),
});

export const SceneUnderstandingSchema = z.object({
  objective: z.string(),
  conflict: z.string(),
  emotionalStart: z.string(),
  emotionalEnd: z.string(),
  settingFacts: z.array(z.object({ value: z.string(), sourceText: z.string() })),
  keyEvents: z.array(z.object({ id: z.string(), description: z.string(), sourceText: z.string() })),
  props: z.array(z.object({ name: z.string(), startState: z.string(), endState: z.string(), sourceText: z.string() })),
  characters: z.array(z.object({ characterId: z.string().optional(), name: z.string(), startState: z.string(), endState: z.string(), sourceText: z.string() })),
  continuityNotes: z.array(z.string()),
});

export const StoryBeatSchema = z.object({
  id: z.string(),
  order: z.number().int().positive(),
  title: z.string().min(1),
  sourceText: z.string(),
  narrativeFunction: z.enum(['setup', 'development', 'escalation', 'turn', 'climax', 'aftermath', 'transition']),
  action: z.string().min(1),
  emotionalChange: z.string().min(1),
  mustShow: z.array(z.string()),
  optionalShow: z.array(z.string()),
  durationEstimate: z.number().positive(),
  durationReason: z.string().min(1),
  shotCountEstimate: z.object({ min: z.number().int().nonnegative(), max: z.number().int().positive() })
    .refine(value => value.min <= value.max, 'shotCountEstimate.min 不能大于 max'),
});

/**
 * 整场预算：由模型在节拍规划时**自定**，镜头规划只执行它，代码仅在缺失时兜底。
 * 字段全部可选 —— 模型没输出时走兜底公式，不因缺失而失败整轮规划。
 * - shotCountTarget: 本场期望镜头总数（决定冗余合并的目标）
 * - maxShotDuration: 单镜时长上限（模型按内容节奏自定，如对白镜 4-6s / 动作镜 6-8s）
 * - targetDuration: 本场目标总时长（供镜头时长分配参考）
 * - mergePolicy: 模型声明的合并策略（如「同目标对白合并」「重复反应只保留一镜」），供自审合并参考
 */
export const SceneBudgetSchema = z.object({
  shotCountTarget: z.number().int().positive().optional(),
  maxShotDuration: z.number().positive().optional(),
  targetDuration: z.number().positive().optional(),
  mergePolicy: z.string().optional(),
});

export const StoryBeatPlanSchema = z.object({
  totalDurationEstimate: z.number().nonnegative(),
  sceneBudget: SceneBudgetSchema.optional(),
  beats: z.array(StoryBeatSchema).min(1),
});

// Skills may show an empty, structurally valid shell as an instructional
// example. Runtime model artifacts must use StoryBeatPlanSchema above.
export const StoryBeatPlanExampleSchema = z.object({
  totalDurationEstimate: z.number().nonnegative(),
  sceneBudget: SceneBudgetSchema.optional(),
  beats: z.array(StoryBeatSchema),
});

export const ShotPlanSchema = z.object({
  totalDuration: z.number().nonnegative(),
  shots: z.array(PlannedShotSchema).min(1),
});

/**
 * 单批次镜头产出：允许空数组 —— 当模型自定的整场预算已被前序批次用尽时，
 * 当前批次可以合法地不产出镜头（节拍并入已规划镜头）。空批的处置在调用方
 * （shot-planner）按剩余预算判断，不能用 ShotPlanSchema 的 min(1) 把它打成
 * "shots 格式不正确"的结构错误。
 */
export const ShotPlanBatchSchema = z.object({
  totalDuration: z.number().nonnegative(),
  shots: z.array(PlannedShotSchema),
});

export const ShotPlanExampleSchema = z.object({
  totalDuration: z.number().nonnegative(),
  shots: z.array(PlannedShotSchema),
});

export const PromptBundleSchema = z.object({
  plannedShotId: z.string(),
  imagePromptZh: z.string().min(1),
  imagePrompt: z.string().min(1),
  videoPromptZh: z.string().min(1),
  videoPrompt: z.string().min(1),
  endFramePromptZh: z.string().optional(),
  endFramePrompt: z.string().optional(),
  promptSections: z.object({
    actionTimeline: z.array(z.object({ range: z.string(), action: z.string() })).min(1),
    characterPerformance: z.string(),
    objectChanges: z.string(),
    camera: z.string(),
    audio: z.string(),
  }),
  promptQuality: z.object({
    dynamicVerbCount: z.number().int().nonnegative(),
    hasCameraMotion: z.boolean(),
    hasStateTransition: z.boolean(),
    hasAudio: z.boolean(),
  }),
});

export const PromptBundleSetSchema = z.object({ bundles: z.array(PromptBundleSchema).min(1) });

export const PromptBundleSetExampleSchema = z.object({ bundles: z.array(PromptBundleSchema) });

export function assertNonEmptyPlanningItems(items: readonly unknown[], code: string): void {
  if (items.length === 0) throw new Error(`${code}: 模型未生成任何结果`);
}

export const QualityReviewSchema = z.object({
  passed: z.boolean(),
  score: z.number().min(0).max(100),
  issues: z.array(z.object({
    code: z.string(),
    severity: z.enum(['info', 'warning', 'error']),
    artifactId: z.string().optional(),
    plannedShotId: z.string().optional(),
    field: z.string().optional(),
    message: z.string(),
    evidence: z.string().optional(),
    suggestedFix: z.string().optional(),
  })),
  autoFixes: z.array(z.object({
    plannedShotId: z.string(),
    field: z.string(),
    before: z.unknown(),
    after: z.unknown(),
    reason: z.string(),
  })),
});

export type SceneUnderstanding = z.infer<typeof SceneUnderstandingSchema>;
export type StoryBeat = z.infer<typeof StoryBeatSchema>;
export type StoryBeatPlan = z.infer<typeof StoryBeatPlanSchema>;
export type ShotPlan = z.infer<typeof ShotPlanSchema>;
export type PromptBundle = z.infer<typeof PromptBundleSchema>;
export type PromptBundleSet = z.infer<typeof PromptBundleSetSchema>;
export type QualityReview = z.infer<typeof QualityReviewSchema>;

export type ArtifactStatus = z.infer<typeof ArtifactStatusSchema>;
export type ArtifactType = z.infer<typeof ArtifactTypeSchema>;
export type ArtifactMeta = z.infer<typeof ArtifactMetaSchema>;
export type PlannedShot = z.infer<typeof PlannedShotSchema>;
export type ArtifactEnvelope = z.infer<typeof ArtifactEnvelopeSchema>;

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced?.[1]?.trim() || trimmed;
  if (!candidate.startsWith('{') || !candidate.endsWith('}')) {
    throw new Error('AI response must be a JSON object');
  }
  return candidate;
}

function escapeUnescapedStringQuotes(value: string): string {
  let repaired = '';
  let inString = false;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (!inString) {
      if (character === '"') inString = true;
      repaired += character;
      continue;
    }

    if (character === '\\') {
      repaired += character;
      if (index + 1 < value.length) repaired += value[++index];
      continue;
    }
    if (character === '\n') {
      repaired += '\\n';
      continue;
    }
    if (character === '\r') {
      repaired += '\\r';
      continue;
    }
    if (character !== '"') {
      repaired += character;
      continue;
    }

    let nextIndex = index + 1;
    while (/\s/.test(value[nextIndex] || '')) nextIndex += 1;
    const next = value[nextIndex];
    if (!next || [',', '}', ']', ':'].includes(next)) {
      inString = false;
      repaired += character;
      continue;
    }

    // A quote followed by text is content, not the end of a JSON string.
    repaired += '\\"';
  }

  return repaired;
}

function parseModelJson(raw: string): unknown {
  const candidate = extractJsonObject(raw);
  try {
    return JSON.parse(candidate);
  } catch (originalError) {
    const quoteRepaired = escapeUnescapedStringQuotes(candidate);
    try {
      return JSON.parse(quoteRepaired);
    } catch {
      try {
        return JSON.parse(jsonrepair(quoteRepaired));
      } catch {
        throw originalError;
      }
    }
  }
}

const NULLABLE_OPTIONAL_FIELDS: Record<string, string[]> = {
  'scene-understanding': ['characterId'],
  'shot-plan': ['characterId', 'dialogue', 'ambientSound', 'soundEffect', 'previousShotId'],
  'shot-merge-plan': ['updatedAction', 'updatedEndState'],
  'prompt-bundle': ['endFramePromptZh', 'endFramePrompt'],
  'quality-review': ['artifactId', 'plannedShotId', 'field', 'evidence', 'suggestedFix'],
  'chapter-event-plan': ['characterId'],
};

function omitNullOptionalFields(value: unknown, fields: Set<string>): unknown {
  if (Array.isArray(value)) return value.map(item => omitNullOptionalFields(item, fields));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key, item]) => !(fields.has(key) && item === null))
      .map(([key, item]) => [key, omitNullOptionalFields(item, fields)]),
  );
}

function normalizeArtifactEnvelope(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;

  const record = value as Record<string, unknown>;
  const artifactType = record.meta && typeof record.meta === 'object' && !Array.isArray(record.meta)
    ? (record.meta as Record<string, unknown>).artifactType
    : undefined;
  const nullableDataFields = new Set(
    typeof artifactType === 'string' ? NULLABLE_OPTIONAL_FIELDS[artifactType] || [] : [],
  );
  const normalizedMeta = omitNullOptionalFields(record.meta, new Set(['episodeIndex', 'sceneId']));
  const statusAliases: Record<string, ArtifactStatus> = {
    complete: 'validated',
    completed: 'validated',
    success: 'validated',
    done: 'validated',
    final: 'validated',
    ready: 'validated',
    pending: 'draft',
    error: 'blocked',
    failed: 'blocked',
  };
  const status = typeof record.status === 'string'
    ? statusAliases[record.status.toLowerCase()] || record.status
    : 'validated';

  let warnings = record.warnings;
  if (warnings === undefined || warnings === null || warnings === '') {
    warnings = [];
  } else if (typeof warnings === 'string') {
    warnings = warnings.trim()
      ? [{ code: 'MODEL_WARNING', message: warnings.trim() }]
      : [];
  } else if (Array.isArray(warnings)) {
    warnings = warnings.map((warning) => {
      if (typeof warning === 'string') {
        return { code: 'MODEL_WARNING', message: warning };
      }
      if (warning && typeof warning === 'object' && !Array.isArray(warning)) {
        const item = warning as Record<string, unknown>;
        if (typeof item.message === 'string' && typeof item.code !== 'string') {
          return { ...item, code: 'MODEL_WARNING' };
        }
      }
      return warning;
    });
  }
  warnings = omitNullOptionalFields(warnings, new Set(['sourceText']));

  const normalizedData = omitNullOptionalFields(record.data, nullableDataFields);
  const data = normalizedData && typeof normalizedData === 'object' && !Array.isArray(normalizedData)
    ? normalizeArtifactData(normalizedData as Record<string, unknown>, (warning) => {
      warnings = [...(Array.isArray(warnings) ? warnings : []), warning];
    })
    : normalizedData;

  return { ...record, meta: normalizedMeta, status, data, warnings };
}

function normalizeScreenSide(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const normalized = value.trim().toLowerCase();
  if (['left', 'right', 'center', 'foreground', 'background'].includes(normalized)) return normalized;
  if (/左|left/.test(normalized)) return 'left';
  if (/右|right/.test(normalized)) return 'right';
  if (/前景|前方|foreground|前排/.test(normalized)) return 'foreground';
  if (/后景|背景|background|后方|后排/.test(normalized)) return 'background';
  if (/中|中央|中心|center|middle/.test(normalized)) return 'center';
  return value;
}

function normalizeMovementSpeed(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const normalized = value.trim().toLowerCase();
  if (['static', 'slow', 'normal', 'fast', 'whip'].includes(normalized)) return normalized;
  if (/急摇|甩镜|鞭甩|whip/.test(normalized)) return 'whip';
  if (/固定|静止|静态|不动|static|still/.test(normalized)) return 'static';
  if (/缓慢|慢速|慢推|慢摇|slow/.test(normalized)) return 'slow';
  if (/中速|正常|常速|标准|normal|medium/.test(normalized)) return 'normal';
  if (/快速|急速|迅速|高速|快推|快摇|fast|rapid|quick/.test(normalized)) return 'fast';
  return value;
}

function splitOverlongShot(shot: Record<string, unknown>): Record<string, unknown>[] {
  const duration = shot.duration;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 15) return [shot];

  const partCount = Math.ceil(duration / 15);
  const sourceId = typeof shot.id === 'string' && shot.id.trim() ? shot.id : 'unnamed-shot';
  const originalAction = typeof shot.action === 'string' && shot.action.trim()
    ? shot.action
    : '继续当前动作';
  const originalStartState = typeof shot.startState === 'string' && shot.startState.trim()
    ? shot.startState
    : '动作开始前状态';
  const originalEndState = typeof shot.endState === 'string' && shot.endState.trim()
    ? shot.endState
    : '动作完成后的状态';

  return Array.from({ length: partCount }, (_, index) => {
    const partNumber = index + 1;
    const partDuration = index === partCount - 1 ? duration - 15 * (partCount - 1) : 15;
    const isFirst = index === 0;
    const isLast = index === partCount - 1;
    return {
      ...shot,
      id: `${sourceId}__part_${partNumber}`,
      duration: partDuration,
      // 历史缺陷：拆分时把完整动作描述复制到每一段（只加"拆分段 N/M"标记），
      // 于是 1 秒的尾段也背着 15 秒的完整描述，提示词扩写时整段重复。
      // 现在只有首段携带完整动作，后续段是承接式短描述，完整动作以首段为准。
      action: isFirst
        ? originalAction
        : `承接上一拆分镜头尾帧，继续原动作的第 ${partNumber}/${partCount} 阶段（完整动作描述见首段）。`,
      shotPurpose: `${typeof shot.shotPurpose === 'string' ? shot.shotPurpose : '推进当前叙事'}（本段负责动作的第 ${partNumber} 阶段）`,
      startState: isFirst
        ? originalStartState
        : `承接上一拆分镜头尾帧；动作已进行到第 ${partNumber} 阶段。`,
      endState: isLast
        ? originalEndState
        : `动作进行中；第 ${partNumber} 阶段完成，下一段继续。`,
      dialogue: isFirst ? shot.dialogue : undefined,
      durationReason: `${typeof shot.durationReason === 'string' ? shot.durationReason : '模型生成时长'}；原始时长 ${duration} 秒，已拆分为 ${partCount} 段`,
      continuity: shot.continuity && typeof shot.continuity === 'object' && !Array.isArray(shot.continuity)
        ? {
          ...(shot.continuity as Record<string, unknown>),
          previousShotId: isFirst
            ? (shot.continuity as Record<string, unknown>).previousShotId
            : `${sourceId}__part_${partNumber - 1}`,
        }
        : shot.continuity,
    };
  });
}

function defaultDurationReason(item: Record<string, unknown>, kind: 'beat' | 'shot'): string {
  const action = typeof item.action === 'string' && item.action.trim()
    ? item.action.trim()
    : '当前动作';
  const emotionalChange = typeof item.emotionalChange === 'string' && item.emotionalChange.trim()
    ? item.emotionalChange.trim()
    : '';

  if (kind === 'beat') {
    return `根据动作“${action}”${emotionalChange ? `及情绪变化“${emotionalChange}”` : ''}估算本节拍时长。`;
  }
  return `根据动作“${action}”以及对白、停顿和视觉变化确定镜头时长。`;
}

function normalizeDurationReason(
  item: Record<string, unknown>,
  kind: 'beat' | 'shot',
  addWarning: (warning: { code: string; message: string }) => void,
): Record<string, unknown> {
  if (typeof item.durationReason === 'string' && item.durationReason.trim()) return item;
  addWarning({
    code: 'MODEL_FIELD_DEFAULTED',
    message: `模型未提供${kind === 'beat' ? '节拍' : '镜头'} durationReason，已根据动作上下文补全`,
  });
  return { ...item, durationReason: defaultDurationReason(item, kind) };
}

function normalizeArtifactData(
  data: Record<string, unknown>,
  addWarning: (warning: { code: string; message: string }) => void,
): Record<string, unknown> {
  const normalizedBeats = Array.isArray(data.beats)
    ? data.beats.map(beat => (
      beat && typeof beat === 'object' && !Array.isArray(beat)
        ? normalizeDurationReason(beat as Record<string, unknown>, 'beat', addWarning)
        : beat
    ))
    : data.beats;
  if (!Array.isArray(data.shots)) {
    return normalizedBeats === data.beats ? data : { ...data, beats: normalizedBeats };
  }
  let durationWasSplit = false;
  const expandedShots = data.shots.flatMap(shot => {
    if (!shot || typeof shot !== 'object' || Array.isArray(shot)) return [shot];
    const shotRecord = shot as Record<string, unknown>;
    const parts = splitOverlongShot(shotRecord);
    if (parts.length > 1) {
      durationWasSplit = true;
      const sourceId = typeof shotRecord.id === 'string' ? shotRecord.id : 'unnamed-shot';
      addWarning({
        code: 'DURATION_SPLIT',
        message: `镜头 ${sourceId} 的模型时长 ${shotRecord.duration} 秒超过 15 秒，已拆分为 ${parts.length} 个镜头`,
      });
    }
    return parts;
  });

  const shots = expandedShots.map((shot, index) => {
    if (!shot || typeof shot !== 'object' || Array.isArray(shot)) return shot;
    const shotRecord = normalizeDurationReason(shot as Record<string, unknown>, 'shot', addWarning);
    // These fields describe the local batch and are rewritten by the planner
    // after validation, so they must not depend on a model echo.
    const normalizedShot = {
      ...shotRecord,
      id: `generated-shot-${index + 1}`,
      order: index + 1,
      durationSource: 'ai',
    };
    const continuity = shotRecord.continuity;
    if (!continuity || typeof continuity !== 'object' || Array.isArray(continuity)) {
      return durationWasSplit ? { ...normalizedShot, order: index + 1 } : normalizedShot;
    }
    const continuityRecord = continuity as Record<string, unknown>;
    const { previousShotId: _modelPreviousShotId, ...localContinuity } = continuityRecord;
    const screenSide = continuityRecord.screenSide;
    const previousShotId = index > 0 ? `generated-shot-${index}` : undefined;
    return {
      ...normalizedShot,
      ...(durationWasSplit ? { order: index + 1 } : {}),
      movementSpeed: normalizeMovementSpeed(shotRecord.movementSpeed),
      continuity: {
        ...localContinuity,
        ...(previousShotId ? { previousShotId } : {}),
        ...(screenSide && typeof screenSide === 'object' && !Array.isArray(screenSide)
          ? {
            screenSide: Object.fromEntries(
              Object.entries(screenSide as Record<string, unknown>)
                .map(([subject, side]) => [subject, normalizeScreenSide(side)]),
            ),
          }
          : {}),
      },
    };
  });

  return {
    ...data,
    ...(normalizedBeats !== data.beats ? { beats: normalizedBeats } : {}),
    shots,
    ...(durationWasSplit
      ? {
        totalDuration: shots.reduce((total, shot) => {
          const duration = shot && typeof shot === 'object' && !Array.isArray(shot)
            ? (shot as Record<string, unknown>).duration
            : undefined;
          return total + (typeof duration === 'number' && Number.isFinite(duration) ? duration : 0);
        }, 0),
      }
      : {}),
  };
}

export function parseArtifactResponse(raw: string): ArtifactEnvelope {
  let parsed: unknown;
  try {
    parsed = parseModelJson(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid JSON';
    throw new Error(`Invalid artifact response: ${message}`);
  }
  return ArtifactEnvelopeSchema.parse(normalizeArtifactEnvelope(parsed));
}

export function validateArtifactLineage(
  artifact: Pick<ArtifactEnvelope, 'meta'>,
  knownArtifactIds: Set<string>,
): string[] {
  return artifact.meta.parentArtifactIds
    .filter(parentId => !knownArtifactIds.has(parentId))
    .map(parentId => `Missing parent artifact: ${parentId}`);
}
