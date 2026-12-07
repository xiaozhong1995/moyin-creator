// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * CalibrationPipelineDialog — 剧本「一键校准流水线」
 *
 * 将原本需要手工依次点击的 4 个校准步骤串联为可勾选的一键执行流：
 * 1. 二次检查（标题与基础结构补全）
 * 2. AI 场景校准（环境描述、光影与氛围深化）
 * 3. AI 分镜校准（首帧/尾帧/视频三层提示词生成）
 * 4. AI 角色校准（角色外貌与 6 层身份锚点深化）
 */

import { useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Circle,
  Loader2,
  Play,
  Sparkles,
  Square,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type CalibrationStepKey = "secondPass" | "scenes" | "shots" | "characters";
export type StepRunState = "idle" | "running" | "done" | "skipped" | "error";

export interface CalibrationPipelineDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasScript: boolean;
  hasProjectBackground: boolean;
  episodeIndicesWithShots: number[];
  onRunSecondPass?: () => Promise<void>;
  onRunSceneCalibration?: () => Promise<void>;
  onRunShotCalibration?: (episodeIndex: number) => Promise<void>;
  onRunCharacterCalibration?: () => Promise<void>;
  onGoNextStep?: () => void;
}

const STEP_META: Array<{
  key: CalibrationStepKey;
  order: string;
  title: string;
  desc: string;
}> = [
  {
    key: "secondPass",
    order: "01",
    title: "二次检查",
    desc: "校验剧集标题、场次结构与缺失元数据",
  },
  {
    key: "scenes",
    order: "02",
    title: "AI 场景校准",
    desc: "深化场景环境描述、建筑风格、光影与色彩基调",
  },
  {
    key: "shots",
    order: "03",
    title: "AI 分镜校准",
    desc: "为分镜生成专业首帧、尾帧与视频三层提示词",
  },
  {
    key: "characters",
    order: "04",
    title: "AI 角色校准",
    desc: "补全角色外貌、服装与 6 层身份一致性锚点",
  },
];

