// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import { useEffect, useRef, useState } from 'react';
import { BookOpen, Check, FileUp, Loader2, RefreshCw, Trash2, Wand2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { generateScreenplaysFromNovel, type NovelScriptResumeContext, type NovelScriptResumeDraft } from '@/lib/script/novel-script-service';
import { isEpisodeTerminator, looksLikeSceneHeader } from '@/lib/script/episode-parser';
import type { NovelScriptDraft, NovelScriptInput } from '@/stores/script-store';

interface NovelScriptDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  drafts: NovelScriptDraft[];
  language: string;
  targetDuration: string;
  styleId: string;
  chatConfigured: boolean;
  onSaveDraft: (draft: NovelScriptDraft) => void;
  onDeleteDraft: (id: string) => void;
  onUseDraft: (draft: NovelScriptDraft) => Promise<void>;
  novelScriptInput?: NovelScriptInput;
  onSaveNovelInput?: (input: Partial<NovelScriptInput>) => void;
}

interface PreviewEpisode {
  index: number;
  title: string;
  content: string;
}

interface DraftPreview {
  draft: NovelScriptDraft;
  episodes: PreviewEpisode[];
}

const chineseEpisodeNumbers = '一二三四五六七八九十百千';
const episodeHeaderPattern = new RegExp(
  `^[ \\t]*(?:#{1,6}\\s*)?第\\s*([0-9${chineseEpisodeNumbers}]+)\\s*集[^\\n]*$`,
  'gim',
);

const parseEpisodeNumber = (value: string, fallback: number): number => {
  if (/^\d+$/.test(value)) return Number(value);
  const digits: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  if (digits[value]) return digits[value];
  return fallback;
};

const previewEpisodeScore = (episode: PreviewEpisode): [number, number, number, number] => {
  const sceneCount = (episode.content.match(/\d+\s*[-－—]\s*\d+\s+(?:日|夜|晨|暮|黄昏|黎明|清晨|傍晚)\s+(?:内|外|内外|内\/外)/g) || []).length;
  const actionCount = (episode.content.match(/(^|\n)\s*△/g) || []).length;
  const dialogueCount = (episode.content.match(/(^|\n)\s*[^\n：:]{1,20}[：:]/g) || []).length;
  return [sceneCount, actionCount, dialogueCount, episode.content.length];
};

const comparePreviewScores = (left: PreviewEpisode, right: PreviewEpisode): number => {
  const leftScore = previewEpisodeScore(left);
  const rightScore = previewEpisodeScore(right);
  for (let index = 0; index < leftScore.length; index += 1) {
    if (leftScore[index] !== rightScore[index]) return rightScore[index] - leftScore[index];
  }
  return 0;
};

/**
 * 小说改编稿同时包含“分集规划”和“完整剧本”两组同名集标题。
 * 预览和组合导入必须按集号去重，并保留结构最完整的正文。
 */
