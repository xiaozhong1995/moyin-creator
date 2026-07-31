import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { fileStorage } from '@/lib/indexed-db-storage';

export type SkillNode = 'script' | 'continuity' | 'image' | 'video' | 'data';

export interface ImportedSkill {
  id: string;
  node: SkillNode;
  name: string;
  version: string;
  description: string;
  promptTemplate: string;
  inputSchema: string;
  workflowMapping: string;
  builtin?: boolean;
}

const schemaByNode: Record<SkillNode, string> = {
  script: '{"story":"string","durationSec":"number"}',
  continuity: '{"previousShot":"object","currentShot":"object"}',
  image: '{"prompt":"string","references":"string[]"}',
  video: '{"image":"string","motionPrompt":"string","durationSec":"number"}',
  data: '{"narration":"string","topic":"string","durationSec":"number"}',
};

const builtinSkills: ImportedSkill[] = [
  { id: 'builtin-script-anime', node: 'script', name: '日漫短片编剧', version: '1.0', description: '组织场景、台词和可执行镜头，强调角色一致性与情绪节奏。', promptTemplate: '以日漫短片节奏组织镜头，突出角色状态、情绪转折和可视化动作。', inputSchema: schemaByNode.script, workflowMapping: '剧本 -> 自动分镜', builtin: true },
  { id: 'builtin-script-news', node: 'script', name: '资讯短片编剧', version: '1.0', description: '围绕事件、观点和时间锚点组织短片结构。', promptTemplate: '先给结论，再用场景、事实和时间线支撑，语言简洁清晰。', inputSchema: schemaByNode.script, workflowMapping: '剧本 -> 资讯分镜', builtin: true },
  { id: 'builtin-continuity', node: 'continuity', name: '连续性导演分析', version: '1.0', description: '判断相邻镜头的时间、空间、动作和构图连续性。', promptTemplate: '以导演视角分析相邻镜头连续性，并给出首尾帧和参考图建议。', inputSchema: schemaByNode.continuity, workflowMapping: '分镜 -> 连续性建议', builtin: true },
  { id: 'builtin-image-cel', node: 'image', name: '赛璐璐风格包', version: '1.0', description: '清晰轮廓、干净色块、角色设定一致。', promptTemplate: '日系赛璐璐动画风格，清晰轮廓，干净色块，角色设定一致。', inputSchema: schemaByNode.image, workflowMapping: '镜头提示词 -> 文生图', builtin: true },
  { id: 'builtin-image-cinema', node: 'image', name: '电影分镜美术', version: '1.0', description: '强化景别、构图、光线与空间层次。', promptTemplate: '电影分镜美术，明确景别、构图、光线和前中后景层次。', inputSchema: schemaByNode.image, workflowMapping: '镜头提示词 -> 文生图', builtin: true },
  { id: 'builtin-video-motion', node: 'video', name: '轻动作图生视频', version: '1.0', description: '适合微表情、镜头推进和环境光变化。', promptTemplate: '自然轻微人物动作，稳定镜头推进，环境光细微变化，避免形变。', inputSchema: schemaByNode.video, workflowMapping: '主图 -> ComfyUI / 图生视频', builtin: true },
  { id: 'builtin-data-news', node: 'data', name: '数据新闻叙事', version: '1.0', description: '用趋势、比较和标注解释旁白中的信息变化。', promptTemplate: '用清晰的趋势、比较和标注解释信息变化，保留模拟数据免责声明。', inputSchema: schemaByNode.data, workflowMapping: '旁白 -> 数据 JSON -> Canvas/WebM', builtin: true },
  { id: 'builtin-data-price', node: 'data', name: '价格观察叙事', version: '1.0', description: '突出价格起点、峰值和变化幅度。', promptTemplate: '围绕价格变化组织数据，突出起点、峰值和涨跌幅。', inputSchema: schemaByNode.data, workflowMapping: '旁白 -> 数据 JSON -> Canvas/WebM', builtin: true },
];

interface SkillState {
  imported: ImportedSkill[];
  hiddenBuiltinIds: string[];
  selections: Record<SkillNode, string>;
  addOrReplace: (skill: ImportedSkill) => void;
  remove: (id: string) => void;
  select: (node: SkillNode, id: string) => void;
  hideBuiltin: (id: string) => void;
  restoreBuiltins: () => void;
  reset: () => void;
}

const defaultSelections = Object.fromEntries(
  (['script', 'continuity', 'image', 'video', 'data'] as SkillNode[]).map((node) => [node, builtinSkills.find((skill) => skill.node === node)!.id]),
) as Record<SkillNode, string>;

export const useSkillStore = create<SkillState>()(persist((set) => ({
  imported: [],
  hiddenBuiltinIds: [],
  selections: defaultSelections,
  addOrReplace: (skill) => set((state) => ({ imported: [...state.imported.filter((item) => item.id !== skill.id), { ...skill, builtin: false }] })),
  remove: (id) => set((state) => ({ imported: state.imported.filter((skill) => skill.id !== id) })),
  select: (node, id) => set((state) => ({ selections: { ...state.selections, [node]: id } })),
  hideBuiltin: (id) => set((state) => ({ hiddenBuiltinIds: state.hiddenBuiltinIds.includes(id) ? state.hiddenBuiltinIds : [...state.hiddenBuiltinIds, id] })),
  restoreBuiltins: () => set({ hiddenBuiltinIds: [] }),
  reset: () => set({ imported: [], hiddenBuiltinIds: [], selections: defaultSelections }),
}), { name: 'moyin-skill-store', storage: createJSONStorage(() => fileStorage) }));

export function getBuiltinSkills(): ImportedSkill[] {
  return builtinSkills.map((skill) => ({ ...skill }));
}

export function getSkillLibrary(state: Pick<SkillState, 'imported' | 'hiddenBuiltinIds'>): ImportedSkill[] {
  const hidden = new Set(state.hiddenBuiltinIds);
  return [...builtinSkills.filter((skill) => !hidden.has(skill.id)), ...state.imported];
}

export function parseSkillJson(raw: string): ImportedSkill {
  const value = JSON.parse(raw) as Partial<ImportedSkill>;
  if (!value.name || !value.version || !value.node || !['script', 'continuity', 'image', 'video', 'data'].includes(value.node)) throw new Error('Skill JSON 缺少 node、name 或 version');
  return {
    id: value.id || `skill-${Date.now()}`,
    node: value.node,
    name: value.name,
    version: value.version,
    description: value.description || '导入的声明式创作 Skill。',
    promptTemplate: value.promptTemplate || '',
    inputSchema: value.inputSchema || schemaByNode[value.node],
    workflowMapping: value.workflowMapping || '使用当前节点的默认工作流。',
  };
}

export function getSkillNodeLabel(node: SkillNode): string {
  return { script: '剧本 / 分镜', continuity: '连续性分析', image: '文生图', video: '图生视频', data: '数据叙事' }[node];
}
