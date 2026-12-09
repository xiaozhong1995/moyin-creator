import { RotateCcw, SlidersHorizontal, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  PLANNING_PRESET_LABELS,
  type PlanningPromptLanguagePreference,
  type PlanningSpeedPreset,
} from '@/lib/story-planning/profile';
import { useStoryPlanningStore } from '@/stores/story-planning-store';

export function PlanningProfileDialog() {
  const profile = useStoryPlanningStore(state => state.profile);
  const setProfile = useStoryPlanningStore(state => state.setProfile);
  const resetProfile = useStoryPlanningStore(state => state.resetProfile);

  const presetMeta = PLANNING_PRESET_LABELS[profile.preset] || PLANNING_PRESET_LABELS.balanced;

  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          className="inline-flex h-7 items-center gap-1 rounded border px-2 text-xs hover:bg-muted"
          title="调整分镜规划速度档位、并发数、两段式开关、语言与导演指令"
        >
          <Zap className="h-3.5 w-3.5 text-amber-500" />
          <span>{presetMeta.label}·{profile.concurrency}并发{profile.twoStage ? '·两段' : ''}</span>
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-lg gap-4 p-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <SlidersHorizontal className="h-4 w-4" />
            分镜规划策略（提速与可控配置）
          </DialogTitle>
          <DialogDescription>
            所有创作写作规则统一读取「技能管理」中的模板，不再被后台硬编码覆盖；这里可自由切换速度、并发与两段式确认。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          {/* 速度档位 */}
          <div className="space-y-1.5">
            <label className="font-medium text-foreground">速度 / 质量档位</label>
            <div className="grid grid-cols-3 gap-2">
              {(['fast', 'balanced', 'thorough'] as PlanningSpeedPreset[]).map(preset => {
                const info = PLANNING_PRESET_LABELS[preset];
                const active = profile.preset === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setProfile({ preset })}
                    className={`rounded border p-2 text-left transition-colors ${
                      active
                        ? 'border-primary bg-primary/10 text-foreground'
                        : 'border-border hover:bg-muted/60 text-muted-foreground'
                    }`}
                  >
                    <div className="font-semibold text-foreground">{info.label}</div>
                    <div className="mt-1 leading-snug text-[11px]">{info.description}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 并发数与提示词语言 */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="font-medium text-foreground">并发路数（多 Key 自动轮询）</label>
              <Select
                value={String(profile.concurrency)}
                onValueChange={v => setProfile({ concurrency: Number(v) })}
              >
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">1 路（串行，限流严时用）</SelectItem>
                  <SelectItem value="2">2 路并发</SelectItem>
                  <SelectItem value="3">3 路并发</SelectItem>
                  <SelectItem value="4">4 路并发（推荐）</SelectItem>
                  <SelectItem value="6">6 路并发（多 Key 极速）</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="font-medium text-foreground">提示词生成语言</label>
              <Select
                value={profile.promptLanguage}
                onValueChange={v => setProfile({ promptLanguage: v as PlanningPromptLanguagePreference })}
              >
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">跟随项目语言设置</SelectItem>
                  <SelectItem value="zh">仅中文（省 50% 耗时）</SelectItem>
                  <SelectItem value="en">仅英文（省 50% 耗时）</SelectItem>
                  <SelectItem value="zh+en">中英双语</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* 两段式开关 */}
          <label className="flex cursor-pointer items-start gap-2 rounded border p-2.5 hover:bg-muted/40">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={profile.twoStage}
              onChange={e => setProfile({ twoStage: e.target.checked })}
            />
            <div>
              <div className="font-medium text-foreground">开启两段式规划（先审分镜表，再写提示词）</div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                先用 ~20–40 秒快速生成整集分镜骨架并在预览窗确认；可随时单场重拆，满意后再一键并发扩写提示词。
              </div>
            </div>
          </label>

          {/* 导演指令 */}
          <div className="space-y-1.5">
            <label className="font-medium text-foreground">本次导演特别指令（可选，最高优先级注入）</label>
            <Textarea
              value={profile.directorNote}
              onChange={e => setProfile({ directorNote: e.target.value })}
              placeholder="例如：本集偏打戏，单镜控制在 4–6 秒，多用低角度特写和快切，不要冗余环境空镜。"
              className="min-h-[68px] text-xs"
            />
          </div>
        </div>

        <DialogFooter className="flex items-center justify-between sm:justify-between">
          <Button type="button" variant="ghost" size="sm" onClick={resetProfile}>
            <RotateCcw className="mr-1 h-3.5 w-3.5" />
            恢复默认
          </Button>
          <span className="text-[11px] text-muted-foreground">设置自动保存并立即生效</span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
