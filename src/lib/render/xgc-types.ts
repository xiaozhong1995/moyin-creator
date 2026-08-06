// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

export type XgcAction = 'boot' | 'shutdown' | 'release_gpu' | 'destroy' | 'shutdown_destroy';

export const XGC_GPU_MODELS = [
  'NVIDIA GeForce RTX 4090',
  'NVIDIA GeForce RTX 4090 D',
  'NVIDIA GeForce RTX 4090 D 48G',
  'NVIDIA GeForce RTX 4090 48G',
] as const;

export const XGC_IMAGE_TYPES = ['public', 'community', 'private'] as const;
export type XgcImageType = typeof XGC_IMAGE_TYPES[number];

export const XGC_COMFYUI_PORT = 8188;

/** XGPU web URLs encode the exposed container port in the hostname suffix. */
export function normalizeXgcComfyUrl(value: string): string {
  const input = value.trim();
  if (!input) return input;

  try {
    const url = new URL(input);
    if (!/\.container\.x-gpu\.com$/i.test(url.hostname)) return input;
    url.hostname = url.hostname.replace(/-80(?=\.container\.x-gpu\.com$)/i, `-${XGC_COMFYUI_PORT}`);
    return url.toString().replace(/\/$/, '') || input;
  } catch {
    return input;
  }
}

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
  imageType: XgcImageType;
  storage: boolean;
  storageMountPath: string;
  sshkey?: string;
  systemDiskExpand: boolean;
  systemDiskExpandSize: number;
  name: string;
}

export interface XgcComfyHealth {
  reachable: boolean;
  systemStats: boolean;
  objectInfo: boolean;
  message: string;
  baseUrl: string | null;
}

export interface XgcActionResult {
  instanceId: string;
  action: XgcAction;
  providerStatus: string | null;
}

export interface XgcApiError {
  code: string;
  message: string;
  retryable: boolean;
  unknownOutcome: boolean;
  httpStatus?: number;
}
