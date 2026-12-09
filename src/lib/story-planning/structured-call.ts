import { z, type ZodType } from 'zod';
import { jsonrepair } from 'jsonrepair';
import { callFeatureAPI, type CallFeatureAPIOptions } from '@/lib/ai/feature-router';
import { parseArtifactResponse, type ArtifactEnvelope, type ArtifactMeta, type ArtifactType } from './contracts';

export interface StructuredCallInput<T> {
  systemPrompt: string;
  userPrompt: string;
  repairContext?: string;
  repairSystemPrompt?: string;
  schema: ZodType<T>;
  metadata: ArtifactMeta;
  /**
   * 'envelope'（默认兼容旧路径）：要求模型回显 { meta, status, data, warnings }。
   * 'direct'（快速精简模式）：模型直接输出纯业务 data JSON，meta 由本地包裹，省 token 且大幅降低格式报错。
   */
  envelopeMode?: 'envelope' | 'direct';
  options?: CallFeatureAPIOptions;
  signal?: AbortSignal;
}

export interface StructuredCallResult<T> {
  artifact: ArtifactEnvelope;
  data: T;
  rawResponse: string;
  repaired: boolean;
}

export const DEFAULT_STRUCTURED_MAX_TOKENS = 10000;

interface StructuredValidationIssue {
  path: PropertyKey[];
  code: string;
  message: string;
  expected?: unknown;
  received?: unknown;
}

export class StructuredOutputError extends Error {
  constructor(
    readonly artifactType: ArtifactType,
    readonly initialIssues: StructuredValidationIssue[],
    readonly repairIssues: StructuredValidationIssue[],
  ) {
    const issue = repairIssues[0] || initialIssues[0];
    const field = issue?.path.at(-1);
    const bundleIndex = issue?.path.findIndex(segment => segment === 'bundles');
    const itemIndex = bundleIndex === undefined || bundleIndex < 0
      ? undefined
      : issue?.path[bundleIndex + 1];
    const artifactName = artifactType === 'prompt-bundle' ? '动态提示词' : 'AI 规划结果';
    const fieldName = typeof field === 'string' ? field : '返回数据';
    const location = artifactType === 'prompt-bundle' && typeof itemIndex === 'number'
      ? `第 ${itemIndex + 1} 个提示词包的 ${fieldName}`
      : fieldName;
    const requirement = issue?.expected === 'string' ? '必须为文本' : '格式不正确';
    super(`${artifactName}格式无效：${location} ${requirement}。系统已自动修复一次，请重试。`);
    this.name = 'StructuredOutputError';
  }
}

function metadataMismatches(actual: ArtifactMeta, expected: ArtifactMeta): string[] {
  const fields: Array<keyof ArtifactMeta> = [
    'schemaVersion', 'artifactId', 'artifactType', 'runId', 'taskId', 'projectId', 'sourceHash',
  ];
  return fields.filter(field => JSON.stringify(actual[field]) !== JSON.stringify(expected[field]));
}

function validationIssues(error: unknown): StructuredValidationIssue[] {
  if (error instanceof z.ZodError) {
    return error.issues.map(issue => ({
      path: issue.path,
      code: issue.code,
      message: issue.message,
      ...('expected' in issue ? { expected: issue.expected } : {}),
      ...('received' in issue ? { received: issue.received } : {}),
    }));
  }
  return [{
    path: [],
    code: 'invalid_response',
    message: error instanceof Error ? error.message : 'Invalid response',
  }];
}

function formatIssuePath(path: PropertyKey[]): string {
  return path.reduce<string>((result, segment) => (
    typeof segment === 'number' ? `${result}[${segment}]` : result ? `${result}.${String(segment)}` : String(segment)
  ), 'data');
}

function formatValidationIssues(error: unknown): string {
  return validationIssues(error).map(issue => {
    const expected = issue.expected === undefined ? '' : `; expected ${String(issue.expected)}`;
    const received = issue.received === undefined ? '' : `; received ${String(issue.received)}`;
    return `- ${formatIssuePath(issue.path)}: ${issue.message}${expected}${received}`;
  }).join('\n');
}

function buildRepairPrompt(raw: string, error: unknown, repairContext?: string): string {
  return [
    'Repair the following model output into one valid JSON object matching the requested artifact contract.',
    'Do not invent story facts. You may change a value representation when needed to meet the schema, including flattening a structured text value into a plain string.',
    ...(repairContext ? [
      'Authoritative input context: use it to re-evaluate the artifact. Do not drop findings merely to satisfy the schema.',
      repairContext,
    ] : []),
    'Validation problems:',
    formatValidationIssues(error),
    'Return JSON only.',
    raw,
  ].join('\n\n');
}

const ARTIFACT_ENVELOPE_INSTRUCTIONS = `
Return exactly one JSON object with these four top-level keys:
{
  "meta": <copy the meta object from the request exactly>,
  "status": "validated",
  "data": <the requested artifact data object only>,
  "warnings": []
}
The status must be one of: draft, validated, warning, blocked, approved, superseded.
For a successful result use status "validated". warnings must always be an array of objects with code and message strings.
Do not return the data object by itself. Do not add markdown or explanatory text.`;

