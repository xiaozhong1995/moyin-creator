// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Credential store — T06
 * Stores API keys and tokens using Electron safeStorage.
 * Keys never enter Renderer Store, project snapshots, or logs.
 */

import { safeStorage, app } from 'electron';
import * as fs from 'fs/promises';
import * as path from 'path';

// ─────────────────────────────────────────────
// Credential namespaces
// ─────────────────────────────────────────────

export type CredentialKey =
  | `provider:${string}`   // AI provider API key, e.g. provider:openai
  | 'xgc:token';            // 仙宫云 token

export interface CredentialStatus {
  key: CredentialKey;
  isSet: boolean;
  isEncrypted: boolean;
}

// ─────────────────────────────────────────────
// Storage
// ─────────────────────────────────────────────

function getCredentialDir(): string {
  return path.join(app.getPath('userData'), 'credentials');
}

function keyToFilename(key: CredentialKey): string {
  // Safe filename from key: replace : with - and remove anything non-alphanumeric
  return key.replace(/:/g, '-').replace(/[^a-zA-Z0-9-_]/g, '') + '.enc';
}

async function ensureDir(): Promise<void> {
  await fs.mkdir(getCredentialDir(), { recursive: true });
}

// ─────────────────────────────────────────────
// CredentialStore class
// ─────────────────────────────────────────────

export class CredentialStore {
  private readonly canEncrypt: boolean;

  constructor() {
    this.canEncrypt = safeStorage.isEncryptionAvailable();
  }

  isEncryptionAvailable(): boolean {
    return this.canEncrypt;
  }

  async save(key: CredentialKey, value: string, allowInsecure = false): Promise<void> {
    await ensureDir();
    const filename = path.join(getCredentialDir(), keyToFilename(key));

    if (this.canEncrypt) {
      const encrypted = safeStorage.encryptString(value);
      await fs.writeFile(filename, encrypted);
      return;
    }

    if (!allowInsecure) {
      throw new Error(
        'Encryption is not available on this system; refusing to store the credential in plaintext. ' +
          'Pass allowInsecure=true to explicitly permit an insecure fallback.',
      );
    }

    // Explicit opt-in fallback: plaintext, clearly flagged so it can be
    // detected and upgraded once encryption becomes available.
    const data = JSON.stringify({ encrypted: false, _insecure: true, value });
    await fs.writeFile(filename, data, 'utf8');
  }

  async load(key: CredentialKey): Promise<string | null> {
    const filename = path.join(getCredentialDir(), keyToFilename(key));
    try {
      const data = await fs.readFile(filename);
      if (this.canEncrypt) {
        // Try decrypting — may be plaintext if written before encryption was available
        try {
          return safeStorage.decryptString(data);
        } catch {
          // Fall back to reading as plaintext JSON
          const parsed = JSON.parse(data.toString('utf8'));
          return typeof parsed.value === 'string' ? parsed.value : null;
        }
      } else {
        const parsed = JSON.parse(data.toString('utf8'));
        return typeof parsed.value === 'string' ? parsed.value : null;
      }
    } catch {
      return null;
    }
  }

  async delete(key: CredentialKey): Promise<void> {
    const filename = path.join(getCredentialDir(), keyToFilename(key));
    try {
      await fs.unlink(filename);
    } catch {
      // File not found is fine
    }
  }

  async status(key: CredentialKey): Promise<CredentialStatus> {
    const filename = path.join(getCredentialDir(), keyToFilename(key));
    try {
      await fs.access(filename);
      return { key, isSet: true, isEncrypted: this.canEncrypt };
    } catch {
      return { key, isSet: false, isEncrypted: this.canEncrypt };
    }
  }

  async listSet(): Promise<CredentialKey[]> {
    try {
      const dir = getCredentialDir();
      await fs.mkdir(dir, { recursive: true });
      const files = await fs.readdir(dir);
      return files
        .filter((f) => f.endsWith('.enc'))
        .map((f) => {
          const base = f.slice(0, -4); // remove .enc
          return base.replace(/-/, ':') as CredentialKey;
        });
    } catch {
      return [];
    }
  }
}

// ─────────────────────────────────────────────
// Singleton for Main process
// ─────────────────────────────────────────────

let _instance: CredentialStore | null = null;

export function getCredentialStore(): CredentialStore {
  if (!_instance) _instance = new CredentialStore();
  return _instance;
}
