import { useMemo, useState } from 'react';
import { AlertTriangle, Brain, Info, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useProjectMemoryStore } from '@/stores/project-memory-store';
import type { MemoryCategory, MemoryRecord, MemoryStatus } from '@/types/project-memory';

const CATEGORY_OPTIONS: { value: MemoryCategory; label: string }[] = [
  { value: 'world', label: '世界观' },
  { value: 'character', label: '角色' },
  { value: 'scene', label: '场景' },
  { value: 'visual', label: '视觉' },
  { value: 'continuity', label: '连续性' },
  { value: 'decision', label: '决策' },
  { value: 'event', label: '事件' },
];

const STATUS_LABEL: Record<MemoryStatus, string> = {
  candidate: '候选（待确认）',
  confirmed: '已确认',
  rejected: '已拒绝',
  archived: '已归档',
  conflict: '冲突',
};

const SOURCE_LABEL: Record<string, string> = {
  user: '手动录入',
  ai: 'AI 推断',
  agent: 'AI 推断',
  seriesMeta: '项目设定',
  character: '角色校准',
  scene: '场景校准',
};

function scopeLabel(record: MemoryRecord): string {
  const parts: string[] = [];
  if (typeof record.scope.episodeIndex === 'number') parts.push(`第 ${record.scope.episodeIndex + 1} 集`);
  if (record.scope.sceneId) parts.push('指定场景');
  if (record.scope.characterId) parts.push('指定角色');
  return parts.length > 0 ? parts.join(' · ') : '整个项目';
}

export function MemoryWorkspace({ projectId }: { projectId: string }) {
  const { records, conflicts, add, setStatus, resolveConflict, revert } = useProjectMemoryStore();
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('visual');
  const projectRecords = useMemo(() => Object.values(records).filter(record => record.projectId === projectId).sort((a, b) => b.updatedAt - a.updatedAt), [records, projectId]);
  const openConflicts = useMemo(() => Object.values(conflicts).filter(conflict => conflict.status === 'open'), [conflicts]);

  // 与 store 的去重口径一致：同分类、同内容、同为项目级作用域的未归档记录会被 add() 直接复用
  const hasDuplicate = (text: string) => projectRecords.some(record =>
    record.status !== 'archived' && record.category === category && record.content === text &&
    record.scope.episodeIndex === undefined && record.scope.sceneId === undefined && record.scope.characterId === undefined);

  const create = async () => {
    const text = content.trim();
    if (!text) {
      toast.warning('请先输入记忆内容，再点击保存');
      return;
    }
    if (hasDuplicate(text)) {
      toast.info('已存在相同分类与内容的记忆，未重复添加');
      return;
    }
    try {
      await add({
        projectId, category, content: text, scope: { projectId },
        sourceRef: { type: 'user', id: 'manual' }, confidence: 1, priority: 5, status: 'confirmed',
      });
      setContent('');
      toast.success('已保存为已确认记忆，会注入 AI 生成上下文');
    } catch (error) {
      toast.error(`保存失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const confirm = (record: MemoryRecord) => {
    setStatus(record.id, 'confirmed');
    toast.success('已确认，该记忆会注入 AI 生成上下文');
  };

  const reject = (record: MemoryRecord) => {
    setStatus(record.id, 'rejected');
    toast.info('已拒绝，该记忆不会注入 AI 生成上下文');
  };

  const undo = (record: MemoryRecord) => {
    if (revert(record.id)) toast.success('已撤销最近一次变更');
    else toast.error('没有可撤销的变更记录');
  };

  const keepFirst = (conflictId: string, memoryId: string) => {
    if (!memoryId) {
      toast.error('该冲突没有可保留的记忆');
      return;
    }
    resolveConflict(conflictId, memoryId);
    toast.success('冲突已按「保留首条」处理');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      <p className="flex items-start gap-2 border bg-muted/40 p-2 text-xs text-muted-foreground">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>项目记忆是 AI 生成时的事实索引：只有「已确认」的记忆会作为硬约束注入场景、分镜与提示词上下文。AI 推断出的内容会先进入「候选」，需要你确认后才会生效。</span>
      </p>

      <div className="flex gap-2">
        <Select value={category} onValueChange={value => setCategory(value as MemoryCategory)}>
          <SelectTrigger className="w-28 shrink-0"><SelectValue /></SelectTrigger>
          <SelectContent>
            {CATEGORY_OPTIONS.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Input
          value={content}
          onChange={event => setContent(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') void create(); }}
          containerClassName="flex-1"
          placeholder="新增确认的项目规则，例如：主角不得使用魔法"
        />
        <Button size="icon" className="shrink-0" onClick={() => void create()} title="保存项目记忆"><Plus className="h-4 w-4" /></Button>
      </div>

      {openConflicts.map(conflict => (
        <div key={conflict.id} className="border border-destructive/40 p-2 text-xs">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
            <span>冲突：{conflict.reason}</span>
          </div>
          <Button className="mt-2" size="sm" variant="secondary" onClick={() => keepFirst(conflict.id, conflict.memoryIds[0] || '')}>保留首条</Button>
        </div>
      ))}

      {projectRecords.map(record => (
        <div key={record.id} className="border p-2 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">{CATEGORY_OPTIONS.find(option => option.value === record.category)?.label ?? record.category}</span>
            <span className="text-xs text-muted-foreground">{STATUS_LABEL[record.status]}</span>
          </div>
          <p className="mt-1">{record.content}</p>
          <div className="mt-1 text-xs text-muted-foreground">
            {scopeLabel(record)} · {SOURCE_LABEL[record.sourceRef.type] ?? record.sourceRef.type} · {new Date(record.updatedAt).toLocaleString()}
            {record.status === 'confirmed' ? ' · 已注入上下文' : ''}
          </div>
          {(record.status === 'candidate' || record.status === 'conflict') && <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => confirm(record)}>确认</Button>
            <Button size="sm" variant="ghost" onClick={() => reject(record)}>拒绝</Button>
          </div>}
          {record.status === 'rejected' && <div className="mt-2 flex gap-2">
            <Button size="sm" variant="outline" onClick={() => confirm(record)}>重新确认</Button>
          </div>}
          {record.revision > 1 && <Button className="mt-2" size="sm" variant="ghost" onClick={() => undo(record)}>撤销最近变更</Button>}
        </div>
      ))}

      {projectRecords.length === 0 && <div className="py-8 text-center text-sm text-muted-foreground">
        <Brain className="mx-auto mb-2 h-5 w-5" />
        尚无项目记忆
        <div className="mt-1 text-xs">在上方输入规则并点击「+」即可新增；AI 校准与生成过程中推断出的规则会以「候选」形式出现在这里，等待你确认。</div>
      </div>}
    </div>
  );
}