export const splitDraftForPreview = (content: string): PreviewEpisode[] => {
  const matches = [...content.matchAll(episodeHeaderPattern)].filter((match) => {
    return !isEpisodeTerminator((match[0] || '').replace(/^\s*#{1,6}\s*/, '').replace(/^第\s*[0-9${chineseEpisodeNumbers}]+\s*集\s*(?:[：:]\s*)?/u, '').trim());
  });
  if (matches.length === 0) {
    return [{ index: 0, title: '完整内容', content }];
  }

  const episodes: PreviewEpisode[] = [];
  const firstStart = matches[0].index ?? 0;
  const overviewText = content.slice(0, firstStart).trim();
  if (overviewText) episodes.push({ index: 0, title: '全剧设定', content: overviewText });

  matches.forEach((match, matchIndex) => {
    const start = match.index ?? 0;
    const end = matchIndex + 1 < matches.length ? (matches[matchIndex + 1].index ?? content.length) : content.length;
    const episodeNumber = parseEpisodeNumber(match[1] || '', matchIndex + 1);
    const heading = (match[0] || '').replace(/^\s*#{1,6}\s*/, '').trim();
    const title = looksLikeSceneHeader(heading.replace(/^第\s*[0-9${chineseEpisodeNumbers}]+\s*集\s*(?:[：:]\s*)?/u, '').trim())
      ? `第${episodeNumber}集`
      : heading || `第${episodeNumber}集`;
    episodes.push({ index: episodeNumber, title, content: content.slice(start, end).trim() });
  });
  const overview = episodes.find((episode) => episode.index === 0);
  const byIndex = new Map<number, PreviewEpisode>();
  for (const episode of episodes) {
    if (episode.index === 0) continue;
    const previous = byIndex.get(episode.index);
    if (!previous || comparePreviewScores(episode, previous) < 0) {
      byIndex.set(episode.index, episode);
    }
  }
  return [overview, ...[...byIndex.values()].sort((left, right) => left.index - right.index)].filter(
    (episode): episode is PreviewEpisode => Boolean(episode),
  );
};

const inferTotalEpisodeCount = (draft: NovelScriptDraft, configuredEpisodeCount: string): number | undefined => {
  if (draft.totalEpisodeCount && draft.totalEpisodeCount > 0) return draft.totalEpisodeCount;
  if (configuredEpisodeCount !== 'auto') return Number(configuredEpisodeCount);
  const planned = draft.content.match(/建议集数\s*[：:]\s*(\d+)/)?.[1];
  return planned ? Number(planned) : undefined;
};

export function NovelScriptDialog({
  open,
  onOpenChange,
  drafts,
  language,
  targetDuration,
  styleId,
  chatConfigured,
  onSaveDraft,
  onDeleteDraft,
  onUseDraft,
  novelScriptInput,
  onSaveNovelInput,
}: NovelScriptDialogProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [sourceName, setSourceName] = useState(novelScriptInput?.sourceName || '未命名小说');
  const [novel, setNovel] = useState(novelScriptInput?.novel || '');
  const [episodeCount, setEpisodeCount] = useState(novelScriptInput?.episodeCount || 'auto');
  const [variantCount, setVariantCount] = useState(novelScriptInput?.variantCount || '2');
  const [selectedId, setSelectedId] = useState<string | null>(drafts[0]?.id || null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isUsing, setIsUsing] = useState(false);
  const [progressMessage, setProgressMessage] = useState('');
  const draftIdsRef = useRef<Record<number, string>>({});
  const wasOpenRef = useRef(false);
  const [activeGenerationId, setActiveGenerationId] = useState<string | undefined>(drafts[0]?.generationId);
  const [selectedEpisodeIndex, setSelectedEpisodeIndex] = useState(1);
  const [episodeChoices, setEpisodeChoices] = useState<Record<number, string>>({});

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setSelectedId(drafts[0]?.id || null);
      setActiveGenerationId(drafts[0]?.generationId);
      setSelectedEpisodeIndex(1);
      setEpisodeChoices({});
    }
    wasOpenRef.current = open;
  }, [open, drafts]);

  useEffect(() => {
    if (!open || !novelScriptInput) return;
    setSourceName(novelScriptInput.sourceName || '未命名小说');
    setNovel(novelScriptInput.novel || '');
    setEpisodeCount(novelScriptInput.episodeCount || 'auto');
    setVariantCount(novelScriptInput.variantCount || '2');
  }, [open, novelScriptInput]);

  useEffect(() => {
    if (!open || !onSaveNovelInput) return;
    const timer = window.setTimeout(() => {
      onSaveNovelInput({ sourceName, novel, episodeCount, variantCount });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [open, sourceName, novel, episodeCount, variantCount, onSaveNovelInput]);

  const handleFile = async (file?: File) => {
    if (!file) return;
    try {
      setSourceName(file.name.replace(/\.[^.]+$/, '') || '未命名小说');
      setNovel(await file.text());
    } catch {
      toast.error('小说文件读取失败');
    }
  };

  const handleGenerate = async (resume = false) => {
    if (!novel.trim()) return toast.error('请先导入或粘贴小说内容');
    if (!chatConfigured) return toast.error('请先在设置中配置“剧本分析”AI服务');
    setIsGenerating(true);
    setProgressMessage('正在准备小说改编任务...');
    let savedCount = 0;
    const resumableDrafts = visibleDrafts.filter((draft) => {
      const total = inferTotalEpisodeCount(draft, episodeCount);
      return resume && total && (draft.episodeCount || 0) < total;
    });
    const isResume = resume && resumableDrafts.length > 0;
    const resumeContext = isResume
      ? resumableDrafts.find((draft) => draft.resumeContext)?.resumeContext
      : undefined;
    const generationId = isResume
      ? (activeGenerationId || `novel-generation-${Date.now()}`)
      : `novel-generation-${Date.now()}`;
    draftIdsRef.current = {};
    resumableDrafts.forEach((draft) => {
      if (draft.variantIndex != null) draftIdsRef.current[draft.variantIndex] = draft.id;
    });
    setActiveGenerationId(generationId);
    try {
      await generateScreenplaysFromNovel(novel, {
        language,
        targetDuration,
        styleId,
        totalEpisodes: episodeCount === 'auto' ? undefined : Number(episodeCount),
        variants: Number(variantCount),
        resumeContext,
        resumeDrafts: (isResume ? visibleDrafts : []).map((draft): NovelScriptResumeDraft => ({
          variantIndex: draft.variantIndex ?? 0,
          content: draft.content,
          episodeCount: draft.episodeCount || 0,
          totalEpisodeCount: draft.totalEpisodeCount,
          resumeContext: draft.resumeContext as NovelScriptResumeContext | undefined,
        })),
        onProgress: setProgressMessage,
          onVariant: (item, index, completed) => {
          const draftId = draftIdsRef.current[index] || `novel-draft-${Date.now()}-${index}`;
          draftIdsRef.current[index] = draftId;
          const totalEpisodeCount = item.totalEpisodeCount || (episodeCount !== 'auto' ? Number(episodeCount) : undefined);
          const draft: NovelScriptDraft = {
            id: draftId,
            generationId,
            variantIndex: index,
            title: item.title,
            sourceName,
            content: item.content,
            createdAt: Date.now(),
            episodeCount: item.episodeCount,
            totalEpisodeCount,
            resumeContext: item.resumeContext,
          };
          onSaveDraft(draft);
          setSelectedId(draft.id);
          setSelectedEpisodeIndex(item.episodeCount || 1);
          if (completed) {
            savedCount += 1;
            toast.success(`候选稿 ${savedCount} 已完成并保存`);
          }
        },
      });
      setProgressMessage(isResume ? '断点续接完成' : '全部候选稿生成完成');
      toast.success(isResume ? `断点续接完成，${savedCount} 份候选已补齐` : `已生成 ${savedCount} 份剧本候选稿`);
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : '小说改编失败';
      const message = /504|gateway timeout|timed out|timeout/i.test(rawMessage)
        ? 'AI 服务网关超时：已完成的候选稿仍已保存。建议将候选份数改为 1，或稍后重试。'
        : rawMessage;
      setProgressMessage(message);
      toast.error(message);
    } finally {
      setIsGenerating(false);
    }
  };

  const visibleDrafts = activeGenerationId
    ? drafts.filter((draft) => draft.generationId === activeGenerationId)
    : drafts;
  const selectedDraft = visibleDrafts.find((draft) => draft.id === selectedId) || visibleDrafts[0];
  const draftPreviews: DraftPreview[] = visibleDrafts.map((draft) => ({
    draft,
    episodes: splitDraftForPreview(draft.content),
  }));
  const episodeOptions = Array.from(
    new Map(
      draftPreviews
        .flatMap(({ episodes }) => episodes)
        .map((episode) => [episode.index, { index: episode.index, title: episode.title }]),
    ).values(),
  ).sort((left, right) => left.index - right.index);
  const selectedEpisode = episodeOptions.find((episode) => episode.index === selectedEpisodeIndex)
    || episodeOptions[episodeOptions.length - 1];
  const candidatesForSelectedEpisode = selectedEpisode
    ? draftPreviews
      .map(({ draft, episodes }, index) => ({
        draft,
        candidateIndex: (draft.variantIndex ?? index) + 1,
        episode: episodes.find((episode) => episode.index === selectedEpisode.index),
      }))
      .filter((candidate): candidate is { draft: NovelScriptDraft; candidateIndex: number; episode: PreviewEpisode } => Boolean(candidate.episode))
    : [];
  const resumableDrafts = visibleDrafts.filter((draft) => {
    const total = inferTotalEpisodeCount(draft, episodeCount);
    return total && (draft.episodeCount || 0) < total;
  });
  const hasResumableDrafts = resumableDrafts.length > 0;
  const selectedCandidateId = selectedEpisode
    ? episodeChoices[selectedEpisode.index] || candidatesForSelectedEpisode[0]?.draft.id
    : undefined;

  const handleChooseEpisodeCandidate = (episodeIndex: number, draftId: string) => {
    setEpisodeChoices((current) => ({ ...current, [episodeIndex]: draftId }));
    setSelectedId(draftId);
    toast.success(`已选择第${episodeIndex}集候选版本`);
  };

  const buildCombinedDraft = (): NovelScriptDraft | null => {
    if (episodeOptions.length === 0) return null;
    const allPreviews = draftPreviews.flatMap(({ draft, episodes }) => episodes.map((episode) => ({ draft, episode })));
    const overview = allPreviews.find(({ episode }) => episode.index === 0)?.episode.content || '';
    const episodeIndexes = episodeOptions.filter((episode) => episode.index > 0).map((episode) => episode.index);
    const combinedEpisodes = episodeIndexes.map((episodeIndex) => {
      const optionsForEpisode = allPreviews.filter(({ episode }) => episode.index === episodeIndex);
      const choiceId = episodeChoices[episodeIndex] || optionsForEpisode[0]?.draft.id;
      return optionsForEpisode.find(({ draft }) => draft.id === choiceId)?.episode.content || optionsForEpisode[0]?.episode.content || '';
    }).filter(Boolean);
    if (combinedEpisodes.length === 0) return null;
    const firstChoiceId = episodeChoices[episodeIndexes[0]] || allPreviews.find(({ episode }) => episode.index === episodeIndexes[0])?.draft.id;
    const firstDraft = visibleDrafts.find((draft) => draft.id === firstChoiceId) || selectedDraft || visibleDrafts[0];
    if (!firstDraft) return null;
    return {
      ...firstDraft,
      id: `novel-combined-${activeGenerationId || Date.now()}`,
      title: `${sourceName || firstDraft.title}（分集组合稿）`,
      content: [overview, ...combinedEpisodes].filter(Boolean).join('\n\n'),
      episodeCount: combinedEpisodes.length,
      totalEpisodeCount: combinedEpisodes.length,
      variantIndex: undefined,
    };
  };

  const handleUseCombined = async () => {
    const combinedDraft = buildCombinedDraft();
    if (!combinedDraft) return;
    setIsUsing(true);
    try {
      await onUseDraft(combinedDraft);
      onOpenChange(false);
    } finally {
      setIsUsing(false);
    }
  };

  const handleUseFullDraft = async (draft: NovelScriptDraft) => {
    setIsUsing(true);
    try {
      await onUseDraft(draft);
      onOpenChange(false);
    } finally {
      setIsUsing(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(88vh,820px)] w-[min(1180px,calc(100vw-2rem))] max-w-none flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b px-6 py-4">
          <DialogTitle className="flex items-center gap-2"><BookOpen className="h-5 w-5 text-primary" />小说转剧本</DialogTitle>
          <DialogDescription>导入小说后，AI 会依据当前剧本设置生成候选稿。选用后才会替换当前剧本。</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[360px_minmax(0,1fr)]">
          <div className="min-h-0 space-y-4 overflow-y-auto border-b p-6 md:border-b-0 md:border-r">
            <input ref={fileRef} type="file" accept=".txt,.md,text/plain,text/markdown" className="hidden" onChange={(event) => void handleFile(event.target.files?.[0])} />
            <div className="flex items-center justify-between">
              <div><Label>小说原文</Label><p className="mt-1 text-xs text-muted-foreground">支持 TXT、Markdown 或直接粘贴</p></div>
              <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}><FileUp />导入文件</Button>
            </div>
            <Input value={sourceName} onChange={(event) => setSourceName(event.target.value)} placeholder="作品名称" />
            <Textarea value={novel} onChange={(event) => setNovel(event.target.value)} placeholder="把小说正文粘贴到这里..." className="min-h-[250px] resize-none text-sm" />
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1"><Label className="text-xs">目标集数</Label><Select value={episodeCount} onValueChange={setEpisodeCount}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="auto">AI 自动规划</SelectItem>{[6, 12, 24, 36, 48].map((count) => <SelectItem key={count} value={String(count)}>{count} 集</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-1"><Label className="text-xs">候选份数</Label><Select value={variantCount} onValueChange={setVariantCount}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="1">1 份</SelectItem><SelectItem value="2">2 份</SelectItem><SelectItem value="3">3 份</SelectItem></SelectContent></Select></div>
            </div>
            <div className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
              当前设置：{language} · {targetDuration === 'auto' ? '自动时长' : targetDuration} · {styleId}
            </div>
            <Button className="w-full" onClick={() => void handleGenerate()} disabled={isGenerating || !novel.trim()}>{isGenerating ? <><Loader2 className="animate-spin" />生成中...</> : <><Wand2 />AI生成候选稿</>}</Button>
            {hasResumableDrafts && !isGenerating && <Button className="w-full" variant="outline" onClick={() => void handleGenerate(true)}><RefreshCw />继续未完成生成（{resumableDrafts.length} 份）</Button>}
            {progressMessage && <p className={`text-xs leading-5 ${/超时|失败/.test(progressMessage) ? 'text-destructive' : 'text-muted-foreground'}`}>{progressMessage}</p>}
          </div>

          <div className="flex min-h-0 flex-col bg-muted/10">
            <div className="flex items-center justify-between border-b px-6 py-3"><div><h3 className="text-sm font-medium">分集候选对比</h3><p className="text-xs text-muted-foreground">当前批次 {visibleDrafts.length} 份候选，同一集会并排展示</p></div>{isGenerating && <RefreshCw className="h-4 w-4 animate-spin text-primary" />}</div>
            <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[190px_minmax(0,1fr)]">
              <div className="min-h-0 overflow-y-auto border-b p-4 lg:border-b-0 lg:border-r">
                {episodeOptions.length === 0 ? (
                  <div className="py-12 text-center text-xs text-muted-foreground">生成后的分集会显示在这里</div>
                ) : (
                  <div className="space-y-2">
                    <div className="mb-2 text-xs font-medium text-muted-foreground">分集预览</div>
                    {episodeOptions.map((episode) => (
                      <button key={episode.index} type="button" onClick={() => setSelectedEpisodeIndex(episode.index)} className={`w-full rounded-md border p-3 text-left transition-colors ${episode.index === selectedEpisode?.index ? 'border-primary bg-primary/10' : 'bg-background hover:bg-accent'}`}>
                        <span className="line-clamp-2 text-sm font-medium">{episode.title}</span>
                        <span className="mt-1 block text-[11px] text-muted-foreground">{draftPreviews.filter(({ episodes }) => episodes.some((item) => item.index === episode.index)).length} 份候选</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="min-h-0 overflow-y-auto p-4 md:p-6">
                {selectedEpisode && candidatesForSelectedEpisode.length > 0 ? (
                  <>
                    <div className="mb-4 flex items-center justify-between gap-3">
                      <div>
                        <h3 className="font-medium">{selectedEpisode.title}</h3>
                        <p className="text-xs text-muted-foreground">同一集共 {candidatesForSelectedEpisode.length} 份候选，可并排比较</p>
                      </div>
                      {selectedDraft && <Button variant="ghost" size="icon" className="text-destructive" onClick={() => { onDeleteDraft(selectedDraft.id); setSelectedId(null); }} title="删除当前候选稿"><Trash2 /></Button>}
                    </div>
                    <div className="grid auto-cols-[minmax(300px,1fr)] grid-flow-col gap-4 overflow-x-auto pb-3">
                      {candidatesForSelectedEpisode.map(({ draft, candidateIndex, episode }) => (
                        <div key={`${draft.id}-${episode.index}`} className={`flex min-h-[520px] min-w-0 flex-col rounded-md border bg-background p-4 ${draft.id === selectedCandidateId ? 'border-primary ring-1 ring-primary/30' : ''}`}>
                          <button type="button" onClick={() => setSelectedId(draft.id)} className="mb-3 flex items-start justify-between gap-3 text-left">
                            <div><h4 className="text-sm font-medium">候选 {candidateIndex} · {draft.title}</h4><p className="mt-1 text-[11px] text-muted-foreground">已生成 {draft.episodeCount || 1} 集</p></div>
                            {draft.id === selectedCandidateId && <Check className="h-4 w-4 shrink-0 text-primary" />}
                          </button>
                          <pre className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap font-sans text-sm leading-7 text-foreground/90">{episode.content}</pre>
                          <Button className="mt-4 w-full" variant={draft.id === selectedCandidateId ? 'default' : 'outline'} onClick={() => handleChooseEpisodeCandidate(selectedEpisode.index, draft.id)} disabled={isUsing}>
                            {draft.id === selectedCandidateId ? <Check /> : null}选用本集候选 {candidateIndex}
                          </Button>
                          <Button className="mt-2 w-full" variant="secondary" onClick={() => void handleUseFullDraft(draft)} disabled={isUsing}>
                            <BookOpen />选用整份候选 {candidateIndex}
                          </Button>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="flex h-full items-center justify-center text-sm text-muted-foreground">请选择一集预览候选内容</div>
                )}
              </div>
            </div>
          </div>
        </div>
        <DialogFooter className="border-t px-6 py-4"><Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button><Button onClick={() => void handleUseCombined()} disabled={!selectedDraft || isUsing}>{isUsing ? <><Loader2 className="animate-spin" />正在导入...</> : <><Check />选用分集组合剧本</>}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
