import type { SplitScene } from '@/stores/director-store';
import type { PromptLanguage } from '@/types/script';

/**
 * Returns the user-editable static description for a generated keyframe.
 * Motion/video prompts are intentionally not used as a fallback here.
 */
export function getStaticFramePrompt(
  scene: Pick<SplitScene, 'imagePrompt' | 'imagePromptZh' | 'endFramePrompt' | 'endFramePromptZh'>,
  frame: 'first' | 'end',
  language: PromptLanguage = 'zh',
): string {
  if (frame === 'end') {
    return language === 'en'
      ? scene.endFramePrompt?.trim() || scene.endFramePromptZh?.trim() || ''
      : scene.endFramePromptZh?.trim() || scene.endFramePrompt?.trim() || '';
  }
  return language === 'en'
    ? scene.imagePrompt?.trim() || scene.imagePromptZh?.trim() || ''
    : scene.imagePromptZh?.trim() || scene.imagePrompt?.trim() || '';
}
