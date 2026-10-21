// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — 生成配置页
 *
 * H3 云端服务（h3_video 功能绑定）配置 + 默认生成参数 +
 * 提示词改写模型/图床状态检查。与全局设置体系共用数据。
 */

import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, KeyRound, Loader2, Plus, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { useAPIConfigStore } from "@/stores/api-config-store";
import { useMediaPanelStore } from "@/stores/media-panel-store";
import { useH3Store, H3_OMNI_RESOLUTIONS, H3_FRAMES_RESOLUTIONS, H3_LIMITS, defaultContinuityConfig, type H3Mode, type H3ContinuityConfig } from "@/stores/h3-store";
import { parseApiKeys } from "@/lib/api-key-manager";
import { getFeatureConfig } from "@/lib/ai/feature-router";
import { isImageHostConfigured } from "@/lib/image-host";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ApiKeyEditorDialog } from "@/components/api-manager/ApiKeyEditorDialog";
import { H3_WORKFLOWS } from "@/lib/h3/h3-api";

const AUTODL_BASE_URL = "https://autodl.art";

function Section({ title, icon, children, extra }: { title: string; icon: ReactNode; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="rounded-lg border bg-card p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {icon}
          <h3 className="text-xs font-semibold">{title}</h3>
        </div>
        {extra}
      </div>
      {children}
    </div>
  );
}

