// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

export const XGC_API_BASE = 'https://api.xiangongyun.com';
import { XGC_GPU_MODELS, normalizeXgcComfyUrl } from '../src/lib/render/xgc-types';
export { XGC_GPU_MODELS, normalizeXgcComfyUrl } from '../src/lib/render/xgc-types';

export type XgcAction = 'boot' | 'shutdown' | 'release_gpu' | 'destroy' | 'shutdown_destroy';

export interface XgcAccount {
  identity: string;
  balance: number | null;
  balanceLabel: string;
}

export interface XgcInstance {
  id: string;
  name: string;
  status: string;
  gpuModel: string | null;
  createdAt: string | null;
  webUrl: string | null;
}

export interface XgcDeployInput {
  gpuModel: string;
  gpuCount: number;
  dataCenterId: number;
  image: string;
  imageType: 'public' | 'community' | 'private';
  storage: boolean;
  storageMountPath: string;
  sshkey?: string;
  systemDiskExpand: boolean;
  systemDiskExpandSize: number;
  name: string;
}

export interface XgcDeployResult {
  instance: XgcInstance | null;
  providerStatus: string | null;
}

export interface XgcActionResult {
  instanceId: string;
  action: XgcAction;
  providerStatus: string | null;
}

export interface XgcComfyHealth {
  reachable: boolean;
  systemStats: boolean;
  objectInfo: boolean;
  message: string;
  baseUrl: string | null;
}

/** XGC expects one of the provider's full GPU model names. */
export function normalizeXgcGpuModel(value: string): string {
  const normalized = value.trim().replace(/\s+/g, ' ');
  const aliases: Record<string, string> = {
    '4090': XGC_GPU_MODELS[0],
    'RTX 4090': XGC_GPU_MODELS[0],
    'NVIDIA RTX 4090': XGC_GPU_MODELS[0],
    'GEFORCE RTX 4090': XGC_GPU_MODELS[0],
    'RTX 4090 D': XGC_GPU_MODELS[1],
    'RTX 4090 D 48G': XGC_GPU_MODELS[2],
    'RTX 4090 48G': XGC_GPU_MODELS[3],
  };
  return aliases[normalized.toUpperCase()] ?? normalized;
}

export type XgcErrorCode =
  | 'VALIDATION_FAILED'
  | 'PROVIDER_AUTH_FAILED'
  | 'PROVIDER_OPERATION_UNKNOWN'
  | 'PROVIDER_NETWORK_ERROR'
  | 'PROVIDER_RATE_LIMITED'
  | 'COMFYUI_UNREACHABLE'
  | 'INTERNAL';

export class XgcClientError extends Error {
  constructor(
    public readonly code: XgcErrorCode,
    message: string,
    public readonly retryable = false,
    public readonly unknownOutcome = false,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'XgcClientError';
  }
}

type JsonRecord = Record<string, any>;

function readValue(value: any, keys: string[]): any {
  const candidates = [value, value?.data].filter(Boolean);
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    for (const key of keys) {
      if (candidate[key] !== undefined && candidate[key] !== null && candidate[key] !== '') return candidate[key];
    }
  }
  return undefined;
}

function readString(value: any, keys: string[]): string | undefined {
  const result = readValue(value, keys);
  if (typeof result === 'string' && result.trim()) return result.trim();
  if (typeof result === 'number') return String(result);
  return undefined;
}

function readNumber(value: any, keys: string[]): number | undefined {
  const result = readValue(value, keys);
  const number = typeof result === 'number' ? result : Number(result);
  return Number.isFinite(number) ? number : undefined;
}

export function parseXgcAccount(whoami: any, balance: any): XgcAccount {
  const amount = readNumber(balance, ['balance', 'amount', 'available_balance']);
  return {
    identity: readString(whoami, ['name', 'username', 'user_name', 'nickname', 'email', 'id']) ?? '已连接账户',
    balance: amount ?? null,
    balanceLabel: amount === undefined ? '余额已获取' : `¥${amount.toFixed(2)}`,
  };
}

