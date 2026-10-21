/**
 * 动作时间片段（promptTimeline）的文本化与解析。
 *
 * 分镜规划产物里的 actionTimeline 是结构化的 `{ range, action }[]`，
 * 而属性面板的编辑态只能用字符串承载。这里把两者的转换单独成模块，
 * 让「显示什么」和「解析回什么」有一份可测试的唯一定义。
 */

export interface PromptTimelinePhase {
  range: string;
  action: string;
}

/** 每行一段：`时间范围 | 动作` */
export function formatPromptTimeline(timeline?: PromptTimelinePhase[]): string {
  if (!timeline?.length) return '';
  return timeline
    .map(phase => `${phase.range}${phase.range ? ' | ' : ''}${phase.action}`)
    .join('\n');
}

/** 分隔符支持中英文竖线与冒号；没写分隔符时整行作为动作，避免吞掉用户输入 */
const TIMELINE_LINE = /^([^|｜:：]*?)\s*[|｜:：]\s*(.*)$/;

export function parsePromptTimeline(text?: string): PromptTimelinePhase[] {
  return (text || '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .map(line => {
      const matched = line.match(TIMELINE_LINE);
      if (matched) return { range: matched[1].trim(), action: matched[2].trim() };
      return { range: '', action: line };
    });
}
