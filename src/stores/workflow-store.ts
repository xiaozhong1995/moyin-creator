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
import type { WorkflowBindingMetadata, WorkflowTemplate } from '@/lib/render/workflow-template';
import { validateWorkflowTemplate, parseAniflowBindingJson, capabilitiesFromBinding } from '@/lib/render/workflow-template';
import { convertComfyCanvasToApi, inferComfyApiBindingWithMetadata, isComfyApiWorkflow, isComfyCanvasWorkflow } from '@/lib/render/comfy-workflow-converter';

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

/** Default render workflow: image-to-video with a first-frame image and prompt. */
export const DEFAULT_WORKFLOW_ID = 'ltx23-aniflow-shot-canvas-only-first';

const CANVAS_WORKFLOW_FILES = [
  'ltx23-aniflow-shot-canvas.json',
  'ltx23-aniflow-shot-canvas-only-main-image.json',
  'ltx23-aniflow-shot-canvas-only-first.json',
  'ltx23-aniflow-shot-canvas-only-last.json',
  'ltx23-aniflow-shot-canvas-only-first-last.json',
  'ltx23-aniflow-shot-canvas-first-main.json',
  'ltx23-aniflow-shot-canvas-last-main.json',
  'ltx23-aniflow-shot-canvas-first-last-main.json',
  'ltx23-aniflow-shot-canvas-main-scene.json',
  'ltx23-aniflow-shot-canvas-first-last-main-scene.json',
  'ltx23-aniflow-shot-canvas-first-main-position.json',
  'ltx23-aniflow-shot-canvas-first-last-position.json',
  'ltx23-aniflow-shot-canvas-first-last-main-position.json',
  'ltx23-aniflow-shot-canvas-ltx-union-control.json',
  'ltx23-aniflow-shot-canvas-two-guide.json',
].map((workflowFile): WorkflowManifestEntry => ({
  id: workflowFile.replace(/\.json$/, ''),
  name: ({
    'ltx23-aniflow-shot-canvas.json': 'LTX-2.3 多图参考',
    'ltx23-aniflow-shot-canvas-only-main-image.json': 'LTX-2.3 主图',
    'ltx23-aniflow-shot-canvas-only-first.json': 'LTX-2.3 首帧',
    'ltx23-aniflow-shot-canvas-only-last.json': 'LTX-2.3 尾帧',
    'ltx23-aniflow-shot-canvas-only-first-last.json': 'LTX-2.3 首帧 + 尾帧',
    'ltx23-aniflow-shot-canvas-first-main.json': 'LTX-2.3 首帧 + 主图',
    'ltx23-aniflow-shot-canvas-last-main.json': 'LTX-2.3 尾帧 + 主图',
    'ltx23-aniflow-shot-canvas-first-last-main.json': 'LTX-2.3 首帧 + 尾帧 + 主图',
    'ltx23-aniflow-shot-canvas-main-scene.json': 'LTX-2.3 主图 + 场景参考',
    'ltx23-aniflow-shot-canvas-first-last-main-scene.json': 'LTX-2.3 首帧 + 尾帧 + 主图 + 场景参考',
    'ltx23-aniflow-shot-canvas-first-main-position.json': 'LTX-2.3 首帧 + 主图 + 位置参考',
    'ltx23-aniflow-shot-canvas-first-last-position.json': 'LTX-2.3 首帧 + 尾帧 + 位置参考',
    'ltx23-aniflow-shot-canvas-first-last-main-position.json': 'LTX-2.3 首帧 + 尾帧 + 主图 + 位置参考',
    'ltx23-aniflow-shot-canvas-ltx-union-control.json': 'LTX-2.3 首帧 + 尾帧 + 主图 + 场景 + 位置',
    'ltx23-aniflow-shot-canvas-two-guide.json': 'LTX-2.3 首帧 + 尾帧双引导',
  } as Record<string, string>)[workflowFile] ?? 'LTX-2.3 多图画布工作流',
  version: '1.0.0',
  workflowFile,
  licenseStatus: 'pending',
  sourceFile: workflowFile,
}));

/** Builtin templates sourced from AniFlow (license pending confirmation) */
export const BUILTIN_WORKFLOW_MANIFEST: WorkflowManifestEntry[] = [
  {
    id: 'ltx23-aniflow-shot-api',
    name: 'LTX-2.3 API 多图参考',
    version: '1.0.0',
    workflowFile: 'ltx23-aniflow-shot-api.json',
    bindingFile: 'ltx23-aniflow-shot-binding.json',
    licenseStatus: 'pending',
    sourceFile: 'ltx23-aniflow-shot-api.json',
  },
  ...CANVAS_WORKFLOW_FILES,
];

// ─────────────────────────────────────────────
// Store state
// ─────────────────────────────────────────────

interface WorkflowStoreState {
  /** All loaded templates (builtin + imported) */
  templates: Record<string, WorkflowTemplate>;
  /** User-facing names for builtin templates, kept separate from public JSON. */
  templateNameOverrides: Record<string, string>;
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
  renameTemplate: (id: string, name: string) => void;
  markBuiltinsLoaded: (templates: WorkflowTemplate[]) => void;
}

