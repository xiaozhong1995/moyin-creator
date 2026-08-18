/**
 * Remove legacy global-story lines from a shot prompt.
 *
 * Story context is useful while planning a shot, but it is not an observable
 * action for the video model. Keep this compatibility filter narrow so that
 * legitimate shot purpose and narrative-function text remain available.
 */
export function stripGlobalNarrativeContext(prompt: string | undefined): string {
  if (!prompt?.trim()) return '';

  return prompt
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:叙事语境|故事背景|全局故事|narrative context|story context)\s*[:：]/i.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
