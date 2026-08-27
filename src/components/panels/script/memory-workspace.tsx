import { useMemo, useState } from 'react';
import { Brain, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useProjectMemoryStore } from '@/stores/project-memory-store';

export function MemoryWorkspace({ projectId }: { projectId: string }) {
  const { records, conflicts, add, setStatus, resolveConflict, revert } = useProjectMemoryStore();
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<'world' | 'character' | 'scene' | 'visual' | 'continuity' | 'decision' | 'event'>('visual');
  const projectRecords = useMemo(() => Object.values(records).filter(record => record.projectId === projectId).sort((a, b) => b.updatedAt - a.updatedAt), [records, projectId]);
  const openConflicts = useMemo(() => Object.values(conflicts).filter(conflict => conflict.status === 'open'), [conflicts]);

  const create = async () => {
    if (!content.trim()) return;
    await add({
      projectId, category, content: content.trim(), scope: { projectId },
      sourceRef: { type: 'user', id: 'manual' }, confidence: 1, priority: 5, status: 'confirmed',
    });
    setContent('');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      <div className="flex gap-2">
        <Select value={category} onValueChange={value => setCategory(value as typeof category)}>
          <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
          <SelectContent>{['world', 'character', 'scene', 'visual', 'continuity', 'decision', 'event'].map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent>
        </Select>
        <Input value={content} onChange={event => setContent(event.target.value)} placeholder="新增确认的项目规则" />
        <Button size="icon" onClick={create} title="保存项目记忆"><Plus className="h-4 w-4" /></Button>
      </div>
      {openConflicts.map(conflict => (
        <div key={conflict.id} className="border border-destructive/40 p-2 text-xs">
          <div>冲突：{conflict.reason}</div>
          <Button className="mt-2" size="sm" variant="secondary" onClick={() => resolveConflict(conflict.id, conflict.memoryIds[0] || '')}>保留首条</Button>
        </div>
      ))}
      {projectRecords.map(record => (
        <div key={record.id} className="border p-2 text-sm">
          <div className="flex items-center justify-between"><span className="font-medium">{record.category}</span><span className="text-xs text-muted-foreground">{record.status}</span></div>
          <p className="mt-1">{record.content}</p>
          {record.status === 'candidate' && <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => setStatus(record.id, 'confirmed')}>确认</Button>
            <Button size="sm" variant="ghost" onClick={() => setStatus(record.id, 'rejected')}>拒绝</Button>
          </div>}
          {record.revision > 1 && <Button className="mt-2" size="sm" variant="ghost" onClick={() => revert(record.id)}>撤销最近变更</Button>}
        </div>
      ))}
      {projectRecords.length === 0 && <div className="py-8 text-center text-sm text-muted-foreground"><Brain className="mx-auto mb-2 h-5 w-5" />尚无项目记忆</div>}
    </div>
  );
}