export function CalibrationPipelineDialog({
  open,
  onOpenChange,
  hasScript,
  hasProjectBackground,
  episodeIndicesWithShots,
  onRunSecondPass,
  onRunSceneCalibration,
  onRunShotCalibration,
  onRunCharacterCalibration,
  onGoNextStep,
}: CalibrationPipelineDialogProps) {
  const [selected, setSelected] = useState<Record<CalibrationStepKey, boolean>>({
    secondPass: true,
    scenes: true,
    shots: true,
    characters: true,
  });
  const [states, setStates] = useState<Record<CalibrationStepKey, StepRunState>>({
    secondPass: "idle",
    scenes: "idle",
    shots: "idle",
    characters: "idle",
  });
  const [errors, setErrors] = useState<Partial<Record<CalibrationStepKey, string>>>({});
  const [isRunning, setIsRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const cancelRef = useRef(false);

  const toggleStep = (key: CalibrationStepKey) => {
    if (isRunning) return;
    setSelected((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleStop = () => {
    cancelRef.current = true;
    toast.info("将在当前步骤完成后停止后续校准");
  };

  const handleStart = async () => {
    if (!hasScript || isRunning) return;
    cancelRef.current = false;
    setIsRunning(true);
    setFinished(false);
    setErrors({});
    setStates({
      secondPass: selected.secondPass ? "idle" : "skipped",
      scenes: selected.scenes ? "idle" : "skipped",
      shots: selected.shots ? "idle" : "skipped",
      characters: selected.characters ? "idle" : "skipped",
    });

    const runOne = async (key: CalibrationStepKey, fn: () => Promise<void>) => {
      if (!selected[key] || cancelRef.current) {
        setStates((prev) => ({ ...prev, [key]: "skipped" }));
        return;
      }
      setStates((prev) => ({ ...prev, [key]: "running" }));
      try {
        await fn();
        setStates((prev) => ({ ...prev, [key]: "done" }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setStates((prev) => ({ ...prev, [key]: "error" }));
        setErrors((prev) => ({ ...prev, [key]: msg }));
      }
    };

    try {
      await runOne("secondPass", async () => {
        if (onRunSecondPass) await onRunSecondPass();
      });

      await runOne("scenes", async () => {
        if (onRunSceneCalibration && hasProjectBackground) {
          await onRunSceneCalibration();
        }
      });

      await runOne("shots", async () => {
        if (onRunShotCalibration && episodeIndicesWithShots.length > 0) {
          for (const epIndex of episodeIndicesWithShots) {
            if (cancelRef.current) break;
            await onRunShotCalibration(epIndex);
          }
        }
      });

      await runOne("characters", async () => {
        if (onRunCharacterCalibration) {
          await onRunCharacterCalibration();
        }
      });

      if (!cancelRef.current) {
        setFinished(true);
        toast.success("一键校准流水线执行完毕！");
      }
    } finally {
      setIsRunning(false);
    }
  };

  const renderStateIcon = (state: StepRunState) => {
    switch (state) {
      case "running":
        return <Loader2 className="h-4 w-4 text-primary animate-spin shrink-0" />;
      case "done":
        return <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />;
      case "error":
        return <XCircle className="h-4 w-4 text-destructive shrink-0" />;
      default:
        return <Circle className="h-3.5 w-3.5 text-muted-foreground/40 shrink-0" />;
    }
  };

  const anySelected = Object.values(selected).some(Boolean);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!isRunning) onOpenChange(v); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Sparkles className="h-4 w-4 text-primary" />
            一键校准流水线
          </DialogTitle>
          <DialogDescription className="text-xs">
            按最佳实践顺序自动串行执行各项 AI 校准，无需手动来回点击多个按钮。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 py-2">
          {STEP_META.map((step) => {
            const state = states[step.key];
            const disabledReason =
              step.key === "scenes" && !hasProjectBackground
                ? "（需先导入剧本背景）"
                : step.key === "shots" && episodeIndicesWithShots.length === 0
                  ? "（当前暂无已生成分镜）"
                  : null;
            return (
              <div
                key={step.key}
                onClick={() => toggleStep(step.key)}
                className={cn(
                  "flex items-start gap-3 rounded-lg border p-3 transition-colors cursor-pointer",
                  state === "running" && "border-primary bg-primary/5",
                  state === "done" && "border-emerald-500/40 bg-emerald-500/5",
                  state === "error" && "border-destructive/40 bg-destructive/5",
                  state === "idle" && "hover:bg-muted/40"
                )}
              >
                <Checkbox
                  checked={selected[step.key]}
                  disabled={isRunning}
                  onCheckedChange={() => toggleStep(step.key)}
                  className="mt-0.5"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-mono text-muted-foreground">{step.order}</span>
                    <span className="text-xs font-medium text-foreground">{step.title}</span>
                    {disabledReason && (
                      <span className="text-[10px] text-muted-foreground">{disabledReason}</span>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-0.5">{step.desc}</p>
                  {errors[step.key] && (
                    <p className="text-[11px] text-destructive mt-1">{errors[step.key]}</p>
                  )}
                </div>
                <div className="pt-0.5">{renderStateIcon(state)}</div>
              </div>
            );
          })}
        </div>

        <DialogFooter className="flex items-center justify-between gap-2 sm:justify-between">
          <div className="text-[11px] text-muted-foreground">
            {episodeIndicesWithShots.length > 0
              ? `将覆盖 ${episodeIndicesWithShots.length} 个已生成分镜的剧集`
              : "提示：若尚未拆分分镜，分镜校准步骤将自动跳过"}
          </div>
          <div className="flex items-center gap-2">
            {isRunning ? (
              <Button size="sm" variant="destructive" onClick={handleStop} className="gap-1.5">
                <Square className="h-3.5 w-3.5" />
                停止后续步骤
              </Button>
            ) : finished && onGoNextStep ? (
              <>
                <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
                  留在本页
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    onOpenChange(false);
                    onGoNextStep();
                  }}
                  className="gap-1.5"
                >
                  下一步：生成角色/场景
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
                  取消
                </Button>
                <Button
                  size="sm"
                  disabled={!hasScript || !anySelected}
                  onClick={handleStart}
                  className="gap-1.5"
                >
                  <Play className="h-3.5 w-3.5" />
                  开始一键校准
                </Button>
              </>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
