import { useEffect, useState } from 'react';
import { FileCode2, RotateCcw, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ensureBuiltinSkills } from '@/lib/skills/builtin';
import { listSkills, removeProjectSkill, removeUserSkill, saveProjectSkill, saveUserSkill, validateSkill } from '@/lib/skills/skill-loader';
import { useProjectStore } from '@/stores/project-store';
import { useStoryPlanningStore } from '@/stores/story-planning-store';
import type { SkillSummary, SkillValidationResult } from '@/types/skill';
import { toast } from 'sonner';

const TEMPLATE = [
  '---',
  'id: custom_shot_planning',
  'version: 1.0.0',
  'artifactTypes: shot-plan',
  'language: zh-CN',
  'updatedAt: 2026-08-26',
  '---',
  '# Role',
  '你是影视分镜导演。',
  '# Rules',
  '返回符合 moyin.story-planning.v1 的 JSON。',
].join('\n');

export function SkillManager() {
  const projectId = useProjectStore(state => state.activeProjectId);
  const setSkillBinding = useStoryPlanningStore(state => state.setSkillBinding);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [content, setContent] = useState(TEMPLATE);
  const [saving, setSaving] = useState(false);
  const [scope, setScope] = useState<'user' | 'project'>('project');
  const [validation, setValidation] = useState<SkillValidationResult | null>(null);

  const refresh = async () => {
    await ensureBuiltinSkills();
    setSkills(await listSkills(projectId ? { projectId } : {}));
  };
  useEffect(() => { void refresh(); }, [projectId]);

  const save = async () => {
    setSaving(true);
    try {
      const checked = await validateSkill(content);
      setValidation(checked);
      const skill = checked.skill;
      if (!checked.valid || !skill) {
        toast.error(checked.errors.join('；'));
        return;
      }
      if (scope === 'project') {
        if (!projectId) {
          toast.error('请先打开一个项目，再保存项目 Skill');
          return;
        }
        await saveProjectSkill(projectId, content);
        setSkillBinding(skill.id, { version: skill.version, enabled: true });
      } else {
        await saveUserSkill(content);
      }
      toast.success(scope === 'project' ? '项目 Skill 已保存，新规划将使用此版本' : '用户 Skill 已保存，新任务将使用此版本');
      await refresh();
    } finally {
      setSaving(false);
    }
  };

  const restoreBuiltin = async () => {
    const checked = await validateSkill(content);
    if (!checked.skill) {
      toast.error('请先输入有效的 Skill 内容');
      return;
    }
    if (scope === 'project') {
      if (!projectId) return;
      await removeProjectSkill(projectId, checked.skill.id);
      setSkillBinding(checked.skill.id, undefined);
    } else {
      await removeUserSkill(checked.skill.id);
    }
    toast.success('已移除覆盖，后续任务将恢复内置 Skill');
    await refresh();
  };

  return (
    <div className="h-full overflow-y-auto p-5">
      <div className="mb-4 flex items-center gap-2">
        <FileCode2 className="h-5 w-5" />
        <h3 className="font-medium">AI Skill 提示词</h3>
      </div>
      <div className="mb-4 space-y-2">
        {skills.map(skill => (
          <div key={skill.id + skill.version} className="flex items-center justify-between border p-2 text-sm">
            <span>{skill.id}</span><span className="text-xs text-muted-foreground">{skill.version} · {skill.source}</span>
          </div>
        ))}
      </div>
      <Select value={scope} onValueChange={value => setScope(value as 'user' | 'project')}>
        <SelectTrigger className="mb-3 w-40"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="project">当前项目</SelectItem><SelectItem value="user">所有项目</SelectItem></SelectContent>
      </Select>
      <Textarea value={content} onChange={event => setContent(event.target.value)} className="min-h-[320px] font-mono text-xs" />
      {validation && (
        <div className={validation.valid ? 'mt-3 border border-emerald-500/40 p-3 text-xs' : 'mt-3 border border-destructive/40 p-3 text-xs'}>
          <div className="font-medium">{validation.valid ? '协议校验通过' : '协议校验未通过'}</div>
          {validation.errors.length > 0 && <div className="mt-1 text-destructive">{validation.errors.join('；')}</div>}
          {validation.exampleResults && validation.exampleResults.length > 0 && (
            <div className="mt-2 space-y-1 text-muted-foreground">
              {validation.exampleResults.map((example, index) => (
                <div key={`${example.artifactType}-${index}`}>
                  示例 {index + 1} · {example.artifactType} · {example.valid ? 'schema 通过' : 'schema 失败'}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <Button disabled={saving} onClick={save}><Save className="mr-2 h-4 w-4" />保存 Skill</Button>
        <Button variant="outline" disabled={saving} onClick={() => void restoreBuiltin()}><RotateCcw className="mr-2 h-4 w-4" />恢复内置</Button>
      </div>
    </div>
  );
}
