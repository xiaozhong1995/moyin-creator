// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * MONOFORM 白模预演 — 模态框
 *
 * 集成 monoform-previs-studio 白模编辑器：
 * - iframe 加载本地静态服务承载的 monoform（嵌入模式 ?embedded=1&shotId=xxx）
 * - 每个 H3 分镜一个独立白模工程槽位（localStorage key 按 shotId 隔离）
 * - 监听 postMessage：
 *   - monoform:ready     → 编辑器已就绪
 *   - monoform:export:mp4 → 用户导出 MP4 → 自动写入当前分镜 refAudios（video 类型），
 *     作为全能参考模式的视频参考（续拍/动作连续性）传入 H3 生成
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Film, Loader2, Maximize, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useH3Store, H3_LIMITS, type H3RefAsset, type H3Shot } from "@/stores/h3-store";

interface PrevisStudioModalProps {
  shot: H3Shot;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 归一化 shotId 为安全文件路径段（localStorage key 用） */
function safeKeyPart(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

export function PrevisStudioModal({ shot, open, onOpenChange }: PrevisStudioModalProps) {
  const updateShot = useH3Store((s) => s.updateShot);
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [receivedInfo, setReceivedInfo] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const lastShotRef = useRef(shot);

  // 避免依赖 shot 对象引用抖动：仅记录最后一次完整 shot（更新时同步）
  useEffect(() => {
    lastShotRef.current = shot;
  }, [shot]);

  // 打开时获取 monoform 静态服务基址
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadError(null);
    setEditorReady(false);
    setReceivedInfo(null);
    if (!window.monoformStudio?.getBaseUrl) {
      setLoadError("当前环境未提供 monoform 白模预演服务（window.monoformStudio 缺失）");
      return;
    }
    window.monoformStudio
      .getBaseUrl()
      .then((url) => {
        if (cancelled) return;
        if (!url) {
          setLoadError("monoform 白模预演资源不可用（resources/monoform 缺失）");
          return;
        }
        setBaseUrl(url);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const iframeSrc = useMemo(() => {
    if (!baseUrl) return "";
    const url = new URL(baseUrl);
    url.searchParams.set("embedded", "1");
    url.searchParams.set("shotId", safeKeyPart(shot.id));
    url.searchParams.set("origin", window.location.origin);
    return url.toString();
  }, [baseUrl, shot.id]);

  /** 处理来自 monoform iframe 的 postMessage */
  const handleMessage = useCallback(
    (event: MessageEvent) => {
      const data = event.data as { source?: string; type?: string; payload?: unknown } | null;
      if (!data || data.source !== "monoform-previs") return;

      if (data.type === "monoform:ready") {
        setEditorReady(true);
        return;
      }

      if (data.type === "monoform:export:mp4") {
        const payload = data.payload as {
          blob?: Blob;
          fileName?: string;
          width?: number;
          height?: number;
          fps?: number;
          durationSeconds?: number;
          shotId?: string;
          projectName?: string;
        } | null;
        const blob = payload?.blob;
        if (!blob || !(blob instanceof Blob)) {
          toast.error("白模导出回传失败：未收到有效的 MP4 数据");
          return;
        }
        // 写入当前分镜 refAudios（video 类型，≤3 个；超出则替换最后一条）
        const current = lastShotRef.current;
        const id = `ref_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        // 白模预演视频的动作语义：优先取分镜原始提示词（白模里摆的动作正是该分镜要拍的内容），
        // 保证 H3 提示词改写时模型能理解 <Video N> 参考里演了什么，而不是只看到分辨率/帧率元数据。
        const actionSource = (current.sourcePrompt || current.h3Prompt || current.name || "").trim();
        const actionSummary = actionSource.length > 220 ? `${actionSource.slice(0, 217)}…` : actionSource;
        const asset: H3RefAsset = {
          id,
          kind: "video",
          dataUrl: URL.createObjectURL(blob),
          httpUrl: null,
          fileName: payload.fileName || `白模预演-${current.name}.mp4`,
          mimeType: blob.type || "video/mp4",
          duration: payload.durationSeconds,
          description:
            `本镜白模预演视频（灰模/无纹理，仅动作·运镜·构图参考；非角色外观参考，非上一镜输出）。预演内容：${actionSummary}` +
            `（${payload.width ?? "-"}×${payload.height ?? "-"} @ ${payload.fps ?? "-"}fps，${current.name}）`,
          // 视频不参与 refImages 的 prev-frame 承接逻辑，role 留空避免误标
        };
        updateShot(current.id, {
          refAudios: [...current.refAudios.filter((a) => a.kind === "video"), asset].slice(-H3_LIMITS.maxRefAudios),
        });
        setReceivedInfo(`已接收白模视频：${payload.fileName || "previs.mp4"}`);
        setReceiving(true);
        toast.success("白模预演视频已写入本分镜的视频参考（全能参考模式将作为动作/运镜参考传入）");
      }
    },
    [updateShot]
  );

  useEffect(() => {
    if (!open) return;
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [open, handleMessage]);

  // 关闭时复位状态
  const handleOpenChange = useCallback(
    (next: boolean) => {
      onOpenChange(next);
      if (!next) {
        setBaseUrl(null);
        setLoadError(null);
        setEditorReady(false);
        setReceiving(false);
        setReceivedInfo(null);
      }
    },
    [onOpenChange]
  );

  const reloadIframe = useCallback(() => {
    setEditorReady(false);
    setLoadError(null);
    setReceivedInfo(null);
    // 通过 key 变化强制重挂载 iframe
    setIframeKey((k) => k + 1);
  }, []);
  const [iframeKey, setIframeKey] = useState(0);

  const usedKey = `${safeKeyPart(shot.id)}-${iframeKey}`;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-[92vw] h-[88vh] p-0 gap-0 flex flex-col overflow-hidden">
        <DialogHeader className="px-4 py-3 border-b flex-row items-center justify-between shrink-0 space-y-0">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-primary" />
            <DialogTitle className="text-sm">白模预演 · {shot.name}</DialogTitle>
            <DialogDescription className="sr-only">
              用 MONOFORM 白模编辑器为本分镜制作白模动画，导出 MP4 后自动作为视频参考传入 H3 全能参考模式。
            </DialogDescription>
            {receiving && (
              <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-600 text-[10px] px-2 py-0.5">
                <Film className="h-3 w-3" /> 已回传视频参考
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" onClick={reloadIframe}>
              <RefreshCw className="h-3 w-3 mr-1" /> 重载
            </Button>
            <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={() => handleOpenChange(false)}>
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </DialogHeader>

        <div className="relative flex-1 min-h-0">
          {loadError ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center px-6">
              <p className="text-sm text-destructive">{loadError}</p>
              <p className="text-xs text-muted-foreground max-w-md">
                白模预演依赖应用内置的 monoform 资源（resources/monoform）。开发模式需先构建 monoform 产物并复制到该目录。
              </p>
            </div>
          ) : !baseUrl ? (
            <div className="absolute inset-0 flex items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              <span className="ml-2 text-xs text-muted-foreground">正在启动白模预演服务…</span>
            </div>
          ) : (
            <>
              <iframe
                key={usedKey}
                ref={iframeRef}
                src={iframeSrc}
                className="absolute inset-0 w-full h-full border-0 bg-black"
                title="MONOFORM 白模预演"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                allow="clipboard-write; web-share"
              />
              {!editorReady && (
                <div className="absolute inset-0 flex items-center justify-center bg-background/60 backdrop-blur-[1px]">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  <span className="ml-2 text-xs text-muted-foreground">白模编辑器加载中…</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-4 py-2 border-t bg-muted/30 text-[10px] text-muted-foreground flex items-center justify-between shrink-0">
          <span>
            在编辑器中搭建场景/人物/镜头并制作关键帧，点击「导出 MP4」：产物会自动写入本分镜的视频参考（&lt;Video N&gt; 通道），
            同时本地下载一份。每个分镜的白模工程独立保存（自动恢复）。
          </span>
          <span className="hidden md:inline-flex items-center gap-1 whitespace-nowrap">
            {receivedInfo ? (
              <span className="text-emerald-600">{receivedInfo}</span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <Maximize className="h-3 w-3" /> 建议全屏使用
              </span>
            )}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
