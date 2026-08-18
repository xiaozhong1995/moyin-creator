// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * ComfyUI HTTP Client — T04
 * Runs in Electron Main process. Handles health checks, uploads,
 * workflow submission, status polling, and output download.
 *
 * Ported from AniFlow src-tauri/src/lib.rs comfy_* commands,
 * rewritten for Node.js / Electron Main.
 */

import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as path from 'path';
import * as https from 'https';
import * as http from 'http';
import * as crypto from 'crypto';

// ─────────────────────────────────────────────
// Configuration
// ─────────────────────────────────────────────

export interface ComfyClientConfig {
  baseUrl: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024; // 500 MB for video outputs
const PROMPT_ID_PATTERN = /^[0-9a-f-]{36}$/i;
const PROMPT_RECOVERY_ATTEMPTS = 4;
const PROMPT_RECOVERY_DELAY_MS = 250;

// ─────────────────────────────────────────────
// Result types
// ─────────────────────────────────────────────

export interface ComfyHealthResult {
  ok: boolean;
  systemStats?: Record<string, unknown>;
}

export interface ComfyUploadResult {
  filename: string;
  subfolder: string;
  type: string;
}

export interface ComfySubmitResult {
  promptId: string;
  recovered?: boolean;
}

export type ComfyTaskState = 'running' | 'succeeded' | 'failed' | 'unknown';

export interface ComfyTaskOutput {
  nodeId: string;
  filename: string;
  subfolder: string;
  type: string;
  viewUrl: string;
}

export interface ComfyTaskStatusResult {
  promptId: string;
  state: ComfyTaskState;
  outputs: ComfyTaskOutput[];
  errorMessage?: string;
}

export interface ComfyDownloadResult {
  localPath: string;
  filename: string;
  sizeBytes: number;
}

// ─────────────────────────────────────────────
// Errors
// ─────────────────────────────────────────────

export class ComfyClientError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable: boolean,
    public readonly unknownOutcome: boolean,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'ComfyClientError';
  }
}

function networkError(err: unknown): ComfyClientError {
  const msg = err instanceof Error ? err.message : String(err);
  return new ComfyClientError('COMFY_UNREACHABLE', `Network error: ${msg}`, true, false);
}

function httpError(status: number, body: string): ComfyClientError {
  return new ComfyClientError(
    'COMFY_SUBMIT_FAILED',
    `ComfyUI returned HTTP ${status}: ${body.slice(0, 200)}`,
    status >= 500,
    false,
    status,
  );
}

function unknownError(message: string): ComfyClientError {
  return new ComfyClientError('COMFY_UNKNOWN', message, false, true);
}

function containsClientId(value: unknown, clientId: string): boolean {
  if (value === clientId) return true;
  if (Array.isArray(value)) return value.some((item) => containsClientId(item, clientId));
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((item) => containsClientId(item, clientId));
  }
  return false;
}

// ─────────────────────────────────────────────
// Low-level HTTP helpers (using Node built-ins, no shell)
// ─────────────────────────────────────────────

function validateBaseUrl(baseUrl: string): URL {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ComfyClientError('COMFY_UNREACHABLE', 'ComfyUI base URL must be http or https', false, false);
  }
  return url;
}

function buildUrl(baseUrl: string, pathSuffix: string): string {
  const base = validateBaseUrl(baseUrl);
  return `${base.origin}${pathSuffix}`;
}