export function parseXgcInstance(value: any): XgcInstance | null {
  const id = readString(value, ['id', 'instance_id', 'instanceId', 'uuid']);
  if (!id) return null;
  return {
    id,
    name: readString(value, ['name', 'instance_name', 'instanceName']) ?? '未命名实例',
    status: readString(value, ['status', 'state', 'instance_status']) ?? 'unknown',
    gpuModel: readString(value, ['gpu_model', 'gpuModel', 'gpu_name']) ?? null,
    createdAt: readString(value, ['created_at', 'createdAt', 'create_time', 'created']) ?? null,
    webUrl: (() => {
      const webUrl = readString(value, ['web_url', 'webUrl', 'url', 'webui_url']);
      return webUrl ? normalizeXgcComfyUrl(webUrl) : null;
    })(),
  };
}

export function parseXgcInstances(payload: any): XgcInstance[] {
  const data = payload?.data ?? payload;
  const items = Array.isArray(data)
    ? data
    : data?.instances ?? data?.items ?? data?.list ?? [];
  return Array.isArray(items) ? items.map(parseXgcInstance).filter(Boolean) as XgcInstance[] : [];
}

function isApiError(payload: any): boolean {
  const code = payload?.code;
  return code !== undefined && code !== 0 && code !== 200 && code !== '0' && code !== '200';
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function ensureInstanceId(id: string): string {
  const value = id.trim();
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new XgcClientError('VALIDATION_FAILED', '实例 ID 格式不合法');
  }
  return value;
}

function ensureHttpsUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new XgcClientError('COMFYUI_UNREACHABLE', '仙宫云实例没有有效的 ComfyUI 入口');
  }
  if (url.protocol !== 'https:') {
    throw new XgcClientError('COMFYUI_UNREACHABLE', 'ComfyUI 入口必须使用 HTTPS');
  }
  return normalizeBaseUrl(url.toString());
}

export class XgcClient {
  constructor(private readonly tokenProvider: () => Promise<string | null>) {}

