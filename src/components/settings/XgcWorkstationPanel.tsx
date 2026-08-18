// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, Cloud, Loader2, Power, RefreshCw, Server, ShieldCheck, Trash2, Wifi } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { useWorkstationStore, getWorkstationStatusLabel, statusFromProvider, type IdleAction } from '@/stores/workstation-store';
import type { XgcAction, XgcDeployInput } from '@/lib/render/xgc-types';
import { XGC_GPU_MODELS, XGC_IMAGE_TYPES } from '@/lib/render/xgc-types';

const actionLabels: Record<XgcAction, string> = {
  boot: '启动 GPU',
  shutdown: '停止实例',
  release_gpu: '释放 GPU',
  destroy: '销毁实例',
  shutdown_destroy: '停止并销毁',
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function XgcWorkstationPanel() {
  const {
    account, instance, instances, health, status, busy, idleAction, idleMinutes,
    restore, connect, disconnect, refresh, selectInstance, deploy, action, checkComfy, setIdlePolicy,
  } = useWorkstationStore();
  const [token, setToken] = useState('');
  const [showDeploy, setShowDeploy] = useState(false);
  const [deployInput, setDeployInput] = useState<XgcDeployInput>({
    gpuModel: 'NVIDIA GeForce RTX 4090', gpuCount: 1, dataCenterId: 1, image: '', imageType: 'private',
    storage: false, storageMountPath: '/workspace', sshkey: '',
    systemDiskExpand: false, systemDiskExpandSize: 0, name: 'moyin-comfyui',
  });
  const isDesktop = typeof window !== 'undefined' && Boolean(window.renderAPI);
  const canBoot = Boolean(instance && ['stopped', 'unknown', 'error'].includes(status));
  const canStop = Boolean(instance && ['running', 'ready', 'booting', 'checking'].includes(status));
  const canRelease = Boolean(instance && ['running', 'ready', 'stopped', 'unknown'].includes(status));
  const canDestroy = Boolean(instance && !['destroyed', 'unprovisioned'].includes(status));

  useEffect(() => {
    if (isDesktop) void restore();
  }, [isDesktop, restore]);

  const selectedInstance = useMemo(() => instance ? instances.find((item) => item.id === instance.id) ?? instance : null, [instance, instances]);

  const instanceBadgeVariant = (instanceStatus: string) => {
    const mappedStatus = statusFromProvider(instanceStatus);
    return mappedStatus === 'ready' || mappedStatus === 'running'
      ? 'default'
      : mappedStatus === 'error' ? 'destructive' : 'outline';
  };

  const run = async (operation: () => Promise<unknown>, success: string) => {
    try { await operation(); toast.success(success); } catch (error) { toast.error(errorMessage(error)); }
  };

  const connectAccount = () => run(async () => {
    await connect(token);
    setToken('');
  }, '仙宫云账户已连接');

  const doAction = (next: XgcAction) => {
    const destructive = next === 'destroy' || next === 'shutdown_destroy' || next === 'release_gpu';
    if (destructive && !window.confirm(`确认${actionLabels[next]}？此操作可能影响云端资源和费用。`)) return;
    void run(() => action(next, { gpuModel: deployInput.gpuModel || undefined, gpuCount: deployInput.gpuCount }), `${actionLabels[next]}请求已发送`);
  };

  const submitDeploy = () => void run(async () => {
    await deploy(deployInput);
    setShowDeploy(false);
  }, '部署请求已发送，请刷新实例状态');

  if (!isDesktop) {
    return <div className="border border-dashed p-4 text-sm text-muted-foreground">仙宫云工作站管理仅在桌面版可用。</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="flex items-center gap-2 text-lg font-bold"><Cloud className="h-5 w-5" />仙宫云工作站</h3>
          <p className="mt-1 text-sm text-muted-foreground">管理 GPU 实例，并将就绪实例的 ComfyUI 入口用于渲染。</p>
        </div>
        <Badge variant={account ? 'default' : 'outline'}>{account ? '已连接' : '未连接'}</Badge>
      </div>

      {!account ? (
        <div className="space-y-3 border bg-card p-4">
          <div className="flex items-center gap-2 text-sm font-medium"><ShieldCheck className="h-4 w-4 text-primary" />连接账户</div>
          <Label htmlFor="xgc-token">访问令牌</Label>
          <div className="flex gap-2"><Input id="xgc-token" type="password" value={token} onChange={(event) => setToken(event.target.value)} placeholder="输入仙宫云 Token" /><Button onClick={connectAccount} disabled={busy || !token.trim()}>{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Wifi className="mr-2 h-4 w-4" />}连接</Button></div>
          <p className="text-xs text-muted-foreground">令牌由桌面主进程加密保存，不进入项目数据。</p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-4 border bg-card p-4 text-sm"><span className="font-medium">账户：{account.identity}</span><span className="text-muted-foreground">余额：{account.balanceLabel}</span><Button size="sm" variant="outline" onClick={() => void run(() => refresh(), '实例列表已刷新')} disabled={busy}><RefreshCw className="mr-2 h-4 w-4" />刷新实例</Button><Button size="sm" variant="ghost" onClick={() => void run(() => disconnect(), '已断开仙宫云')} disabled={busy}>断开</Button></div>

          <div className="border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2 text-sm font-medium"><Server className="h-4 w-4" />实例列表（{instances.length}）</div><span className="text-xs text-muted-foreground">点击实例查看详情并执行操作</span></div>
            {instances.length > 0 ? <div className="mt-4 space-y-2">{instances.map((item) => {
              const itemStatus = statusFromProvider(item.status);
              const isSelected = item.id === selectedInstance?.id;
              return <button key={item.id} type="button" aria-pressed={isSelected} onClick={() => selectInstance(item.id)} disabled={busy} className={`w-full border p-3 text-left transition-colors ${isSelected ? 'border-primary bg-primary/5' : 'hover:bg-accent/40'}`}>
                <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{item.name}</span><div className="flex items-center gap-2"><Badge variant={instanceBadgeVariant(item.status)}>{getWorkstationStatusLabel(itemStatus)}</Badge>{isSelected && <span className="text-xs text-primary">当前</span>}</div></div>
                <div className="mt-2 grid gap-1 text-xs text-muted-foreground sm:grid-cols-2"><span>GPU：{item.gpuModel || '未返回'}</span><span className="font-mono">ID：{item.id}</span><span className="sm:col-span-2 break-all">入口：{item.webUrl || '等待云端提供'}</span></div>
              </button>;
            })}</div> : <p className="mt-4 text-sm text-muted-foreground">暂无实例。</p>}
          </div>

          <div className="border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2 text-sm font-medium"><Server className="h-4 w-4" />当前实例</div><Badge variant={status === 'ready' || status === 'running' ? 'default' : status === 'error' ? 'destructive' : 'outline'}>{getWorkstationStatusLabel(status)}</Badge></div>
            {selectedInstance ? <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2"><div><span className="text-muted-foreground">名称：</span>{selectedInstance.name}</div><div><span className="text-muted-foreground">GPU：</span>{selectedInstance.gpuModel || '未返回'}</div><div><span className="text-muted-foreground">实例 ID：</span><span className="font-mono text-xs">{selectedInstance.id}</span></div><div><span className="text-muted-foreground">入口：</span>{selectedInstance.webUrl || '等待云端提供'}</div></div> : <p className="mt-4 text-sm text-muted-foreground">暂无绑定实例。</p>}
            <Separator className="my-4" />
            <div className="flex flex-wrap gap-2"><Button size="sm" onClick={() => void run(() => checkComfy(), 'ComfyUI 健康检查完成')} disabled={busy || !selectedInstance}><CheckCircle2 className="mr-2 h-4 w-4" />检查 ComfyUI</Button>{canBoot && <Button size="sm" variant="outline" onClick={() => doAction('boot')} disabled={busy}><Power className="mr-2 h-4 w-4" />启动 GPU</Button>}{canStop && <Button size="sm" variant="outline" onClick={() => doAction('shutdown')} disabled={busy}>停止实例</Button>}{canRelease && <Button size="sm" variant="outline" onClick={() => doAction('release_gpu')} disabled={busy}>释放 GPU</Button>}{canDestroy && <Button size="sm" variant="destructive" onClick={() => doAction('destroy')} disabled={busy}><Trash2 className="mr-2 h-4 w-4" />销毁</Button>}</div>
            {health && <div className="mt-3 text-xs text-muted-foreground">{health.message}{health.baseUrl ? ` · ${health.baseUrl}` : ''}</div>}
          </div>

          <div className="border bg-card p-4"><div className="flex items-center justify-between gap-3"><div><h4 className="text-sm font-medium">部署新实例</h4><p className="mt-1 text-xs text-muted-foreground">需要仙宫云中已准备好的 ComfyUI 镜像。</p></div><Button size="sm" variant="outline" onClick={() => setShowDeploy((value) => !value)}>{showDeploy ? '收起' : '展开'}</Button></div>{showDeploy && <div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="space-y-1 text-xs"><span>GPU 型号</span><select className="flex h-10 w-full rounded-md border bg-accent/50 px-3 text-sm" value={deployInput.gpuModel} onChange={(event) => setDeployInput({ ...deployInput, gpuModel: event.target.value })}>{XGC_GPU_MODELS.map((model) => <option key={model} value={model}>{model}</option>)}</select><span className="text-muted-foreground">仅支持仙宫云当前提供的四种 RTX 4090 型号</span></label><label className="space-y-1 text-xs"><span>GPU 数量</span><Input type="number" min={1} max={8} value={deployInput.gpuCount} onChange={(event) => setDeployInput({ ...deployInput, gpuCount: Number(event.target.value) })} /></label><label className="space-y-1 text-xs"><span>数据中心 ID</span><Input type="number" min={1} value={deployInput.dataCenterId} onChange={(event) => setDeployInput({ ...deployInput, dataCenterId: Number(event.target.value) })} /></label><label className="space-y-1 text-xs"><span>实例名称</span><Input value={deployInput.name} onChange={(event) => setDeployInput({ ...deployInput, name: event.target.value })} /></label><label className="space-y-1 text-xs"><span>镜像 ID</span><Input value={deployInput.image} onChange={(event) => setDeployInput({ ...deployInput, image: event.target.value })} /></label><label className="space-y-1 text-xs"><span>镜像类型</span><select className="flex h-10 w-full rounded-md border bg-accent/50 px-3 text-sm" value={deployInput.imageType} onChange={(event) => setDeployInput({ ...deployInput, imageType: event.target.value as XgcDeployInput['imageType'] })}>{XGC_IMAGE_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}</select></label><label className="space-y-1 text-xs sm:col-span-2"><span>云存储挂载目录</span><Input value={deployInput.storageMountPath} onChange={(event) => setDeployInput({ ...deployInput, storageMountPath: event.target.value })} /></label><div className="sm:col-span-2"><Button onClick={submitDeploy} disabled={busy || !deployInput.gpuModel || !deployInput.image || !deployInput.name}><Cloud className="mr-2 h-4 w-4" />提交部署</Button></div></div>}</div>

          <div className="border bg-card p-4"><h4 className="text-sm font-medium">空闲策略</h4><div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="space-y-1 text-xs"><span>空闲后动作</span><select className="flex h-10 w-full rounded-md border bg-accent/50 px-3 text-sm" value={idleAction} onChange={(event) => setIdlePolicy(event.target.value as IdleAction, idleMinutes)}><option value="none">不自动操作</option><option value="release_gpu">释放 GPU，保留磁盘</option><option value="destroy">销毁实例</option></select></label><label className="space-y-1 text-xs"><span>空闲时长</span><select className="flex h-10 w-full rounded-md border bg-accent/50 px-3 text-sm" value={idleMinutes} onChange={(event) => setIdlePolicy(idleAction, Number(event.target.value) as 10 | 30 | 60)}><option value={10}>10 分钟</option><option value={30}>30 分钟</option><option value={60}>60 分钟</option></select></label></div></div>
        </>
      )}
    </div>
  );
}