export const useWorkflowStore = create<WorkflowStoreState>()(
  persist(
    (set, get) => ({
      templates: {},
      templateNameOverrides: {},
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
      let normalizedWorkflow = workflowJson;
      let autoWarnings: string[] = [];
      let inferredBinding = {};
      let bindingMetadata: WorkflowBindingMetadata | undefined;
      if (isComfyCanvasWorkflow(workflowJson)) {
        const converted = convertComfyCanvasToApi(workflowJson);
        normalizedWorkflow = converted.workflowJson;
        inferredBinding = converted.binding;
        autoWarnings = converted.warnings;
        bindingMetadata = converted.bindingMetadata;
      } else if (!isComfyApiWorkflow(workflowJson)) {
        throw new Error('导入的 JSON 既不是 ComfyUI 画布格式，也不是 API Prompt 格式');
      } else {
        const inferred = inferComfyApiBindingWithMetadata(workflowJson);
        inferredBinding = inferred.binding;
        bindingMetadata = inferred.metadata;
      }
      const binding = bindingJson
        ? parseAniflowBindingJson(bindingJson as Parameters<typeof parseAniflowBindingJson>[0])
          : inferredBinding;
        const capabilities = capabilitiesFromBinding(binding, normalizedWorkflow);
        const template: WorkflowTemplate = {
          id,
          name,
          version: '1.0.0',
          workflowJson: normalizedWorkflow,
          binding,
          capabilities,
          source: 'imported',
          licenseStatus: 'pending',
          conversionWarnings: autoWarnings.length ? autoWarnings : undefined,
          bindingMetadata,
          createdAt: now,
          updatedAt: now,
        };
        if (autoWarnings.length) console.warn(`[workflow] ${name}:`, autoWarnings.join(' '));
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

      renameTemplate(id, name) {
        const trimmedName = name.trim();
        if (!trimmedName) return;
        set((s) => {
          const template = s.templates[id];
          if (!template) return s;
          const nextTemplates = {
            ...s.templates,
            [id]: { ...template, name: trimmedName, updatedAt: Date.now() },
          };
          return {
            templates: nextTemplates,
            templateNameOverrides: template.source === 'builtin'
              ? { ...s.templateNameOverrides, [id]: trimmedName }
              : s.templateNameOverrides,
          };
        });
      },

      markBuiltinsLoaded(templates) {
        const map: Record<string, WorkflowTemplate> = {};
        const overrides = get().templateNameOverrides ?? {};
        for (const t of templates) {
          const name = overrides[t.id];
          map[t.id] = name ? { ...t, name } : t;
        }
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
        // Builtin JSON is re-loaded from disk; only its local display-name override is persisted.
        templates: Object.fromEntries(
          Object.entries(s.templates).filter(([, t]) => t.source === 'imported'),
        ),
        templateNameOverrides: s.templateNameOverrides,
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
      if (window.renderAPI?.readBuiltinWorkflow) {
        const result = await window.renderAPI.readBuiltinWorkflow(path);
        if (result.success && result.data) return result.data;
      }
      // The renderer is served over http in development and from file:// in
      // the packaged app. A relative URL resolves correctly in both modes.
      const url = new URL(`./workflows/${path}`, window.location.href).toString();
      const res = await fetch(url);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  const loaded: WorkflowTemplate[] = [];
  const now = Date.now();

  for (const entry of BUILTIN_WORKFLOW_MANIFEST) {
    const sourceJson = await fetchJson(entry.workflowFile);
    if (!sourceJson) continue;
    const converted = isComfyCanvasWorkflow(sourceJson) ? convertComfyCanvasToApi(sourceJson) : null;
    const workflowJson = converted?.workflowJson ?? sourceJson;

    let bindingJson: Record<string, unknown> | undefined;
    if (entry.bindingFile) {
      bindingCache[entry.bindingFile] ??= (await fetchJson(entry.bindingFile)) ?? {};
      bindingJson = bindingCache[entry.bindingFile];
    }

    const bindingWorkflowFile = typeof bindingJson?.workflowFile === 'string' ? bindingJson.workflowFile : undefined;
    const bindingVersion = typeof bindingJson?.version === 'string' ? bindingJson.version : undefined;
    if (bindingWorkflowFile && bindingWorkflowFile !== entry.workflowFile) {
      console.warn(`[workflow] Skipping "${entry.id}": binding workflowFile "${bindingWorkflowFile}" does not match manifest "${entry.workflowFile}"`);
      continue;
    }
    if (bindingVersion && bindingVersion !== entry.version) {
      console.warn(`[workflow] Skipping "${entry.id}": binding version "${bindingVersion}" does not match manifest "${entry.version}"`);
      continue;
    }

    const binding = bindingJson
      ? parseAniflowBindingJson(bindingJson as Parameters<typeof parseAniflowBindingJson>[0])
      : converted?.binding ?? inferComfyApiBindingWithMetadata(workflowJson).binding;
    const capabilities = capabilitiesFromBinding(binding, workflowJson);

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
      conversionWarnings: converted?.warnings.length ? converted.warnings : undefined,
      createdAt: now,
      updatedAt: now,
    };

    const validation = validateWorkflowTemplate(template);
    if (!validation.valid) {
      console.warn(`[workflow] Builtin template "${entry.id}" has validation errors:`, validation.errors);
      continue;
    }

    loaded.push(template);
  }

  store.markBuiltinsLoaded(loaded);
}
