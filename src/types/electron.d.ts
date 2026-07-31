// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
import type { OpenExternalResult, UpdateCheckResult } from "./update";

export {};

interface RenderAPIError {
  code: string;
  message: string;
  retryable: boolean;
  unknownOutcome: boolean;
  httpStatus?: number;
}

interface ComfyTaskOutput {
  nodeId: string;
  filename: string;
  subfolder: string;
  type: string;
  viewUrl: string;
}

interface ComfyTaskStatusResult {
  promptId: string;
  state: 'running' | 'succeeded' | 'failed' | 'unknown';
  outputs: ComfyTaskOutput[];
  errorMessage?: string;
}

declare global {
  interface Window {
    ipcRenderer?: {
      on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => void;
      off: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => void;
      send: (channel: string, ...args: unknown[]) => void;
      invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
    };
    imageStorage?: {
      saveImage: (url: string, category: string, filename: string) => Promise<{ success: boolean; localPath?: string; error?: string }>;
      getImagePath: (localPath: string) => Promise<string | null>;
      deleteImage: (localPath: string) => Promise<boolean>;
      readAsBase64: (localPath: string) => Promise<string | null>;
      getAbsolutePath: (localPath: string) => Promise<string | null>;
    };
    fileStorage?: {
      getItem: (key: string) => Promise<string | null>;
      setItem: (key: string, value: string) => Promise<boolean>;
      removeItem: (key: string) => Promise<boolean>;
      exists: (key: string) => Promise<boolean>;
      listKeys: (prefix: string) => Promise<string[]>;
      listDirs: (prefix: string) => Promise<string[]>;
      removeDir: (prefix: string) => Promise<boolean>;
    };
    storageManager?: {
      getPaths: () => Promise<{ basePath: string; projectPath: string; mediaPath: string; cachePath: string }>;
      selectDirectory: () => Promise<string | null>;
      // Unified storage operations (single base path for projects + media)
      validateDataDir: (dirPath: string) => Promise<{ valid: boolean; projectCount?: number; mediaCount?: number; error?: string }>;
      moveData: (newPath: string) => Promise<{ success: boolean; path?: string; error?: string }>;
      linkData: (dirPath: string) => Promise<{ success: boolean; path?: string; error?: string }>;
      exportData: (targetPath: string) => Promise<{ success: boolean; path?: string; error?: string }>;
      importData: (sourcePath: string) => Promise<{ success: boolean; error?: string }>;
      // Cache
      getCacheSize: () => Promise<{ total: number; details: Array<{ path: string; size: number }> }>;
      clearCache: (options?: { olderThanDays?: number }) => Promise<{ success: boolean; clearedBytes?: number; error?: string }>;
      updateConfig: (config: { autoCleanEnabled?: boolean; autoCleanDays?: number }) => Promise<boolean>;
    };
    electronAPI?: {
      saveFileDialog: (options: {
        localPath: string;
        defaultPath: string;
        filters: { name: string; extensions: string[] }[];
      }) => Promise<{ success: boolean; filePath?: string; canceled?: boolean; error?: string }>;
      exportSaveDialog: (options: {
        defaultPath: string;
        filters: { name: string; extensions: string[] }[];
      }) => Promise<{ success: boolean; filePath?: string; canceled?: boolean; error?: string }>;
    };
    appUpdater?: {
      getCurrentVersion: () => Promise<string>;
      checkForUpdates: () => Promise<UpdateCheckResult>;
      openExternalLink: (url: string) => Promise<OpenExternalResult>;
    };
    renderAPI?: {
      checkComfyHealth: (input: { instanceUrl: string }) => Promise<{ success: boolean; data?: { ok: boolean; systemStats?: Record<string, unknown> }; error?: RenderAPIError }>;
      uploadComfyImage: (input: { instanceUrl: string; localPath: string }) => Promise<{ success: boolean; data?: { filename: string; subfolder: string; type: string }; error?: RenderAPIError }>;
      submitComfyWorkflow: (input: { instanceUrl: string; workflowJson: Record<string, unknown> }) => Promise<{ success: boolean; data?: { promptId: string }; error?: RenderAPIError }>;
      getComfyTaskStatus: (input: { instanceUrl: string; promptId: string }) => Promise<{ success: boolean; data?: ComfyTaskStatusResult; error?: RenderAPIError }>;
      downloadComfyOutput: (input: { instanceUrl: string; viewUrl: string; projectId: string; jobId: string; ext: string }) => Promise<{ success: boolean; data?: { localPath: string; filename: string; sizeBytes: number }; error?: RenderAPIError }>;
      cancelRenderJob: (input: { instanceUrl: string; promptId: string }) => Promise<{ success: boolean; error?: RenderAPIError }>;
      exportTimeline: (input: Record<string, unknown>) => Promise<{ success: boolean; data?: { outputPath: string }; error?: RenderAPIError }>;
      resolveLocalUri: (uri: string) => Promise<{ success: boolean; data?: string; error?: RenderAPIError }>;
      getCredentialStatus: (key: string) => Promise<{ success: boolean; data?: { key: string; isSet: boolean; isEncrypted: boolean }; error?: RenderAPIError }>;
      saveCredential: (key: string, value: string) => Promise<{ success: boolean; error?: RenderAPIError }>;
      deleteCredential: (key: string) => Promise<{ success: boolean; error?: RenderAPIError }>;
      xgcConnect: (token: string) => Promise<{ success: boolean; data?: XgcAccount; error?: RenderAPIError }>;
      xgcDisconnect: () => Promise<{ success: boolean; error?: RenderAPIError }>;
      xgcGetAccount: () => Promise<{ success: boolean; data?: XgcAccount; error?: RenderAPIError }>;
      xgcListInstances: () => Promise<{ success: boolean; data?: XgcInstance[]; error?: RenderAPIError }>;
      xgcDeploy: (input: XgcDeployInput) => Promise<{ success: boolean; data?: XgcDeployResult; error?: RenderAPIError }>;
      xgcInstanceAction: (input: XgcInstanceActionInput) => Promise<{ success: boolean; data?: XgcActionResult; error?: RenderAPIError }>;
      xgcCheckComfy: (instanceId: string) => Promise<{ success: boolean; data?: XgcComfyHealth; error?: RenderAPIError }>;
      readBuiltinWorkflow: (filename: string) => Promise<{ success: boolean; data?: Record<string, unknown>; error?: RenderAPIError }>;
    };
    audioAPI?: {
      openDialog: () => Promise<{ success: boolean; data: { filePath: string } | null; error?: { code: string; message: string } }>;
      importFile: (input: { localPath: string; projectId: string }) => Promise<{ success: boolean; data?: { localPath: string; filename: string; sizeBytes: number; ext: string }; error?: { code: string; message: string } }>;
      validateFile: (localPath: string) => Promise<{ success: boolean; data?: { exists: boolean; resolvedPath: string }; error?: { code: string; message: string } }>;
    };
    imageHostUploader?: {
      upload: (payload: {
        provider: {
          name: string;
          platform: string;
          baseUrl?: string;
          uploadPath?: string;
          apiKeyParam?: string;
          apiKeyHeader?: string;
          apiKeyFormField?: string;
          expirationParam?: string;
          imageField?: string;
          imagePayloadType?: 'base64' | 'file';
          nameField?: string;
          staticFormFields?: Record<string, string>;
          responseUrlField?: string;
          responseDeleteUrlField?: string;
        };
        apiKey: string;
        imageData: string;
        options?: {
          name?: string;
          expiration?: number;
        };
      }) => Promise<{
        success: boolean;
        url?: string;
        deleteUrl?: string;
        error?: string;
      }>;
    };
  }
}

interface XgcAccount {
  identity: string;
  balance: number | null;
  balanceLabel: string;
}

interface XgcInstance {
  id: string;
  name: string;
  status: string;
  gpuModel: string | null;
  createdAt: string | null;
  webUrl: string | null;
}

interface XgcDeployInput {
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

interface XgcDeployResult {
  instance: XgcInstance | null;
  providerStatus: string | null;
}

interface XgcInstanceActionInput {
  id: string;
  action: 'boot' | 'shutdown' | 'release_gpu' | 'destroy' | 'shutdown_destroy';
  gpuModel?: string;
  gpuCount?: number;
}

interface XgcActionResult {
  instanceId: string;
  action: XgcInstanceActionInput['action'];
  providerStatus: string | null;
}

interface XgcComfyHealth {
  reachable: boolean;
  systemStats: boolean;
  objectInfo: boolean;
  message: string;
  baseUrl: string | null;
}
