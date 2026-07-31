import { useMemo, useRef, useState } from 'react';
import { Download, EyeOff, FileUp, RotateCcw, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { useSkillStore, getSkillLibrary, getSkillNodeLabel, parseSkillJson, type ImportedSkill, type SkillNode } from '@/stores/skill-store';

const nodes: SkillNode[] = ['script', 'continuity', 'image', 'video', 'data'];

export function SkillsPanel() {
  const state = useSkillStore();
  const library = useMemo(() => getSkillLibrary(state), [state.imported, state.hiddenBuiltinIds]);
  const [node, setNode] = useState<SkillNode>('script');
  const [editing, setEditing] = useState<ImportedSkill | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const visible = library.filter((skill) => skill.node === node);

  const selectSkill = (skill: ImportedSkill) => { state.select(node, skill.id); setEditing({ ...skill }); };
  const importSkill = async (file?: File) => { if (!file) return; try { state.addOrReplace(parseSkillJson(await file.text())); toast.success('Skill 已导入'); } catch (error) { toast.error(error instanceof Error ? error.message : 'Skill JSON 无效'); } finally { if (fileRef.current) fileRef.current.value = ''; } };
  const exportSkill = (skill: ImportedSkill) => { const blob = new Blob([JSON.stringify(skill, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${skill.name}-${skill.version}.json`; anchor.click(); URL.revokeObjectURL(url); };

  return <div className="h-full overflow-auto p-6"><div className="mx-auto max-w-6xl space-y-5"><div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-xl font-semibold">Skill 中心</h1><p className="mt-1 text-sm text-muted-foreground">管理剧本、连续性、图片、视频和数据叙事节点的声明式能力。</p></div><div className="flex gap-2"><input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={(event) => void importSkill(event.target.files?.[0])} /><Button variant="outline" onClick={() => fileRef.current?.click()}><FileUp className="mr-2 h-4 w-4" />导入 Skill</Button><Button variant="outline" onClick={state.restoreBuiltins}><RotateCcw className="mr-2 h-4 w-4" />恢复预设</Button></div></div>
    <div className="flex flex-wrap gap-2 border-b pb-3">{nodes.map((item) => <Button key={item} size="sm" variant={node === item ? 'default' : 'outline'} onClick={() => { setNode(item); setEditing(null); }}>{getSkillNodeLabel(item)}</Button>)}</div>
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(300px,420px)]"><div className="space-y-2">{visible.map((skill) => <div key={skill.id} className={`flex items-center gap-3 border p-3 ${state.selections[node] === skill.id ? 'border-primary bg-primary/5' : ''}`}><button className="min-w-0 flex-1 text-left" onClick={() => selectSkill(skill)}><div className="flex items-center gap-2"><span className="truncate font-medium">{skill.name}</span><Badge variant="outline">v{skill.version}</Badge>{skill.builtin && <Badge>预设</Badge>}</div><p className="mt-1 text-xs text-muted-foreground">{skill.description}</p></button><div className="flex shrink-0 gap-1"><Button size="icon" variant="ghost" title="导出 Skill" onClick={() => exportSkill(skill)}><Download className="h-4 w-4" /></Button>{skill.builtin ? <Button size="icon" variant="ghost" title="隐藏预设" onClick={() => state.hideBuiltin(skill.id)}><EyeOff className="h-4 w-4" /></Button> : <Button size="icon" variant="ghost" title="删除 Skill" onClick={() => { state.remove(skill.id); setEditing(null); }}><Trash2 className="h-4 w-4" /></Button>}</div></div>)}{visible.length === 0 && <div className="border border-dashed p-8 text-center text-sm text-muted-foreground">当前节点暂无 Skill，请导入 JSON。</div>}</div>
      <div className="border p-4 space-y-3"><div className="text-sm font-medium">{editing ? '编辑 Skill' : '选择一个 Skill 查看详情'}</div>{editing ? <><Input value={editing.name} onChange={(event) => setEditing({ ...editing, name: event.target.value })} placeholder="名称" /><Input value={editing.version} onChange={(event) => setEditing({ ...editing, version: event.target.value })} placeholder="版本" /><Textarea value={editing.description} onChange={(event) => setEditing({ ...editing, description: event.target.value })} placeholder="描述" rows={3} /><Textarea value={editing.promptTemplate} onChange={(event) => setEditing({ ...editing, promptTemplate: event.target.value })} placeholder="提示词模板" rows={5} /><Textarea value={editing.workflowMapping} onChange={(event) => setEditing({ ...editing, workflowMapping: event.target.value })} placeholder="工作流映射" rows={3} /><Button onClick={() => { state.addOrReplace(editing); state.select(node, editing.id); toast.success('Skill 已保存'); }}><Save className="mr-2 h-4 w-4" />保存并设为当前</Button></> : <p className="text-sm text-muted-foreground">预设和导入的 Skill 都会保存到本地，可随项目使用。</p>}</div></div>
  </div></div>;
}
