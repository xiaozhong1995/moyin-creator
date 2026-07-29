// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Workflow template store — T03
 * Manages builtin and user-imported ComfyUI workflow templates.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { nanoid } from 'nanoid';
import type { WorkflowTemplate } from '@/lib/render/workflow-template';
import { validateWorkflowTemplate, parseAniflowBindingJson, capabilitiesFromBinding } from '@/lib/render/workflow-template';

// ─────────────────────────────────────────────
// Builtin template manifest (loaded from /public/workflows)
// ─────────────────────────────────────────────

export interface WorkflowManifestEntry {
  id: string;
  name: string;
  version: string;
  /** Path to the API JSON relative to /public/workflows */
  workflowFile: string;
  /** Path to the binding JSON relative to /public/workflows */
  bindingFile?: string;
  licenseStatus: WorkflowTemplate['licenseStatus'];
  sourceFile: string;
}

/** Builtin templates sourced from AniFlow (license pending confirmation) */
export const BUILTIN_WORKFLOW_MANIFEST: WorkflowManifestEntry[] = [
  {
    id: 'ltx23-main-only',
    name: 'LTX-2.3 仅主图',
    version: '1.0.0',
    workflowFile: 'ltx23-aniflow-shot-canvas-only-main-image.json',
    bindingFile: 'ltx23-aniflow-shot-binding.json',
    licenseStatus: 'pending',
    sourceFile: 'ltx23-aniflow-shot-canvas-only-main-image.json',
  },
  {
    id: 'ltx23-first-main',
    name: 'LTX-2.3 首帧+主图',
    version: '1.0.0',
    workflowFile: 'ltx23-aniflow-shot-canvas-first-main.json',
    bindingFile: 'ltx23-aniflow-shot-binding.json',
    licenseStatus: 'pending',
    sourceFile: 'ltx23-aniflow-shot-canvas-first-main.json',
  },
  {
    id: 'ltx23-first-last-main',
    name: 'LTX-2.3 首帧+尾帧+主图',
    version: '1.0.0',
    workflowFile: 'ltx23-aniflow-shot-canvas-first-last-main.json',
    bindingFile: 'ltx23-aniflow-shot-binding.json',
    licenseStatus: 'pending',
    sourceFile: 'ltx23-aniflow-shot-canvas-first-last-main.json',
  },
  {
    id: 'ltx23-first-last-main-scene',
    name: 'LTX-2.3 首帧+尾帧+主图+场景参考',
    version: '1.0.0',
    workflowFile: 'ltx23-aniflow-shot-canvas-first-last-main-scene.json',
    bindingFile: 'ltx23-aniflow-shot-binding.json',
    licenseStatus: 'pending',
    sourceFile: 'ltx23-aniflow-shot-canvas-first-last-main-scene.json',
  },
];

// ─────────────────────────────────────────────
// Store state
// ─────────────────────────────────────────────

interface WorkflowStoreState {
  /** All loaded templates (builtin + imported) */
  templates: Record<string, WorkflowTemplate>;
  /** True after builtin templates have been loaded */
  builtinsLoaded: boolean;

  getTemplate: (id: string) => WorkflowTemplate | undefined;
  /** All templates, including those with a pending/restricted license — for management UI only. */
  getAllTemplates: () => WorkflowTemplate[];
  /** Templates cleared for actual render submission (confirmed MIT license only). */
  getEnabledTemplates: () => WorkflowTemplate[];
  addImportedTemplate: (
    name: string,
    workflowJson: Record<string, unknown>,
    bindingJson?: Record<string, unknown>,
  ) => WorkflowTemplate;
  removeTemplate: (id: string) => void;
  markBuiltinsLoaded: (templates: WorkflowTemplate[]) => void;
}

export const useWorkflowStore = create<WorkflowStoreState>()(
  persist(
    (set, get) => ({
      templates: {},
      builtinsLoaded: false,

      getTemplate(id) {
        return get().templates[id];
      },

      getAllTemplates() {
        return Object.values(get().templates);
      },

      getEnabledTemplates() {
        return Object.values(get().templates).filter((t) => t.licenseStatus === 'mit');
      },

      addImportedTemplate(name, workflowJson, bindingJson) {
        const id = nanoid();
        const now = Date.now();
        const binding = bindingJson
          ? parseAniflowBindingJson(bindingJson as Parameters<typeof parseAniflowBindingJson>[0])
          : {};
        const capabilities = capabilitiesFromBinding(binding);
        const template: WorkflowTemplate = {
          id,
          name,
          version: '1.0.0',
          workflowJson,
          binding,
          capabilities,
          source: 'imported',
          licenseStatus: 'pending',
          createdAt: now,
          updatedAt: now,
        };
        set((s) => ({ templates: { ...s.templates, [id]: template } }));
        return template;
      },

      removeTemplate(id) {
        set((s) => {
          const next = { ...s.templates };
          delete next[id];
          return { templates: next };
        });
      },

      markBuiltinsLoaded(templates) {
        const map: Record<string, WorkflowTemplate> = {};
        for (const t of templates) map[t.id] = t;
        set((s) => ({
          builtinsLoaded: true,
          // Builtin templates take precedence over stale persisted copies
          templates: { ...s.templates, ...map },
        }));
      },
    }),
    {
      name: 'moyin-workflow-store',
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        // Only persist user-imported templates; builtins are re-loaded from disk
        templates: Object.fromEntries(
          Object.entries(s.templates).filter(([, t]) => t.source === 'imported'),
        ),
      }),
    },
  ),
);

// ─────────────────────────────────────────────
// Loader helper (call once at startup)
// ─────────────────────────────────────────────

/**
 * Fetches builtin workflow JSON files from /public/workflows and registers
 * them in the store. Skips entries whose workflowFile cannot be fetched.
 * Call this once during app initialization.
 */
export async function loadBuiltinWorkflows(): Promise<void> {
  const store = useWorkflowStore.getState();
  if (store.builtinsLoaded) return;

  const bindingCache: Record<string, Record<string, unknown>> = {};

  async function fetchJson(path: string): Promise<Record<string, unknown> | null> {
    try {
      const res = await fetch(`/workflows/${path}`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  const loaded: WorkflowTemplate[] = [];
  const now = Date.now();

  for (const entry of BUILTIN_WORKFLOW_MANIFEST) {
    const workflowJson = await fetchJson(entry.workflowFile);
    if (!workflowJson) continue;

    let bindingJson: Record<string, unknown> | undefined;
    if (entry.bindingFile) {
      bindingCache[entry.bindingFile] ??= (await fetchJson(entry.bindingFile)) ?? {};
      bindingJson = bindingCache[entry.bindingFile];
    }

    const binding = bindingJson
      ? parseAniflowBindingJson(bindingJson as Parameters<typeof parseAniflowBindingJson>[0])
      : {};
    const capabilities = capabilitiesFromBinding(binding);

    const template: WorkflowTemplate = {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      workflowJson,
      binding,
      capabilities,
      source: 'builtin',
      sourceFile: entry.sourceFile,
      licenseStatus: entry.licenseStatus,
      createdAt: now,
      updatedAt: now,
    };

    const validation = validateWorkflowTemplate(template);
    if (!validation.valid) {
      console.warn(`[workflow] Builtin template "${entry.id}" has validation errors:`, validation.errors);
    }

    loaded.push(template);
  }

  store.markBuiltinsLoaded(loaded);
}
