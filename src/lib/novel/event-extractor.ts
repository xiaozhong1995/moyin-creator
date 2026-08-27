import { nanoid } from 'nanoid';
import { z } from 'zod';
import { canonicalHash } from '@/lib/story-planning/hash';
import { createArtifactMeta } from '@/lib/story-planning/metadata';
import { callStructured } from '@/lib/story-planning/structured-call';
import { getPlanningSkill } from '@/lib/skills/builtin';
import type { ArtifactEnvelope } from '@/lib/story-planning/contracts';
import type { EventChunk } from './event-chunker';
import type { ChapterEvent } from '@/types/novel-events';

const ChapterEventSchema = z.object({
  id: z.string().min(1),
  chapterId: z.string().min(1),
  order: z.number().int().positive(),
  title: z.string().min(1),
  participants: z.array(z.object({ name: z.string(), characterId: z.string().optional() })),
  locations: z.array(z.string()),
  time: z.string(),
  conflict: z.string(),
  action: z.string(),
  result: z.string(),
  foreshadowing: z.array(z.string()),
  importance: z.enum(['low', 'medium', 'high']),
  confidence: z.number().min(0).max(1),
  sourceRefs: z.array(z.object({ chapterId: z.string(), startOffset: z.number().int().nonnegative(), endOffset: z.number().int().positive(), quote: z.string().min(1) })).min(1),
  unsupportedClaims: z.array(z.string()),
  status: z.literal('candidate'),
  editedBy: z.literal('ai'),
  revision: z.literal(1),
});

export const ChapterEventPlanSchema = z.object({ events: z.array(ChapterEventSchema) });

export function validateEventSources(events: ChapterEvent[], chunk: EventChunk): string[] {
  const issues: string[] = [];
  for (const event of events) {
    for (const source of event.sourceRefs) {
      if (source.chapterId !== chunk.chapterId) issues.push('SOURCE_CHAPTER_MISMATCH:' + event.id);
      if (source.startOffset < chunk.startOffset || source.endOffset > chunk.endOffset) issues.push('SOURCE_OFFSET_OUT_OF_RANGE:' + event.id);
      const localStart = source.startOffset - chunk.startOffset;
      const localEnd = source.endOffset - chunk.startOffset;
      if (chunk.text.slice(localStart, localEnd) !== source.quote) issues.push('SOURCE_QUOTE_MISMATCH:' + event.id);
    }
  }
  return issues;
}

export async function assignStableEventIds(events: ChapterEvent[], chapterId: string): Promise<ChapterEvent[]> {
  return Promise.all(events.map(async event => {
    const sourceRefs = event.sourceRefs.map(source => ({ startOffset: source.startOffset, endOffset: source.endOffset, quote: source.quote }));
    const hash = await canonicalHash({ chapterId, title: event.title, action: event.action, sourceRefs });
    return { ...event, id: `event_${chapterId}_${hash.slice(0, 12)}`, chapterId };
  }));
}

export async function extractChunkEvents(input: {
  projectId: string;
  runId: string;
  taskId: string;
  chunk: EventChunk;
  memory: string;
  signal?: AbortSignal;
}): Promise<{ events: ChapterEvent[]; artifactId: string; rawResponse: string; artifact: ArtifactEnvelope }> {
  const skill = await getPlanningSkill('chapter_event_extraction', input.projectId);
  const payload = { chunk: input.chunk, memory: input.memory };
  const sourceHash = await canonicalHash(payload);
  const meta = createArtifactMeta({
    artifactId: 'art_' + nanoid(),
    artifactType: 'chapter-event-plan',
    runId: input.runId,
    taskId: input.taskId,
    projectId: input.projectId,
    sourceHash,
    skillRefs: [{ id: skill.id, version: skill.version, contentHash: skill.contentHash }],
  });
  const result = await callStructured<{ events: ChapterEvent[] }>({
    systemPrompt: skill.content + '\nReturn an ArtifactEnvelope with data.events.',
    userPrompt: JSON.stringify({ meta, payload }),
    schema: ChapterEventPlanSchema,
    metadata: meta,
    signal: input.signal,
  });
  const issues = validateEventSources(result.data.events, input.chunk);
  if (issues.length) throw new Error(issues.join(','));
  return {
    events: await assignStableEventIds(result.data.events, input.chunk.chapterId),
    artifactId: meta.artifactId,
    rawResponse: result.rawResponse,
    artifact: { meta, status: 'validated', data: result.data, warnings: [] },
  };
}