const ARTIFACT_DATA_INSTRUCTIONS: Record<ArtifactType, string> = {
  'scene-understanding': `
The data object must contain exactly these fields:
{"objective":"string","conflict":"string","emotionalStart":"string","emotionalEnd":"string","settingFacts":[{"value":"string","sourceText":"string"}],"keyEvents":[{"id":"string","description":"string","sourceText":"string"}],"props":[{"name":"string","startState":"string","endState":"string","sourceText":"string"}],"characters":[{"characterId":"string (optional)","name":"string","startState":"string","endState":"string","sourceText":"string"}],"continuityNotes":["string"]}`,
  'story-beat-plan': `
The data object must contain exactly these fields:
{"totalDurationEstimate":number,"sceneBudget":{"shotCountTarget":number,"maxShotDuration":number,"targetDuration":number,"mergePolicy":"string"},"beats":[{"id":"string","order":number,"title":"string","sourceText":"string","narrativeFunction":"setup|development|escalation|turn|climax|aftermath|transition","action":"string","emotionalChange":"string","mustShow":["string"],"optionalShow":["string"],"durationEstimate":number,"durationReason":"string (required, never null; explain action/dialogue/pause/emotional change)","shotCountEstimate":{"min":number,"max":number}}]}
sceneBudget 必须由你按本场内容自定：shotCountTarget 为本场期望镜头总数（3-6 镜为宜，对白密集取低值），maxShotDuration 为单镜时长上限（对白镜 4-6 秒、动作镜 6-8 秒），targetDuration 与本场节拍时长之和相称，mergePolicy 说明你打算如何处理相邻冗余镜头。它是后续镜头规划与自审合并的唯一预算依据。`,
  'shot-plan': `
The data object must contain exactly these fields:
{"totalDuration":number,"shots":[{"beatId":"string","sourceText":"string","narrativeFunction":"setup|development|escalation|turn|climax|aftermath|transition","shotPurpose":"string","action":"string","visualDescription":"string","shotSize":"string","cameraAngle":"string","cameraPosition":"string","cameraMovement":"string","movementSpeed":"static|slow|normal|fast|whip","characterBlocking":"string","visualFocus":"string","rhythm":"string","dialogue":"string (optional)","ambientSound":"string (optional)","soundEffect":"string (optional)","duration":number (1-15 硬上限, 且不应超过 payload.shotBudget.maxShotDuration),"durationReason":"string","startState":"string","endState":"string","needsEndFrame":boolean,"continuity":{"axis":"string","screenSide":{"subject":"left|center|right|foreground|background"}}}]}
movementSpeed must use exactly one English enum: static (固定), slow (缓慢), normal (正常), fast (快速), or whip (急摇/甩镜). Never return Chinese text for movementSpeed.
durationReason must always be a non-empty string and must never be null. It must explain how the action, dialogue, pause, or visual change determines the duration.
id, order, durationSource, and continuity.previousShotId are assigned locally from the generation workflow. Do not return them.
单镜时长以 payload.shotBudget.maxShotDuration 为准（你自定的上限）；超过它的连续动作必须按动作阶段拆分为多个镜头，每段都有独立的 action、startState、endState 与 continuity 引用；任何镜头都不得超过 15 秒（硬上限）。`,
  'prompt-bundle': `
The data object must contain exactly these fields:
{"bundles":[{"plannedShotId":"string","imagePromptZh":"string","imagePrompt":"string","videoPromptZh":"string","videoPrompt":"string","endFramePromptZh":"string (only when needsEndFrame is true)","endFramePrompt":"string (only when needsEndFrame is true)","promptSections":{"actionTimeline":[{"range":"string","action":"string"}],"characterPerformance":"string","objectChanges":"string","camera":"string","audio":"string"},"promptQuality":{"dynamicVerbCount":number,"hasCameraMotion":boolean,"hasStateTransition":boolean,"hasAudio":boolean}}]}`,
  'shot-merge-plan': `
The data object must contain exactly these fields:
{"mergeActions":[{"keepShotId":"string","dropShotIds":["string"],"reason":"string","updatedAction":"string (optional)","updatedEndState":"string (optional)"}]}
mergeActions 是剪辑导演对整场镜头序列的自审合并结果：keepShotId 是保留镜，dropShotIds 是与之信息冗余、要被合并删除的镜头，reason 说明为什么冗余、保留镜为何能覆盖删除镜的内容。updatedAction / updatedEndState 仅在保留镜需要吸收被删镜独有内容时提供。不需要合并时返回空数组。每个 dropShotId 只能出现一次；keepShotId 不能同时出现在 dropShotIds 中。`,
  'quality-review': `
The data object must contain exactly these fields:
{"passed":boolean,"score":number,"issues":[{"code":"string","severity":"info|warning|error","message":"string"}],"autoFixes":[{"plannedShotId":"string","field":"string","before":unknown,"after":unknown,"reason":"string"}]}`,
  'chapter-event-plan': `
The data object must be a structured chapter event plan with explicit sourceText for every extracted event.`,
};

