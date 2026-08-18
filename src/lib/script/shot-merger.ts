// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available in COMMERCIAL_LICENSE.md.

import type { Shot } from '@/types/script';

export const MIN_GENERATED_SHOT_SECONDS = 4;
export const MAX_GENERATED_SHOT_SECONDS = 15;

export interface ShotMergeOptions {
  minDuration?: number;
  maxDuration?: number;
}

function clampDuration(value: number, minDuration: number, maxDuration: number): number {
  const safe = Number.isFinite(value) ? Math.round(value) : minDuration;
  return Math.max(minDuration, Math.min(maxDuration, safe));
}

function unique(values: Array<string | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value && value.trim())))];
}

function joinText(values: Array<string | undefined>, separator = '；'): string {
  return unique(values).join(separator);
}

function mergeKeyframes(shots: Shot[]): NonNullable<Shot['keyframes']> | undefined {
  const keyframes = shots.flatMap((shot) => shot.keyframes || []);
  if (keyframes.length === 0) return undefined;

  const start = keyframes.find((keyframe) => keyframe.type === 'start');
  const end = [...keyframes].reverse().find((keyframe) => keyframe.type === 'end');
  return [start, end].filter((keyframe, index, list) =>
    Boolean(keyframe) && list.findIndex((item) => item?.id === keyframe?.id) === index
  ) as NonNullable<Shot['keyframes']>;
}

/**
 * 合并 AI 标记为同一连续动作组的相邻镜头。
 * AI 只提供 continuityGroupId，具体合并、时长切片和字段拼接由系统确定性执行。
 */
export function mergeAdjacentShots(
  shots: Shot[],
  options: ShotMergeOptions = {},
): Shot[] {
  const minDuration = options.minDuration ?? MIN_GENERATED_SHOT_SECONDS;
  const maxDuration = options.maxDuration ?? MAX_GENERATED_SHOT_SECONDS;
  const output: Shot[] = [];
  let current: Shot[] = [];
  let currentKey = '';

  const flush = () => {
    if (current.length === 0) return;

    let chunk: Shot[] = [];
    let chunkDuration = 0;
    const flushChunk = () => {
      if (chunk.length === 0) return;
      const first = chunk[0];
      const last = chunk[chunk.length - 1];
      const sourceShotIds = unique(chunk.flatMap((shot) => shot.sourceShotIds || [shot.id]));
      output.push({
        ...first,
        duration: clampDuration(chunkDuration, minDuration, maxDuration),
        actionSummary: joinText(chunk.map((shot) => shot.actionSummary)),
        visualDescription: joinText(chunk.map((shot) => shot.visualDescription), '。'),
        videoPrompt: joinText(chunk.map((shot) => shot.videoPrompt), ' '),
        videoPromptZh: joinText(chunk.map((shot) => shot.videoPromptZh || shot.actionSummary), '；'),
        videoPromptSimple: joinText(chunk.map((shot) => shot.videoPromptSimple), ' '),
        videoPromptSimpleZh: joinText(chunk.map((shot) => shot.videoPromptSimpleZh || shot.actionSummary), '；'),
        endFramePrompt: last.endFramePrompt,
        endFramePromptZh: last.endFramePromptZh,
        dialogue: joinText(chunk.map((shot) => shot.dialogue), '\n'),
        ambientSound: joinText(chunk.map((shot) => shot.ambientSound)),
        soundEffect: joinText(chunk.map((shot) => shot.soundEffect)),
        characterNames: unique(chunk.flatMap((shot) => shot.characterNames || [])),
        characterIds: unique(chunk.flatMap((shot) => shot.characterIds || [])),
        keyframes: mergeKeyframes(chunk),
        needsEndFrame: last.needsEndFrame,
        sourceShotIds,
        continuityGroupId: first.continuityGroupId,
        cutReason: last.cutReason,
      });
      chunk = [];
      chunkDuration = 0;
    };

    for (const shot of current) {
      const shotDuration = Math.max(1, Number(shot.duration) || minDuration);
      if (chunk.length > 0 && chunkDuration + shotDuration > maxDuration) flushChunk();
      chunk.push(shot);
      chunkDuration += shotDuration;
    }
    flushChunk();
    current = [];
    currentKey = '';
  };

  for (const shot of shots) {
    const key = shot.continuityGroupId?.trim() || `独立-${shot.id}`;
    const canJoin = current.length > 0
      && key === currentKey
      && shot.sceneRefId === current[0].sceneRefId
      && !shot.cutReason;
    if (!canJoin) flush();
    currentKey = key;
    current.push(shot);
  }
  flush();

  return output.map((shot, index) => ({
    ...shot,
    index: index + 1,
    sourceShotIds: shot.sourceShotIds || [shot.id],
  }));
}
