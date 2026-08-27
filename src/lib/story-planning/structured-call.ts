import { z, type ZodType } from 'zod';
import { callFeatureAPI, type CallFeatureAPIOptions } from '@/lib/ai/feature-router';
import { parseArtifactResponse, type ArtifactEnvelope, type ArtifactMeta, type ArtifactType } from './contracts';

export interface StructuredCallInput<T> {
  systemPrompt: string;
  userPrompt: string;
  repairContext?: string;
  repairSystemPrompt?: string;
  schema: ZodType<T>;
  metadata: ArtifactMeta;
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
{"totalDurationEstimate":number,"beats":[{"id":"string","order":number,"title":"string","sourceText":"string","narrativeFunction":"setup|development|escalation|turn|climax|aftermath|transition","action":"string","emotionalChange":"string","mustShow":["string"],"optionalShow":["string"],"durationEstimate":number,"durationReason":"string (required, never null; explain action/dialogue/pause/emotional change)","shotCountEstimate":{"min":number,"max":number}}]}`,
  'shot-plan': `
The data object must contain exactly these fields:
{"totalDuration":number,"shots":[{"beatId":"string","sourceText":"string","narrativeFunction":"setup|development|escalation|turn|climax|aftermath|transition","shotPurpose":"string","action":"string","visualDescription":"string","shotSize":"string","cameraAngle":"string","cameraPosition":"string","cameraMovement":"string","movementSpeed":"static|slow|normal|fast|whip","characterBlocking":"string","visualFocus":"string","rhythm":"string","dialogue":"string (optional)","ambientSound":"string (optional)","soundEffect":"string (optional)","duration":number 1-15 (never above 15),"durationReason":"string","startState":"string","endState":"string","needsEndFrame":boolean,"continuity":{"axis":"string","screenSide":{"subject":"left|center|right|foreground|background"}}}]}
movementSpeed must use exactly one English enum: static (固定), slow (缓慢), normal (正常), fast (快速), or whip (急摇/甩镜). Never return Chinese text for movementSpeed.
durationReason must always be a non-empty string and must never be null. It must explain how the action, dialogue, pause, or visual change determines the duration.
id, order, durationSource, and continuity.previousShotId are assigned locally from the generation workflow. Do not return them.
For any action that would take more than 15 seconds（超过 15 秒）, split it into multiple shots（拆分为多个镜头）. Each split shot must have its own action phase, startState, endState, and continuity reference; never output one shot above 15 seconds.`,
  'prompt-bundle': `
The data object must contain exactly these fields:
{"bundles":[{"plannedShotId":"string","imagePromptZh":"string","imagePrompt":"string","videoPromptZh":"string","videoPrompt":"string","endFramePromptZh":"string (optional)","endFramePrompt":"string (optional)","promptSections":{"actionTimeline":[{"range":"string","action":"string"}],"characterPerformance":"string","objectChanges":"string","camera":"string","audio":"string"},"promptQuality":{"dynamicVerbCount":number,"hasCameraMotion":boolean,"hasStateTransition":boolean,"hasAudio":boolean}}]}`,
  'quality-review': `
The data object must contain exactly these fields:
{"passed":boolean,"score":number,"issues":[{"code":"string","severity":"info|warning|error","message":"string"}],"autoFixes":[{"plannedShotId":"string","field":"string","before":unknown,"after":unknown,"reason":"string"}]}`,
  'chapter-event-plan': `
The data object must be a structured chapter event plan with explicit sourceText for every extracted event.`,
};

export function buildStructuredSystemPrompt(basePrompt: string, artifactType: ArtifactType): string {
  return `${basePrompt}\n${ARTIFACT_ENVELOPE_INSTRUCTIONS}\n${ARTIFACT_DATA_INSTRUCTIONS[artifactType]}`;
}

export async function callStructured<T>(input: StructuredCallInput<T>): Promise<StructuredCallResult<T>> {
  if (input.signal?.aborted) throw new DOMException('任务已取消', 'AbortError');
  const withAbort = <TValue>(promise: Promise<TValue>): Promise<TValue> => {
    const signal = input.signal;
    if (!signal) return promise;
    return new Promise<TValue>((resolve, reject) => {
      const abort = () => reject(new DOMException('任务已取消', 'AbortError'));
      signal.addEventListener('abort', abort, { once: true });
      promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  };
  const systemPrompt = buildStructuredSystemPrompt(input.systemPrompt, input.metadata.artifactType);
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
    parsed = parseArtifactResponse(rawResponse);
    data = input.schema.parse(parsed.data);
  } catch (error) {
    initialError = error;
    repaired = true;
    const repairedResponse = await withAbort(callFeatureAPI(
      'script_analysis',
      buildStructuredSystemPrompt(
        input.repairSystemPrompt || 'You are a strict JSON repair utility. Return only the requested JSON object.',
        input.metadata.artifactType,
      ),
      buildRepairPrompt(rawResponse, initialError, input.repairContext),
      { ...input.options, temperature: 0, disableThinking: true, jsonMode: true },
    ));
    try {
      parsed = parseArtifactResponse(repairedResponse);
      data = input.schema.parse(parsed.data);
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
