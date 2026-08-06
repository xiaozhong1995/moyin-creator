// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Render router — T07
 * Selects and delegates to the correct backend adapter.
 */

import type { RenderBackend } from '@/lib/render/types';
import type { RenderBackendAdapter } from './providers/provider-adapter';
import { ComfyUIAdapter } from './providers/comfyui-adapter';
import { ComfyUIImageAdapter } from './providers/comfyui-image-adapter';
import { ProviderVideoAdapter } from './providers/provider-api-adapter';

const adapters: Partial<Record<RenderBackend, RenderBackendAdapter>> = {
  comfyui: new ComfyUIAdapter(),
  comfyui_image: new ComfyUIImageAdapter(),
  provider_api: new ProviderVideoAdapter(),
};

export function getAdapter(backend: RenderBackend): RenderBackendAdapter {
  const adapter = adapters[backend];
  if (!adapter) {
    throw new Error(`No adapter registered for backend: ${backend}`);
  }
  return adapter;
}

export function registerAdapter(backend: RenderBackend, adapter: RenderBackendAdapter): void {
  adapters[backend] = adapter;
}
