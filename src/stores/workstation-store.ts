// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { fileStorage } from '@/lib/indexed-db-storage';
import type { XgcAction, XgcAccount, XgcActionResult, XgcComfyHealth, XgcDeployInput, XgcInstance } from '@/lib/render/xgc-types';

export type WorkstationStatus = 'unprovisioned' | 'unknown' | 'deploying' | 'booting' | 'checking' | 'ready' | 'running' | 'stopped' | 'releasing_gpu' | 'destroyed' | 'error';
export type IdleAction = 'none' | 'release_gpu' | 'destroy';

interface WorkstationState {
  account: XgcAccount | null;
  instance: XgcInstance | null;
  instances: XgcInstance[];
  health: XgcComfyHealth | null;
  status: WorkstationStatus;
  busy: boolean;
  idleAction: IdleAction;
  idleMinutes: 10 | 30 | 60;
  lastActivityAt: number;
}

interface WorkstationActions {
  restore: () => Promise<void>;
  connect: (token: string) => Promise<void>;
  disconnect: () => Promise<void>;
  refresh: (preferredId?: string) => Promise<XgcInstance | null>;
  selectInstance: (id: string) => void;
  deploy: (input: XgcDeployInput) => Promise<void>;
  action: (action: XgcAction, options?: { gpuModel?: string; gpuCount?: number }) => Promise<XgcActionResult | undefined>;
  checkComfy: () => Promise<XgcComfyHealth | null>;
  markActivity: () => void;
  setIdlePolicy: (action: IdleAction, minutes: 10 | 30 | 60) => void;
  clearStaleState: () => void;
}

function api() {
  if (typeof window === 'undefined' || !window.renderAPI) throw new Error('仙宫云功能仅在桌面版可用');
  return window.renderAPI;
}

function getError(result: { error?: { message?: string } }, fallback: string): Error {
  return new Error(result.error?.message || fallback);
}

export function statusFromProvider(status?: string): WorkstationStatus {
  const value = (status || '').toLowerCase();
  if (/destroy|release|unprovision/.test(value)) return 'destroyed';
  if (/running|active|ready|online|started/.test(value)) return 'running';
  if (/stop|shutdown|stopped|off/.test(value)) return 'stopped';
  if (/boot|start|deploy|creating|provision/.test(value)) return 'booting';
  if (/error|fail/.test(value)) return 'error';
  return 'unknown';
}

export const useWorkstationStore = create<WorkstationState & WorkstationActions>()(
  persist(
    (set, get) => ({
      account: null,
      instance: null,
      instances: [],
      health: null,
      status: 'unprovisioned',
      busy: false,
      idleAction: 'none',
      idleMinutes: 30,
      lastActivityAt: Date.now(),

      async restore() {
        try {
          const result = await api().xgcGetAccount();
          if (!result.success || !result.data) return;
          set({ account: result.data });
          await get().refresh();
        } catch {
          set({ account: null, health: null, status: get().instance ? 'unknown' : 'unprovisioned' });
        }
      },

      async connect(token) {
        set({ busy: true });
        try {
          const result = await api().xgcConnect(token);
          if (!result.success || !result.data) throw getError(result, '仙宫云连接失败');
          set({ account: result.data, lastActivityAt: Date.now() });
          await get().refresh();
        } finally { set({ busy: false }); }
      },

      async disconnect() {
        set({ busy: true });
        try {
          const result = await api().xgcDisconnect();
          if (!result.success) throw getError(result, '断开仙宫云失败');
          set({ account: null, health: null, status: get().instance ? 'unknown' : 'unprovisioned' });
        } finally { set({ busy: false }); }
      },

      async refresh(preferredId) {
        const result = await api().xgcListInstances();
        if (!result.success || !result.data) throw getError(result, '刷新仙宫云实例失败');
        const currentId = preferredId ?? get().instance?.id;
        const instance = (currentId ? result.data.find((item) => item.id === currentId) : undefined)
          ?? result.data.find((item) => item.name.toLowerCase().startsWith('aniflow-'))
          ?? null;
        set({ instances: result.data, instance, health: instance?.id === get().instance?.id ? get().health : null, status: instance ? statusFromProvider(instance.status) : 'unprovisioned', lastActivityAt: Date.now() });
        return instance;
      },

      selectInstance(id) {
        const instance = get().instances.find((item) => item.id === id);
        if (!instance) return;
        set({
          instance,
          health: instance.id === get().instance?.id ? get().health : null,
          status: statusFromProvider(instance.status),
          lastActivityAt: Date.now(),
        });
      },

      async deploy(input) {
        set({ busy: true, status: 'deploying', lastActivityAt: Date.now() });
        try {
          const result = await api().xgcDeploy(input);
          if (!result.success) throw getError(result, '仙宫云部署失败');
          const instance = await get().refresh(result.data?.instance?.id);
          set({ status: instance ? statusFromProvider(instance.status) : 'unknown' });
        } catch (error) {
          set({ status: error instanceof Error && error.message.includes('未知') ? 'unknown' : 'error' });
          throw error;
        } finally { set({ busy: false }); }
      },

      async action(action, options) {
        const instance = get().instance;
        if (!instance) throw new Error('请先选择仙宫云实例');
        set({ busy: true, status: action === 'release_gpu' ? 'releasing_gpu' : action === 'boot' ? 'booting' : get().status, lastActivityAt: Date.now() });
        try {
          const result = await api().xgcInstanceAction({ id: instance.id, action, ...options });
          if (!result.success) throw getError(result, '仙宫云实例操作失败');
          await get().refresh(instance.id);
          return result.data;
        } catch (error) {
          set({ status: error instanceof Error && error.message.includes('未知') ? 'unknown' : 'error' });
          throw error;
        } finally { set({ busy: false }); }
      },

      async checkComfy() {
        const instance = get().instance;
        if (!instance) throw new Error('请先选择仙宫云实例');
        set({ busy: true, status: 'checking', lastActivityAt: Date.now() });
        try {
          const result = await api().xgcCheckComfy(instance.id);
          if (!result.success || !result.data) throw getError(result, 'ComfyUI 健康检查失败');
          set({ health: result.data, status: result.data.reachable ? 'ready' : 'checking' });
          return result.data;
        } finally { set({ busy: false }); }
      },

      markActivity() { set({ lastActivityAt: Date.now() }); },
      setIdlePolicy(action, minutes) { set({ idleAction: action, idleMinutes: minutes }); },
      clearStaleState() { set({ account: null, instance: null, instances: [], health: null, status: 'unprovisioned' }); },
    }),
    { name: 'moyin-workstation-state', storage: createJSONStorage(() => fileStorage), partialize: (state) => ({ account: state.account, instance: state.instance, instances: state.instances, health: state.health, status: state.status, idleAction: state.idleAction, idleMinutes: state.idleMinutes, lastActivityAt: state.lastActivityAt }) },
  ),
);

export function getWorkstationStatusLabel(status: WorkstationStatus): string {
  return { unprovisioned: '未配置', unknown: '待对账', deploying: '部署中', booting: '启动中', checking: '检查中', ready: '就绪', running: '运行中', stopped: '已停止', releasing_gpu: '释放 GPU 中', destroyed: '已销毁', error: '错误' }[status];
}
