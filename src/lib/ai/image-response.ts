/**
 * Extract an image URL or data URI from OpenAI-compatible image responses.
 * Gateways may return url, b64_json, nested image parts, or markdown links.
 */
function isImageDataUri(value: string): boolean {
  return /^data:image\/[\w.+-]+;base64,/i.test(value.trim());
}

function normalizeString(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  if (isImageDataUri(text)) return text;

  const markdown = text.match(/!\[[^\]]*\]\((data:image\/[^)]+|https?:\/\/[^)]+)\)/i);
  if (markdown) return markdown[1];

  const dataUri = text.match(/data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/i);
  if (dataUri) return dataUri[0];

  const httpUrl = text.match(/https?:\/\/[^\s"'<>]+/i);
  return httpUrl ? httpUrl[0].replace(/[),.;]+$/, '') : null;
}

function mimeTypeOf(value: Record<string, unknown>): string {
  const raw = value.mime_type || value.mimeType || value.content_type || value.contentType;
  return typeof raw === 'string' && raw.startsWith('image/') ? raw : 'image/png';
}

function fromBase64(value: unknown, container: Record<string, unknown>): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const encoded = value.trim();
  if (isImageDataUri(encoded)) return encoded;
  if (!/^[A-Za-z0-9+/\s]+={0,2}$/.test(encoded) || encoded.length < 32) return null;
  return `data:${mimeTypeOf(container)};base64,${encoded.replace(/\s+/g, '')}`;
}

function walk(value: unknown, depth = 0): string | null {
  if (depth > 7 || value == null) return null;
  if (typeof value === 'string') return normalizeString(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const result = walk(item, depth + 1);
      if (result) return result;
    }
    return null;
  }
  if (typeof value !== 'object') return null;

  const object = value as Record<string, unknown>;
  for (const key of ['b64_json', 'base64', 'image_base64', 'imageBase64', 'data_base64']) {
    const result = fromBase64(object[key], object);
    if (result) return result;
  }

  const objectType = typeof object.type === 'string' ? object.type.toLowerCase() : '';
  if (objectType.includes('image') || objectType === 'image_data' || object.mime_type) {
    for (const key of ['data', 'output', 'result']) {
      const result = fromBase64(object[key], object);
      if (result) return result;
    }
  }

  for (const key of ['url', 'image_url', 'imageUrl', 'output_url', 'outputUrl', 'result_url', 'resultUrl']) {
    const candidate = object[key];
    const result = typeof candidate === 'string' ? normalizeString(candidate) : walk(candidate, depth + 1);
    if (result) return result;
  }

  for (const key of ['data', 'choices', 'message', 'content', 'images', 'image', 'output', 'outputs', 'result', 'response']) {
    const result = walk(object[key], depth + 1);
    if (result) return result;
  }

  return null;
}

export function extractImageResponseValue(data: unknown): string | null {
  return walk(data);
}
