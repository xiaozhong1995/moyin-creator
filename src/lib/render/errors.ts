// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Render error utilities — T01
 * Re-exports from types.ts for convenience and future expansion.
 */

export {
  normalizeRenderError,
  applyErrorToJob,
  type RenderError,
  type RenderErrorCode,
} from './types';

/** Creates a structured error for ComfyUI unreachable scenarios */
export function comfyUnreachableError(message: string): import('./types').RenderError {
  return {
    code: 'COMFY_UNREACHABLE',
    message,
    retryable: true,
    unknownOutcome: false,
  };
}

/** Creates a structured error for post-submission network failures */
export function comfyUnknownError(message: string): import('./types').RenderError {
  return {
    code: 'COMFY_UNKNOWN',
    message,
    retryable: false,
    unknownOutcome: true,
  };
}

/** Creates a structured validation error */
export function validationError(message: string, details?: Record<string, unknown>): import('./types').RenderError {
  return {
    code: 'VALIDATION_ERROR',
    message,
    retryable: false,
    unknownOutcome: false,
    details,
  };
}
