import { useMemo, useRef, useState } from 'react';
import { BookOpen, Combine, FolderOpen, Loader2, RotateCcw, Scissors, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useNovelStore } from '@/stores/novel-store';
import { useNovelEventStore } from '@/stores/novel-event-store';
import { importNovelFile, importNovelText, replaceNovelChapters } from '@/lib/novel/novel-import-service';
import { splitNovelChapters, type ChapterCandidate } from '@/lib/novel/chapter-splitter';
import { mergeChapterCandidates, splitChapterCandidate } from '@/lib/novel/chapter-editor';
import { extractChapterEvents } from '@/lib/novel/event-extraction-service';
import { toast } from 'sonner';

export function NovelWorkspace({ projectId }: { projectId: string }) {
  const { sources, chapters, listProjectChapters, archiveSource } = useNovelStore();
  const { events: eventMap, runs, updateEvent, mergeEvents, splitEvent, getConfirmed } = useNovelEventStore();
  const [name, setName] = useState('小说原文');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
  const [splitOffset, setSplitOffset] = useState('');
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [editingAction, setEditingAction] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const chapterTextRef = useRef<HTMLTextAreaElement>(null);
  const projectSources = useMemo(() => Object.values(sources).filter(source => source.projectId === projectId && source.status !== 'archived'), [sources, projectId]);
  const projectChapters = useMemo(() => listProjectChapters(projectId), [chapters, projectId, listProjectChapters]);
  const selectedChapter = selectedChapterId ? chapters[selectedChapterId] : projectChapters[0];
  const selectedSource = selectedChapter ? sources[selectedChapter.sourceId] : undefined;

  const importText = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const result = await importNovelText({ projectId, name: name.trim() || '小说原文', text });
      setSelectedChapterId(result.chapterIds[0] || null);
      setText('');
      toast.success('已导入 ' + result.chapterIds.length + ' 个章节');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '小说导入失败');
    } finally {
      setBusy(false);
    }
  };

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const result = await importNovelFile(projectId, file);
      setSelectedChapterId(result.chapterIds[0] || null);
      toast.success(`已导入 ${result.chapterIds.length} 个章节`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '小说文件导入失败');
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const selectNovelFile = async () => {
    if (!window.electronAPI?.selectNovelFile) {
      fileInputRef.current?.click();
      return;
    }
    setBusy(true);
    try {
      const result = await window.electronAPI.selectNovelFile();
      if (result.canceled) return;
      if (result.error || !result.name || result.text == null) throw new Error(result.error || '小说文件读取失败');
      const imported = await importNovelText({ projectId, name: result.name.replace(/\.(txt|md|markdown)$/i, '') || '小说原文', fileName: result.name, text: result.text });
      setSelectedChapterId(imported.chapterIds[0] || null);
      toast.success(`已导入 ${imported.chapterIds.length} 个章节`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '小说文件导入失败');
    } finally {
      setBusy(false);
    }
  };

  const sourceCandidates = (): ChapterCandidate[] => selectedSource
    ? listProjectChapters(projectId, selectedSource.id).map(chapter => ({
      title: chapter.title, rawText: chapter.rawText, startOffset: chapter.startOffset, endOffset: chapter.endOffset,
      splitRule: chapter.splitRule, warnings: chapter.warnings,
    }))
    : [];

  const rewriteCandidates = async (candidates: ChapterCandidate[]) => {
    if (!selectedSource) return;
    setBusy(true);
    try {
      const ids = await replaceNovelChapters(selectedSource.id, candidates);
      setSelectedChapterId(ids[0] || null);
    } finally {
      setBusy(false);
    }
  };

  const resplitSource = async () => {
    if (!selectedSource) return;
    await rewriteCandidates(splitNovelChapters(selectedSource.rawText));
    toast.success('已按原文标题重新切分');
  };

  const splitSelectedChapter = async () => {
    if (!selectedChapter) return;
    try {
      const candidates = sourceCandidates();
      const index = candidates.findIndex(candidate => candidate.startOffset === selectedChapter.startOffset && candidate.endOffset === selectedChapter.endOffset);
      if (index < 0) throw new Error('章节已更新，请重新选择');
      candidates.splice(index, 1, ...splitChapterCandidate(candidates[index], Number(splitOffset)));
      await rewriteCandidates(candidates);
      toast.success('章节已拆分，历史章节已归档以保留事件来源');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '章节拆分失败');
    }
  };

  const mergeWithNext = async () => {
    if (!selectedChapter) return;
    try {
      const candidates = sourceCandidates();
      const index = candidates.findIndex(candidate => candidate.startOffset === selectedChapter.startOffset && candidate.endOffset === selectedChapter.endOffset);
      if (index < 0 || !candidates[index + 1]) throw new Error('没有可合并的下一章节');
      candidates.splice(index, 2, mergeChapterCandidates([candidates[index], candidates[index + 1]]));
      await rewriteCandidates(candidates);
      toast.success('章节已合并，历史章节已归档以保留事件来源');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '章节合并失败');
    }
  };

  const extractEvents = async () => {
    if (!selectedChapter) return;
    setBusy(true);
    try {
      const result = await extractChapterEvents(projectId, selectedChapter.id);
      toast.success('已提取 ' + result.events.length + ' 个候选事件，请确认后用于改编');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '事件提取失败');
    } finally {
      setBusy(false);
    }
  };

  const retryFailedChunks = async () => {
    if (!selectedChapter) return;
    const run = Object.values(runs).find(item => item.chapterId === selectedChapter.id && item.status === 'partial' && item.failedChunkIds?.length);
    if (!run?.failedChunkIds?.length) return;
    setBusy(true);
    try {
      const result = await extractChapterEvents(projectId, selectedChapter.id, { runId: run.runId, chunkIds: run.failedChunkIds });
      toast.success(`已重试 ${run.failedChunkIds.length} 个失败分块，当前共 ${result.events.length} 个候选事件`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '失败分块重试失败');
    } finally {
      setBusy(false);
    }
  };

  const locateSource = (startOffset: number, endOffset: number) => {
    if (!selectedChapter) return;
    const localStart = Math.max(0, startOffset - selectedChapter.startOffset);
    const localEnd = Math.max(localStart, endOffset - selectedChapter.startOffset);
    chapterTextRef.current?.focus();
    chapterTextRef.current?.setSelectionRange(localStart, localEnd);
  };

  const events = selectedChapter ? getConfirmed(selectedChapter.id) : [];
  const candidates = selectedChapter ? Object.values(eventMap).filter(event => event.chapterId === selectedChapter.id && event.status === 'candidate').sort((a, b) => a.order - b.order) : [];
  const latestRun = selectedChapter ? Object.values(runs).find(run => run.chapterId === selectedChapter.id) : undefined;
  return (
    <Tabs defaultValue="import" className="flex min-h-0 flex-1 flex-col">
      <TabsList className="grid grid-cols-2">
        <TabsTrigger value="import">小说导入</TabsTrigger>
        <TabsTrigger value="chapters">章节与事件</TabsTrigger>
      </TabsList>
      <TabsContent value="import" className="min-h-0 flex-1 space-y-2 overflow-y-auto">
        <Input value={name} onChange={event => setName(event.target.value)} placeholder="来源名称" />
        <input ref={fileInputRef} className="hidden" type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" onChange={event => void importFile(event.target.files?.[0])} />
        <Button variant="outline" className="w-full" disabled={busy} onClick={() => void selectNovelFile()}>
          <FolderOpen className="mr-2 h-4 w-4" />选择小说文件
        </Button>
        <Textarea value={text} onChange={event => setText(event.target.value)} className="min-h-[260px]" placeholder="粘贴小说或长文本，章节会先生成可确认的切分结果。" />
        <Button className="w-full" disabled={busy || !text.trim()} onClick={importText}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <BookOpen className="mr-2 h-4 w-4" />}导入并切分章节
        </Button>
        {projectSources.map(source => <div key={source.id} className="flex items-center justify-between border p-2 text-xs"><span>{source.name} · {source.textLength} 字符</span><Button size="sm" variant="ghost" onClick={() => archiveSource(source.id)}>归档</Button></div>)}
      </TabsContent>
      <TabsContent value="chapters" className="min-h-0 flex-1 space-y-2 overflow-y-auto">
        <div className="space-y-1">
          {projectChapters.map(chapter => (
            <button key={chapter.id} onClick={() => setSelectedChapterId(chapter.id)} className={'w-full border p-2 text-left text-sm ' + (selectedChapter?.id === chapter.id ? 'border-primary' : '')}>
              <div>{chapter.order}. {chapter.title}</div>
              <div className="text-xs text-muted-foreground">{chapter.textLength} 字符 · {chapter.status}</div>
            </button>
          ))}
        </div>
        {selectedChapter && <>
          <Textarea ref={chapterTextRef} readOnly value={selectedChapter.rawText} className="min-h-[180px] text-xs" />
          <div className="grid grid-cols-[1fr_auto_auto] gap-2">
            <Input type="number" min="1" max={Math.max(1, selectedChapter.rawText.length - 1)} value={splitOffset} onChange={event => setSplitOffset(event.target.value)} placeholder="正文内切分位置" />
            <Button size="icon" variant="outline" disabled={busy || !splitOffset} title="在位置处拆分章节" onClick={() => void splitSelectedChapter()}><Scissors className="h-4 w-4" /></Button>
            <Button size="icon" variant="outline" disabled={busy} title="与下一章节合并" onClick={() => void mergeWithNext()}><Combine className="h-4 w-4" /></Button>
          </div>
          <Button variant="outline" className="w-full" disabled={busy} onClick={() => void resplitSource()}><RotateCcw className="mr-2 h-4 w-4" />按原文标题重新切分</Button>
          <Button className="w-full" disabled={busy} onClick={extractEvents}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}提取章节事件
          </Button>
          {latestRun?.failedChunkIds?.length ? <Button variant="outline" className="w-full" disabled={busy} onClick={() => void retryFailedChunks()}><RotateCcw className="mr-2 h-4 w-4" />重试失败分块（{latestRun.failedChunkIds.length}）</Button> : null}
          {candidates.map(event => (
            <div key={event.id} className="border p-2 text-xs">
              <div className="font-medium">{event.order}. {event.title}</div>
              {editingEventId === event.id ? <Input value={editingAction} onChange={change => setEditingAction(change.target.value)} className="mt-1 h-8 text-xs" /> : <p className="mt-1">{event.action}</p>}
              <button className="mt-1 text-left text-muted-foreground underline" onClick={() => locateSource(event.sourceRefs[0]?.startOffset || 0, event.sourceRefs[0]?.endOffset || 0)}>{event.sourceRefs[0]?.quote}</button>
              {event.unsupportedClaims.length > 0 && <p className="mt-1 text-destructive">待核实：{event.unsupportedClaims.join('；')}</p>}
              {event.possibleDuplicate && <p className="mt-1 text-amber-600">可能与 {event.possibleDuplicate.eventId} 重复：{event.possibleDuplicate.reason}</p>}
              <p className="mt-1 text-muted-foreground">置信度 {Math.round(event.confidence * 100)}% · AI 候选</p>
              <div className="mt-2 flex gap-2">
                <Button size="sm" variant="secondary" onClick={() => updateEvent(event.id, { status: 'confirmed' })}>确认</Button>
                <Button size="sm" variant="ghost" onClick={() => updateEvent(event.id, { status: 'rejected' })}>忽略</Button>
                {editingEventId === event.id ? <Button size="sm" variant="outline" onClick={() => { updateEvent(event.id, { action: editingAction }); setEditingEventId(null); }}>保存修改</Button> : <Button size="sm" variant="ghost" onClick={() => { setEditingEventId(event.id); setEditingAction(event.action); }}>编辑</Button>}
                {event.possibleDuplicate && <Button size="sm" variant="outline" onClick={() => mergeEvents(event.possibleDuplicate!.eventId, event.id)}>合并</Button>}
                {event.sourceRefs.length > 1 && <Button size="sm" variant="ghost" onClick={() => splitEvent(event.id)}>拆分</Button>}
              </div>
            </div>
          ))}
          <p className="text-xs text-muted-foreground">已确认事件：{events.length}。候选事件可在后续事件审核面板确认。</p>
        </>}
      </TabsContent>
    </Tabs>
  );
}