export function H3ConfigPage() {
  const providers = useAPIConfigStore((s) => s.providers);
  const h3Binding = useAPIConfigStore((s) => s.featureBindings.h3_video);
  const setFeatureBindings = useAPIConfigStore((s) => s.setFeatureBindings);
  const updateProvider = useAPIConfigStore((s) => s.updateProvider);
  const addProvider = useAPIConfigStore((s) => s.addProvider);
  const { setActiveTab } = useMediaPanelStore();

  const config = useH3Store((s) => {
    const pid = s.activeProjectId;
    return pid ? s.projects[pid]?.config : undefined;
  });
  const updateConfig = useH3Store((s) => s.updateConfig);

  const [selectedProviderId, setSelectedProviderId] = useState<string>("");
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [keyDialogOpen, setKeyDialogOpen] = useState(false);
  const [adding, setAdding] = useState(false);

  // 当前生效的绑定（与 h3-api 的解析一致：每次渲染时解析，随绑定/供应商变化自动更新）
  const boundConfig = getFeatureConfig('h3_video');

  // 解析绑定字符串 providerId:model
  const parsedBinding = useMemo(() => {
    const binding = h3Binding?.[0];
    if (!binding) return null;
    const idx = binding.indexOf(':');
    if (idx <= 0) return null;
    const provider = providers.find((p) => p.id === binding.slice(0, idx));
    return { providerId: binding.slice(0, idx), model: binding.slice(idx + 1), provider };
  }, [h3Binding, providers]);

  const selectedProvider = providers.find((p) => p.id === (selectedProviderId || parsedBinding?.providerId));
  const modelOptions = selectedProvider?.model || [];
  /** API Key 编辑对话框的目标供应商：优先当前选中（含刚添加的模板），否则已绑定的 */
  const keyDialogProvider = selectedProvider || parsedBinding?.provider;

  const handleAddAutodlProvider = () => {
    setAdding(true);
    try {
      const provider = addProvider({
        platform: 'autodl',
        name: 'AutoDL 海螺H3',
        baseUrl: AUTODL_BASE_URL,
        apiKey: '',
        model: [H3_WORKFLOWS.frames, H3_WORKFLOWS.omni],
        capabilities: ['video_generation'],
      });
      setSelectedProviderId(provider.id);
      toast.success('已添加 AutoDL 供应商模板，请点击「编辑 API Key」填入密钥');
    } catch (e: any) {
      toast.error(`添加失败: ${e?.message || e}`);
    } finally {
      setAdding(false);
    }
  };

  const handleBind = () => {
    const providerId = selectedProviderId || parsedBinding?.providerId;
    const model = selectedModel || parsedBinding?.model;
    if (!providerId || !model) {
      toast.error('请选择供应商和模型（工作流）');
      return;
    }
    const provider = providers.find((p) => p.id === providerId);
    if (!provider) return;
    if (!provider.model.includes(model)) {
      toast.error(`供应商模型列表中没有「${model}」，请在设置中先添加该工作流名`);
      return;
    }
    if (parseApiKeys(provider.apiKey).length === 0) {
      toast.error('该供应商还没有配置 API Key');
      return;
    }
    setFeatureBindings('h3_video', [`${providerId}:${model}`]);
    toast.success(`已绑定 ${provider.name} · ${model}`);
  };

  const effectiveConfig = config || { defaultMode: 'frames' as H3Mode, defaultDuration: 5, defaultResolution: '768p竖', defaultSeed: null, continuity: defaultContinuityConfig() };
  const resolutions = effectiveConfig.defaultMode === 'frames' ? H3_FRAMES_RESOLUTIONS : H3_OMNI_RESOLUTIONS;
  /** 全能参考默认时长 >10s 时走 _15s 工作流（提示用） */
  const omni15Default = effectiveConfig.defaultMode === 'omni' && (effectiveConfig.defaultDuration ?? 5) > 10;
  const durationRange = effectiveConfig.defaultMode === 'frames' ? H3_LIMITS.framesDuration : H3_LIMITS.omniDuration;

  /** 连续性开关统一入口：保留未改动项，只更新指定的子项 */
  const patchContinuity = (updates: Partial<H3ContinuityConfig>) => {
    updateConfig({ continuity: { ...(effectiveConfig.continuity || defaultContinuityConfig()), ...updates } });
  };

  const rewriteModelConfig = getFeatureConfig('script_analysis');
  const imageHostOk = isImageHostConfigured();

  return (
    <div className="p-4 max-w-3xl mx-auto space-y-4">
      {/* 服务绑定 */}
      <Section
        title="H3 视频生成服务"
        icon={<Settings2 className="h-3.5 w-3.5 text-primary" />}
        extra={
          <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => setActiveTab('settings')}>
            <ExternalLink className="h-3 w-3 mr-1" />全局设置
          </Button>
        }
      >
        {boundConfig && parsedBinding?.provider ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs">
              <CheckCircle2 className="h-3.5 w-3.5 text-green-500" />
              <span className="font-medium">{parsedBinding.provider.name}</span>
              <Badge variant="outline" className="text-[10px] h-4">{parsedBinding.model}</Badge>
              <span className="text-muted-foreground">{parsedBinding.provider.baseUrl}</span>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
              <span>
                API Key: {parseApiKeys(parsedBinding.provider.apiKey).length > 0
                  ? `${parseApiKeys(parsedBinding.provider.apiKey).length} 个已配置`
                  : '未配置'}
              </span>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setKeyDialogOpen(true)}>
                <KeyRound className="h-3 w-3 mr-1" />编辑 API Key
              </Button>
              <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => { setSelectedProviderId(''); setSelectedModel(''); }}>
                重新绑定
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-start gap-2 text-xs text-muted-foreground">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500 mt-0.5 shrink-0" />
              <span>尚未绑定 H3 视频生成服务。一键添加 AutoDL 模板（{AUTODL_BASE_URL}）后，在「编辑 API Key」填入
                <a href="https://autodl.art/large-model/tokens" target="_blank" rel="noreferrer" className="text-primary hover:underline"> ComfyUI 令牌</a>
                （裸 Token，不带 Bearer 前缀）；baseUrl 只填域名根，工作流 ID 需与
                <a href="https://autodl.art/docs/comfyui_api/" target="_blank" rel="noreferrer" className="text-primary hover:underline"> AutoDL ComfyUI API 文档</a>
                中你账号上的工作流一致。</span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">供应商</Label>
                <Select value={selectedProviderId || parsedBinding?.providerId || ''} onValueChange={(v) => { setSelectedProviderId(v); setSelectedModel(''); }}>
                  <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="选择供应商" /></SelectTrigger>
                  <SelectContent>
                    {providers.map((p) => (
                      <SelectItem key={p.id} value={p.id} className="text-xs">{p.name}（{p.baseUrl}）</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">工作流（模型）</Label>
                <Select value={selectedModel || parsedBinding?.model || ''} onValueChange={setSelectedModel}>
                  <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="选择工作流" /></SelectTrigger>
                  <SelectContent>
                    {modelOptions.map((m) => (
                      <SelectItem key={m} value={m} className="text-xs">{m}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" className="h-7 text-xs" disabled={!selectedProviderId && !parsedBinding} onClick={handleBind}>
                绑定服务
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                disabled={!selectedProviderId && !parsedBinding}
                onClick={() => setKeyDialogOpen(true)}
              >
                <KeyRound className="h-3 w-3 mr-1" />编辑 API Key
              </Button>
              <Button size="sm" variant="outline" className="h-7 text-xs" disabled={adding} onClick={handleAddAutodlProvider}>
                {adding ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Plus className="h-3 w-3 mr-1" />}
                一键添加 AutoDL 供应商
              </Button>
            </div>
          </div>
        )}
      </Section>

      {/* 默认生成参数 */}
      <Section title="默认生成参数" icon={<Settings2 className="h-3.5 w-3.5 text-primary" />}>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="space-y-1.5">
            <Label className="text-xs">默认模式</Label>
            <Select value={effectiveConfig.defaultMode} onValueChange={(v) => {
              const mode = v as H3Mode;
              const range = mode === 'frames' ? { min: 1, max: 15 } : { min: 1, max: 10 };
              const list = mode === 'frames' ? H3_FRAMES_RESOLUTIONS : H3_OMNI_RESOLUTIONS;
              updateConfig({
                defaultMode: mode,
                defaultDuration: Math.min(Math.max(effectiveConfig.defaultDuration, range.min), range.max),
                defaultResolution: (list as readonly string[]).includes(effectiveConfig.defaultResolution) ? effectiveConfig.defaultResolution : list[1],
              });
            }}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="frames" className="text-xs">首尾帧</SelectItem>
                <SelectItem value="omni" className="text-xs">全能参考</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">默认时长（{durationRange.min}-{durationRange.max}s）</Label>
            <Input
              type="number"
              min={durationRange.min}
              max={durationRange.max}
              className="h-8 text-xs"
              value={effectiveConfig.defaultDuration}
              onChange={(e) => {
                const v = Math.min(Math.max(parseInt(e.target.value) || durationRange.min, durationRange.min), durationRange.max);
                updateConfig({ defaultDuration: v });
              }}
            />
            {omni15Default && (
              <p className="text-[9px] text-muted-foreground/70">默认超过 10s 将使用 minimax_h3_image_audio_to_video_v2_15s</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">默认分辨率</Label>
            <Select value={effectiveConfig.defaultResolution} onValueChange={(v) => updateConfig({ defaultResolution: v })}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                {resolutions.map((r) => (
                  <SelectItem key={r} value={r} className="text-xs">{r}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">默认 Seed（选填）</Label>
            <Input
              type="number"
              className="h-8 text-xs"
              placeholder="随机"
              value={effectiveConfig.defaultSeed ?? ''}
              onChange={(e) => {
                const raw = e.target.value.trim();
                updateConfig({ defaultSeed: raw === '' ? null : parseInt(raw) });
              }}
            />
          </div>
        </div>
        <p className="text-[10px] text-muted-foreground">
          以上仅为新建/导入镜头的初始默认值，修改不会改变已创建的镜头；每个镜头可在工作台卡片上单独切换模式，
          在编辑抽屉中单独调整时长/分辨率/Seed。首尾帧模式时长 1-15s、分辨率最高 768p；全能参考模式按时长自动路由：
          ≤10s 用基础工作流（支持 1:1），11-15s 用 15s 工作流 minimax_h3_image_audio_to_video_v2_15s（仅 竖/横）。
          参考音频/视频最多 3 个（MP3/WAV/MP4/FLAC，MP4 即上一镜视频续拍）。
        </p>
      </Section>

      {/* 跨镜连续性 */}
      <Section title="跨镜连续性" icon={<Settings2 className="h-3.5 w-3.5 text-primary" />}>
        <div className="space-y-2.5">
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div className="space-y-0.5">
              <div className="text-xs font-medium">共享 Seed</div>
              <p className="text-[10px] text-muted-foreground">批量生成时所有镜头使用同一随机 seed，稳定整体影调（单镜头生成不受影响）</p>
            </div>
            <Switch checked={effectiveConfig.continuity?.shareSeed !== false} onCheckedChange={(v) => patchContinuity({ shareSeed: v })} />
          </label>
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div className="space-y-0.5">
              <div className="text-xs font-medium">链式改写</div>
              <p className="text-[10px] text-muted-foreground">改写时自动带上上一镜尾帧状态与全局连续性锚，跨镜动作/角色外观/说话人编号保持一致（先提取全局锚再串行改写）</p>
            </div>
            <Switch checked={effectiveConfig.continuity?.chainRewrite !== false} onCheckedChange={(v) => patchContinuity({ chainRewrite: v })} />
          </label>
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div className="space-y-0.5">
              <div className="text-xs font-medium">参考图带上一镜尾帧</div>
              <p className="text-[10px] text-muted-foreground">自动补齐/导入全能参考素材时，把前一镜尾帧作为承接锚点（prev-frame）排在参考图最前</p>
            </div>
            <Switch checked={effectiveConfig.continuity?.includePrevFrame !== false} onCheckedChange={(v) => patchContinuity({ includePrevFrame: v })} />
          </label>
        </div>
      </Section>

      {/* 提示词改写模型 */}
      <Section title="提示词改写模型" icon={<Settings2 className="h-3.5 w-3.5 text-primary" />}>
        {rewriteModelConfig ? (
          <div className="flex items-center gap-2 text-xs">
            <CheckCircle2 className="h-3.5 w-3.5 text-green-500" />
            <span className="font-medium">{rewriteModelConfig.provider.name}</span>
            <Badge variant="outline" className="text-[10px] h-4">{rewriteModelConfig.model}</Badge>
            <span className="text-muted-foreground">使用全局「剧本分析」功能绑定</span>
          </div>
        ) : (
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
              提示词二次生成需要一个文本模型（全局「剧本分析」绑定）
            </div>
            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setActiveTab('settings')}>
              去设置
            </Button>
          </div>
        )}
      </Section>

      {/* 图床状态（可选：图片素材默认内联 base64，无需图床） */}
      <Section title="素材上传（可选）" icon={<Settings2 className="h-3.5 w-3.5 text-primary" />}>
        {imageHostOk ? (
          <div className="flex items-center gap-2 text-xs">
            <CheckCircle2 className="h-3.5 w-3.5 text-green-500" />
            已配置图床。参考音频/视频优先上传图床，图片素材默认内联 base64。
          </div>
        ) : (
          <div className="flex items-start gap-2 text-xs text-muted-foreground">
            <AlertTriangle className="h-3.5 w-3.5 text-muted-foreground mt-0.5 shrink-0" />
            <span>
              未配置图床也可正常生成：首尾帧/参考图会就地转成 base64 内联提交（云端工作流两种入参都支持），
              参考音频/视频同样会回退 base64。图床仅作为音频/视频的优先上传通道。
            </span>
          </div>
        )}
      </Section>

      {/* API Key 编辑：支持「选中未绑定供应商时先填 Key」，也支持绑定后改 Key */}
      {keyDialogProvider && (
        <ApiKeyEditorDialog
          open={keyDialogOpen}
          onOpenChange={setKeyDialogOpen}
          apiKeys={keyDialogProvider.apiKey}
          providerName={keyDialogProvider.name}
          onSave={(apiKeys) => {
            updateProvider({ ...keyDialogProvider, apiKey: apiKeys });
            toast.success('API Key 已保存');
            setKeyDialogOpen(false);
          }}
        />
      )}
    </div>
  );
}