async function fetchJson(
  url: string,
  options: { method?: string; body?: string; headers?: Record<string, string>; timeoutMs?: number },
): Promise<{ status: number; body: string; json: unknown }> {
  const { method = 'GET', body, headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS } = options;

  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const lib = parsedUrl.protocol === 'https:' ? https : http;

    const req = lib.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port,
        path: parsedUrl.pathname + parsedUrl.search,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...headers,
          ...(body ? { 'Content-Length': Buffer.byteLength(body).toString() } : {}),
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          data += chunk;
          if (data.length > DEFAULT_MAX_RESPONSE_BYTES) {
            req.destroy();
            reject(new ComfyClientError('COMFY_TASK_FAILED', 'Response too large', false, false));
          }
        });
        res.on('end', () => {
          let json: unknown = null;
          try { json = JSON.parse(data); } catch { /* not JSON */ }
          resolve({ status: res.statusCode ?? 0, body: data, json });
        });
      },
    );

    const timer = setTimeout(() => {
      req.destroy();
      // After submission, a timeout means unknown outcome
      reject(unknownError(`Request to ${url} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    req.on('error', (err) => {
      clearTimeout(timer);
      reject(networkError(err));
    });
    req.on('close', () => clearTimeout(timer));

    if (body) req.write(body);
    req.end();
  });
}

// ─────────────────────────────────────────────
// ComfyClient class
// ─────────────────────────────────────────────

export class ComfyClient {
  private readonly config: Required<ComfyClientConfig>;

  constructor(config: ComfyClientConfig) {
    this.config = {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxResponseBytes: DEFAULT_MAX_RESPONSE_BYTES,
      ...config,
    };
    // Validate URL on construction
    validateBaseUrl(config.baseUrl);
  }

  // ─── Health check ───────────────────────────

  async checkHealth(): Promise<ComfyHealthResult> {
    try {
      const url = buildUrl(this.config.baseUrl, '/system_stats');
      const result = await fetchJson(url, { timeoutMs: this.config.timeoutMs });
      if (result.status !== 200) return { ok: false };
      return { ok: true, systemStats: result.json as Record<string, unknown> };
    } catch {
      return { ok: false };
    }
  }

  // ─── Image upload ───────────────────────────

  /**
   * Uploads a local file to ComfyUI /upload/image.
   * Returns the filename assigned by ComfyUI for use in workflow nodes.
   */
  async uploadImage(localPath: string): Promise<ComfyUploadResult> {
    // Validate path — no directory traversal
    const resolved = path.resolve(localPath);
    if (resolved !== localPath && !resolved.startsWith(path.sep)) {
      throw new ComfyClientError('COMFY_UPLOAD_FAILED', 'Invalid image path', false, false);
    }

    const fileBuffer = await fs.readFile(localPath).catch((err) => {
      throw new ComfyClientError('ASSET_MISSING', `Cannot read file: ${err.message}`, false, false);
    });

    const filename = path.basename(localPath);
    const boundary = `----FormBoundary${Math.random().toString(36).slice(2)}`;
    const CRLF = '\r\n';

    const header = Buffer.from(
      `--${boundary}${CRLF}` +
      `Content-Disposition: form-data; name="image"; filename="${filename}"${CRLF}` +
      `Content-Type: application/octet-stream${CRLF}${CRLF}`,
    );
    const footer = Buffer.from(`${CRLF}--${boundary}--${CRLF}`);
    const body = Buffer.concat([header, fileBuffer, footer]);

    const url = buildUrl(this.config.baseUrl, '/upload/image');

    const result = await new Promise<{ status: number; body: string; json: unknown }>((resolve, reject) => {
      const parsedUrl = new URL(url);
      const lib = parsedUrl.protocol === 'https:' ? https : http;

      const req = lib.request(
        {
          hostname: parsedUrl.hostname,
          port: parsedUrl.port,
          path: parsedUrl.pathname,
          method: 'POST',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': body.length,
          },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (data += chunk));
          res.on('end', () => {
            let json: unknown = null;
            try { json = JSON.parse(data); } catch { /* not JSON */ }
            resolve({ status: res.statusCode ?? 0, body: data, json });
          });
        },
      );

      const timer = setTimeout(() => { req.destroy(); reject(unknownError(`Upload timed out`)); }, this.config.timeoutMs);
      req.on('error', (err) => { clearTimeout(timer); reject(networkError(err)); });
      req.on('close', () => clearTimeout(timer));
      req.write(body);
      req.end();
    });

    if (result.status !== 200 && result.status !== 201) {
      throw httpError(result.status, result.body);
    }

    const json = result.json as Record<string, unknown> | null;
    if (!json?.name) {
      throw new ComfyClientError('COMFY_UPLOAD_FAILED', 'ComfyUI upload response missing filename', false, false);
    }

    return {
      filename: json.name as string,
      subfolder: (json.subfolder as string) ?? '',
      type: (json.type as string) ?? 'input',
    };
  }

  // ─── Submit workflow ─────────────────────────

  /**
   * Submits a workflow to /prompt.
   * If a timeout occurs after the request was sent, throws unknownError.
   */
  async submitWorkflow(workflowJson: Record<string, unknown>): Promise<ComfySubmitResult> {
    const url = buildUrl(this.config.baseUrl, '/prompt');
    const clientId = `moyin-${crypto.randomUUID()}`;
    const body = JSON.stringify({ prompt: workflowJson, client_id: clientId });

    // Set a distinct unknown-outcome flag: if the request times out we
    // cannot know whether it was received.
    // Once the request body is handed to the socket, ComfyUI may have
    // accepted and started the prompt even if the response is lost.
    let requestSent = false;
    let settled = false;

    let result: { status: number; body: string; json: unknown };
    try {
      result = await new Promise<{ status: number; body: string; json: unknown }>((resolve, reject) => {
      const parsedUrl = new URL(url);
      const lib = parsedUrl.protocol === 'https:' ? https : http;

      const req = lib.request(
        {
          hostname: parsedUrl.hostname,
          port: parsedUrl.port,
          path: parsedUrl.pathname,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (data += chunk));
          res.on('end', () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            let json: unknown = null;
            try { json = JSON.parse(data); } catch { /* not JSON */ }
            resolve({ status: res.statusCode ?? 0, body: data, json });
          });
        },
      );

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        req.destroy();
        if (requestSent) {
          reject(unknownError('ComfyUI did not respond after submission; outcome is unknown'));
        } else {
          reject(networkError('Connection timed out before submission'));
        }
      }, this.config.timeoutMs);

      req.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(requestSent ? unknownError(`ComfyUI connection ended after submission: ${err.message}`) : networkError(err));
      });
      req.write(body);
      requestSent = true;
      req.end();
      });
    } catch (error) {
      const recoveredPromptId = await this.recoverPromptId(clientId);
      if (recoveredPromptId) return { promptId: recoveredPromptId, recovered: true };
      throw error;
    }

    if (result.status !== 200 && result.status !== 201) {
      const recoveredPromptId = await this.recoverPromptId(clientId);
      if (recoveredPromptId) return { promptId: recoveredPromptId, recovered: true };
      throw httpError(result.status, result.body);
    }

    const json = result.json as Record<string, unknown> | null;
    const promptId = (json?.prompt_id ?? json?.id) as string | undefined;
    if (!promptId) {
      const recoveredPromptId = await this.recoverPromptId(clientId);
      if (recoveredPromptId) return { promptId: recoveredPromptId, recovered: true };
      throw unknownError('ComfyUI accepted the request but did not return a prompt_id — reconcile manually');
    }

    return { promptId };
  }

  private async recoverPromptId(clientId: string): Promise<string | undefined> {
    for (let attempt = 0; attempt < PROMPT_RECOVERY_ATTEMPTS; attempt++) {
      try {
        const [queue, history] = await Promise.all([
          fetchJson(buildUrl(this.config.baseUrl, '/queue'), { timeoutMs: Math.min(this.config.timeoutMs, 5_000) }),
          fetchJson(buildUrl(this.config.baseUrl, '/history'), { timeoutMs: Math.min(this.config.timeoutMs, 5_000) }),
        ]);
        const promptId = this.findPromptId(queue.json, clientId, 'queue')
          ?? this.findPromptId(history.json, clientId, 'history');
        if (promptId) return promptId;
      } catch {
        // Keep the original submission error when recovery is unavailable.
      }
      if (attempt + 1 < PROMPT_RECOVERY_ATTEMPTS) {
        await new Promise<void>((resolve) => setTimeout(resolve, PROMPT_RECOVERY_DELAY_MS));
      }
    }
    return undefined;
  }

  private findPromptId(payload: unknown, clientId: string, source: 'queue' | 'history'): string | undefined {
    if (!payload || typeof payload !== 'object') return undefined;
    if (source === 'queue') {
      const queue = payload as Record<string, unknown>;
      for (const value of [queue.queue_running, queue.queue_pending]) {
        for (const entry of Array.isArray(value) ? value : []) {
          if (!Array.isArray(entry) || typeof entry[1] !== 'string' || !PROMPT_ID_PATTERN.test(entry[1])) continue;
          if (containsClientId(entry, clientId)) return entry[1];
        }
      }
      return undefined;
    }
    for (const [promptId, entry] of Object.entries(payload as Record<string, unknown>)) {
      if (PROMPT_ID_PATTERN.test(promptId) && containsClientId(entry, clientId)) return promptId;
    }
    return undefined;
  }

  // ─── Task status ─────────────────────────────

  async getTaskStatus(promptId: string): Promise<ComfyTaskStatusResult> {
    if (!PROMPT_ID_PATTERN.test(promptId)) {
      throw new ComfyClientError('COMFY_TASK_FAILED', `Invalid prompt_id format: ${promptId}`, false, false);
    }

    const url = buildUrl(this.config.baseUrl, `/history/${promptId}`);
    const result = await fetchJson(url, { timeoutMs: this.config.timeoutMs }).catch((err) => {
      throw err;
    });

    if (result.status !== 200) {
      throw httpError(result.status, result.body);
    }

    return this.parseHistoryResult(promptId, result.json);
  }

  private parseHistoryResult(promptId: string, json: unknown): ComfyTaskStatusResult {
    if (!json || typeof json !== 'object') {
      return { promptId, state: 'unknown', outputs: [] };
    }

    const history = json as Record<string, unknown>;
    const entry = history[promptId] as Record<string, unknown> | undefined;

    if (!entry) {
      // Not in history yet — still running
      return { promptId, state: 'running', outputs: [] };
    }

    const status = entry.status as Record<string, unknown> | undefined;
    const statusStr = status?.status_str as string | undefined;

    if (statusStr === 'error') {
      const messages = status?.messages as unknown[];
      const errMsg = Array.isArray(messages) ? String(messages[messages.length - 1]) : 'Unknown error';
      return { promptId, state: 'failed', outputs: [], errorMessage: errMsg };
    }

    const completed = status?.completed as boolean | undefined;
    if (!completed) {
      return { promptId, state: 'running', outputs: [] };
    }

    // Extract outputs
    const outputs: ComfyTaskOutput[] = [];
    const outputsObj = entry.outputs as Record<string, Record<string, unknown>> | undefined;

    if (outputsObj) {
      for (const [nodeId, nodeOutput] of Object.entries(outputsObj)) {
        const images = nodeOutput.images as Array<{ filename: string; subfolder: string; type: string }> | undefined;
        const videos = nodeOutput.videos as Array<{ filename: string; subfolder: string; type: string }> | undefined;

        for (const item of [...(images ?? []), ...(videos ?? [])]) {
          const subfolder = item.subfolder ?? '';
          const subfolderParam = subfolder ? `&subfolder=${encodeURIComponent(subfolder)}` : '';
          const viewUrl = `${this.config.baseUrl}/view?filename=${encodeURIComponent(item.filename)}&type=${item.type ?? 'output'}${subfolderParam}`;
          outputs.push({
            nodeId,
            filename: item.filename,
            subfolder,
            type: item.type ?? 'output',
            viewUrl,
          });
        }
      }
    }

    return {
      promptId,
      state: outputs.length > 0 ? 'succeeded' : 'failed',
      outputs,
      errorMessage: outputs.length === 0 ? 'Task completed but no outputs found' : undefined,
    };
  }

  // ─── Download output ─────────────────────────

  /**
   * Downloads a ComfyUI /view output to a local file.
   * Validates that the URL belongs to the configured ComfyUI instance.
   */
  async downloadOutput(viewUrl: string, destPath: string): Promise<ComfyDownloadResult> {
    // Security: only allow downloads from the configured base URL
    const parsedBase = validateBaseUrl(this.config.baseUrl);
    const parsedView = new URL(viewUrl);

    if (parsedView.origin !== parsedBase.origin) {
      throw new ComfyClientError(
        'COMFY_DOWNLOAD_FAILED',
        'Output URL origin does not match configured ComfyUI instance',
        false,
        false,
      );
    }

    if (parsedView.pathname !== '/view') {
      throw new ComfyClientError(
        'COMFY_DOWNLOAD_FAILED',
        'Output URL must use /view endpoint',
        false,
        false,
      );
    }

    // Ensure destination directory exists
    await fs.mkdir(path.dirname(destPath), { recursive: true });

    const filename = parsedView.searchParams.get('filename') ?? 'output';
    let bytesReceived = 0;

    await new Promise<void>((resolve, reject) => {
      const lib = parsedView.protocol === 'https:' ? https : http;

      const req = lib.get(viewUrl, (res) => {
        if (res.statusCode !== 200) {
          reject(new ComfyClientError('COMFY_DOWNLOAD_FAILED', `HTTP ${res.statusCode}`, false, false));
          return;
        }

        const fileStream = fsSync.createWriteStream(destPath);
        res.on('data', (chunk: Buffer) => {
          bytesReceived += chunk.length;
          if (bytesReceived > MAX_DOWNLOAD_BYTES) {
            req.destroy();
            reject(new ComfyClientError('COMFY_DOWNLOAD_FAILED', 'Output file too large', false, false));
          }
        });
        res.pipe(fileStream);
        fileStream.on('finish', () => resolve());
        fileStream.on('error', (err: Error) => reject(networkError(err)));
      });

      req.on('error', (err) => reject(networkError(err)));
    });

    const stat = await fs.stat(destPath);
    return { localPath: destPath, filename, sizeBytes: stat.size };
  }

  // ─── Cancel (best-effort) ────────────────────

  async cancelTask(promptId: string): Promise<void> {
    if (!PROMPT_ID_PATTERN.test(promptId)) return;
    try {
      const url = buildUrl(this.config.baseUrl, '/queue');
      await fetchJson(url, {
        method: 'POST',
        body: JSON.stringify({ delete: [promptId] }),
        timeoutMs: 5000,
      });
    } catch {
      // Cancel is best-effort
    }
  }
}