  private async request(path: string, init: RequestInit = {}): Promise<any> {
    const token = await this.tokenProvider();
    if (!token) throw new XgcClientError('PROVIDER_AUTH_FAILED', '请先连接仙宫云账户');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 45_000);
    try {
      const response = await fetch(`${XGC_API_BASE}${path}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          ...(init.headers ?? {}),
        },
        signal: controller.signal,
      });
      const text = await response.text();
      let payload: any = {};
      try { payload = text ? JSON.parse(text) : {}; } catch { payload = { message: text }; }
      if (!response.ok || isApiError(payload)) {
        const message = readString(payload, ['message', 'msg', 'error', 'detail', 'error_message']) ?? `云端请求失败（HTTP ${response.status}）`;
        const code: XgcErrorCode = response.status === 401 || response.status === 403
          ? 'PROVIDER_AUTH_FAILED'
          : response.status === 429 ? 'PROVIDER_RATE_LIMITED' : 'PROVIDER_NETWORK_ERROR';
        throw new XgcClientError(code, message, response.status >= 500 || response.status === 429, false, response.status);
      }
      return payload;
    } catch (error) {
      if (error instanceof XgcClientError) throw error;
      if (error instanceof Error && error.name === 'AbortError') {
        throw new XgcClientError('PROVIDER_OPERATION_UNKNOWN', '云端请求超时，结果未知，请刷新实例列表完成对账', false, true);
      }
      throw new XgcClientError('PROVIDER_OPERATION_UNKNOWN', '云端请求未得到确定结果，请刷新实例列表完成对账', false, true);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async connect(token: string): Promise<XgcAccount> {
    if (!token.trim()) throw new XgcClientError('VALIDATION_FAILED', '访问令牌不能为空');
    const [whoami, balance] = await Promise.all([
      this.requestWithToken(token, '/open/whoami'),
      this.requestWithToken(token, '/open/balance'),
    ]);
    return parseXgcAccount(whoami, balance);
  }

  private async requestWithToken(token: string, path: string): Promise<any> {
    const client = new XgcClient(async () => token);
    return client.request(path);
  }

  async listInstances(): Promise<XgcInstance[]> {
    return parseXgcInstances(await this.request('/open/instances'));
  }

  async getInstance(id: string): Promise<XgcInstance | null> {
    return parseXgcInstance(await this.request(`/open/instance/${ensureInstanceId(id)}`));
  }

  async deploy(input: XgcDeployInput): Promise<XgcDeployResult> {
    const gpuModel = normalizeXgcGpuModel(input.gpuModel);
    if (!(XGC_GPU_MODELS as readonly string[]).includes(gpuModel)) {
      throw new XgcClientError('VALIDATION_FAILED', `GPU 型号暂不支持：${gpuModel}。请选择仙宫云支持的四种 RTX 4090 型号之一`);
    }
    if (!gpuModel || !input.image.trim() || !['public', 'community', 'private'].includes(input.imageType) || !input.name.trim()) {
      throw new XgcClientError('VALIDATION_FAILED', 'GPU、镜像类型、镜像 ID 和实例名称均为必填项');
    }
    if (!Number.isInteger(input.gpuCount) || input.gpuCount < 1 || input.gpuCount > 8) {
      throw new XgcClientError('VALIDATION_FAILED', 'GPU 数量必须在 1 到 8 之间');
    }
    if (!Number.isInteger(input.dataCenterId) || input.dataCenterId <= 0) {
      throw new XgcClientError('VALIDATION_FAILED', '数据中心 ID 必须为正整数');
    }
    const payload = await this.request('/open/instance/deploy', {
      method: 'POST',
      body: JSON.stringify({
        gpu_model: gpuModel, gpu_count: input.gpuCount, data_center_id: input.dataCenterId,
        image: input.image.trim(), image_type: input.imageType.trim(), storage: input.storage,
        storage_mount_path: input.storageMountPath.trim(), sshkey: input.sshkey?.trim() || undefined,
        system_disk_expand: input.systemDiskExpand, system_disk_expand_size: input.systemDiskExpandSize,
        name: input.name.trim(),
      }),
    });
    return { instance: parseXgcInstance(payload), providerStatus: readString(payload, ['status', 'state']) ?? null };
  }

  async action(id: string, action: XgcAction, options: { gpuModel?: string; gpuCount?: number } = {}): Promise<XgcActionResult> {
    const instanceId = ensureInstanceId(id);
    const paths: Record<XgcAction, string> = {
      boot: '/open/instance/boot', shutdown: '/open/instance/shutdown', release_gpu: '/open/instance/shutdown_release_gpu',
      destroy: '/open/instance/destroy', shutdown_destroy: '/open/instance/shutdown_destroy',
    };
    const body = action === 'boot'
      ? { id: instanceId, gpu_model: options.gpuModel ? normalizeXgcGpuModel(options.gpuModel) : undefined, gpu_count: options.gpuCount ?? 1 }
      : { id: instanceId };
    if (action === 'boot') {
      const gpuCount = body.gpu_count as number;
      if (!Number.isInteger(gpuCount) || gpuCount < 1 || gpuCount > 8) {
        throw new XgcClientError('VALIDATION_FAILED', 'GPU 数量必须在 1 到 8 之间');
      }
    }
    const payload = await this.request(paths[action], { method: 'POST', body: JSON.stringify(body) });
    return { instanceId, action, providerStatus: readString(payload, ['status', 'state']) ?? null };
  }

  async checkComfy(instanceId: string): Promise<XgcComfyHealth> {
    const instance = await this.getInstance(instanceId);
    const baseUrl = instance?.webUrl ? ensureHttpsUrl(instance.webUrl) : null;
    if (!baseUrl) throw new XgcClientError('COMFYUI_UNREACHABLE', '该实例尚未提供 ComfyUI Web 入口，请稍后刷新');
    const [systemStats, objectInfo] = await Promise.all([
      this.checkUrl(baseUrl, '/system_stats'), this.checkUrl(baseUrl, '/object_info'),
    ]);
    return {
      reachable: systemStats || objectInfo, systemStats, objectInfo, baseUrl,
      message: systemStats && objectInfo ? 'ComfyUI 已响应系统与节点信息' : systemStats || objectInfo ? 'ComfyUI 入口可访问，但仍在加载部分能力' : 'ComfyUI 入口暂不可访问，请等待镜像启动完成后刷新',
    };
  }

  private async checkUrl(baseUrl: string, path: string): Promise<boolean> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(`${baseUrl}${path}`, { signal: controller.signal });
      return response.ok;
    } catch { return false; } finally { clearTimeout(timeoutId); }
  }
}
