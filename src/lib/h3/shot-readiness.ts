// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

import type { H3Shot } from '@/stores/h3-store';
import { H3_LIMITS } from '@/stores/h3-store';

export type H3ReadinessState = 'completed' | 'generating' | 'error' | 'ready' | 'incomplete';
export type H3InspectorTab = 'assets' | 'prompt' | 'review';

export interface H3ShotReadiness {
  state: H3ReadinessState;
  canGenerate: boolean;
  badgeLabel: string;
  missingReasons: string[];
  /** 点击缺漏提醒时，建议跳转到的右侧检视器 Tab */
  primaryTabHint: H3InspectorTab;
  hasFirstFrame: boolean;
  hasLastFrame: boolean;
  hasPrompt: boolean;
  hasH3Prompt: boolean;
  overLimit: boolean;
}

export function getH3ShotReadiness(shot: H3Shot): H3ShotReadiness {
  const hasFirstFrame = Boolean(shot.firstFrameUrl || shot.firstFrameHttpUrl);
  const hasLastFrame = Boolean(shot.lastFrameUrl || shot.lastFrameHttpUrl);
  const hasH3Prompt = Boolean(shot.h3Prompt?.trim());
  const hasPrompt = hasH3Prompt || Boolean(shot.sourcePrompt?.trim());
  const overLimit =
    shot.mode === 'omni' &&
    (shot.refImages.length > H3_LIMITS.maxRefImages ||
      shot.refAudios.length > H3_LIMITS.maxRefAudios);

  const missingReasons: string[] = [];
  let primaryTabHint: H3InspectorTab = 'assets';

  if (shot.mode === 'frames') {
    if (!hasFirstFrame) missingReasons.push('缺首帧');
    if (!hasLastFrame) missingReasons.push('缺尾帧');
  } else {
    if (shot.refImages.length === 0) missingReasons.push('缺参考图');
    if (overLimit) missingReasons.push('素材超限');
  }

  if (!hasPrompt) {
    missingReasons.push('缺提示词');
    if (missingReasons.length === 1) {
      primaryTabHint = 'prompt';
    }
  }

  const canGenerate = missingReasons.length === 0 && !overLimit;

  if (shot.videoStatus === 'generating' || shot.promptStatus === 'generating') {
    return {
      state: 'generating',
      canGenerate: false,
      badgeLabel: shot.promptStatus === 'generating' ? '改写中' : `生成中 ${shot.videoProgress}%`,
      missingReasons,
      primaryTabHint: shot.promptStatus === 'generating' ? 'prompt' : 'review',
      hasFirstFrame,
      hasLastFrame,
      hasPrompt,
      hasH3Prompt,
      overLimit,
    };
  }

  if (shot.videoStatus === 'error' || shot.promptStatus === 'error') {
    return {
      state: 'error',
      canGenerate,
      badgeLabel: shot.promptStatus === 'error' ? '改写失败' : '生成失败',
      missingReasons,
      primaryTabHint: shot.promptStatus === 'error' ? 'prompt' : 'review',
      hasFirstFrame,
      hasLastFrame,
      hasPrompt,
      hasH3Prompt,
      overLimit,
    };
  }

  if (shot.videoStatus === 'completed' && shot.videoUrl) {
    return {
      state: 'completed',
      canGenerate,
      badgeLabel: '已出片',
      missingReasons,
      primaryTabHint: 'review',
      hasFirstFrame,
      hasLastFrame,
      hasPrompt,
      hasH3Prompt,
      overLimit,
    };
  }

  if (!canGenerate) {
    return {
      state: 'incomplete',
      canGenerate: false,
      badgeLabel: missingReasons[0] || '待补素材',
      missingReasons,
      primaryTabHint,
      hasFirstFrame,
      hasLastFrame,
      hasPrompt,
      hasH3Prompt,
      overLimit,
    };
  }

  return {
    state: 'ready',
    canGenerate: true,
    badgeLabel: hasH3Prompt ? '已改写·可生成' : '可生成',
    missingReasons: [],
    primaryTabHint: hasH3Prompt ? 'review' : 'prompt',
    hasFirstFrame,
    hasLastFrame,
    hasPrompt,
    hasH3Prompt,
    overLimit,
  };
}