export function buildStructuredSystemPrompt(
  basePrompt: string,
  artifactType: ArtifactType,
  envelopeMode: 'envelope' | 'direct' = 'envelope',
): string {
  if (envelopeMode === 'direct') {
    return basePrompt;
  }
  return `${basePrompt}\n${ARTIFACT_ENVELOPE_INSTRUCTIONS}\n${ARTIFACT_DATA_INSTRUCTIONS[artifactType]}`;
}

function parseDirectOrEnvelope<T>(
  raw: string,
  metadata: ArtifactMeta,
  schema: ZodType<T>,
  envelopeMode: 'envelope' | 'direct',
): { artifact: ArtifactEnvelope; data: T } {
  if (envelopeMode === 'envelope') {
    const parsed = parseArtifactResponse(raw);
    const data = schema.parse(parsed.data);
    return { artifact: parsed, data };
  }
  // Direct mode: accept either pure business JSON or accidental { meta, data } envelope,
  // and still run contracts.ts normalization (null-stripping, movementSpeed/screenSide normalization, >15s split).
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let rawObj: Record<string, unknown>;
  try {
    rawObj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    rawObj = JSON.parse(jsonrepair(trimmed)) as Record<string, unknown>;
  }
  const innerData = rawObj && typeof rawObj === 'object' && 'data' in rawObj && 'meta' in rawObj
    ? (rawObj.data as Record<string, unknown>)
    : rawObj;
  const wrapped = JSON.stringify({
    meta: metadata,
    status: 'validated',
    data: innerData,
    warnings: [],
  });
  const parsed = parseArtifactResponse(wrapped);
  const data = schema.parse(parsed.data);
  return { artifact: parsed, data };
}

export async function callStructured<T>(input: StructuredCallInput<T>): Promise<StructuredCallResult<T>> {
  if (input.signal?.aborted) throw new DOMException('任务已取消', 'AbortError');
  const envelopeMode = input.envelopeMode ?? 'envelope';
  const withAbort = <TValue>(promise: Promise<TValue>): Promise<TValue> => {
    const signal = input.signal;
    if (!signal) return promise;
    return new Promise<TValue>((resolve, reject) => {
      const abort = () => reject(new DOMException('任务已取消', 'AbortError'));
      signal.addEventListener('abort', abort, { once: true });
      promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  };
  const systemPrompt = buildStructuredSystemPrompt(input.systemPrompt, input.metadata.artifactType, envelopeMode);
  const rawResponse = await withAbort(callFeatureAPI('script_analysis', systemPrompt, input.userPrompt, {
    ...input.options,
    maxTokens: input.options?.maxTokens ?? DEFAULT_STRUCTURED_MAX_TOKENS,
    disableThinking: true,
    jsonMode: true,
  }));

  let acceptedResponse = rawResponse;
  let parsed: ArtifactEnvelope;
  let repaired = false;
  let data: T;
  let initialError: unknown;
  try {
    const res = parseDirectOrEnvelope(rawResponse, input.metadata, input.schema, envelopeMode);
    parsed = res.artifact;
    data = res.data;
  } catch (error) {
    initialError = error;
    repaired = true;
    const repairedResponse = await withAbort(callFeatureAPI(
      'script_analysis',
      buildStructuredSystemPrompt(
        input.repairSystemPrompt || 'You are a strict JSON repair utility. Return only the requested JSON object.',
        input.metadata.artifactType,
        envelopeMode,
      ),
      buildRepairPrompt(rawResponse, initialError, input.repairContext),
      { ...input.options, temperature: 0, disableThinking: true, jsonMode: true },
    ));
    try {
      const res = parseDirectOrEnvelope(repairedResponse, input.metadata, input.schema, envelopeMode);
      parsed = res.artifact;
      data = res.data;
      acceptedResponse = repairedResponse;
    } catch (repairError) {
      throw new StructuredOutputError(
        input.metadata.artifactType,
        validationIssues(initialError),
        validationIssues(repairError),
      );
    }
  }

  const mismatches = metadataMismatches(parsed.meta, input.metadata);
  if (mismatches.length > 0) {
    // Metadata is created locally and is authoritative; the model only echoes it.
    parsed = {
      ...parsed,
      meta: input.metadata,
      warnings: [
        ...parsed.warnings,
        {
          code: 'MODEL_METADATA_NORMALIZED',
          message: `模型回显元数据不一致（${mismatches.join(', ')}），已采用本地元数据`,
        },
      ],
    };
  }

  return { artifact: parsed, data, rawResponse: acceptedResponse, repaired };
}

export const EmptyObjectSchema = z.record(z.string(), z.unknown());
