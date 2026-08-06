#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import crypto from 'node:crypto';

const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const canvasPath = process.env.MINIMAX_CANVAS
  ?? '/Users/yl/Downloads/minimax-h3-production-reference-t2v-upscale-canvas.json';
const imagePath = process.env.MINIMAX_REFERENCE_IMAGE
  ?? '/Users/yl/Downloads/分镜2_首帧.png';
const apiPath = process.env.MINIMAX_API_WORKFLOW
  ?? path.join(projectRoot, 'public/workflows/minimax-h3-production-reference-t2v-upscale-api.json');
const outputPath = process.env.MINIMAX_OUTPUT
  ?? path.join(projectRoot, 'generated-results/minimax-h3-reference-production.mp4');
const baseUrl = (process.env.COMFY_URL ?? 'http://127.0.0.1:18188').replace(/\/$/, '');
const dryRun = process.argv.includes('--dry-run');
const pollMs = Number(process.env.MINIMAX_POLL_MS ?? 5000);
const maxWaitMs = Number(process.env.MINIMAX_MAX_WAIT_MS ?? 60 * 60 * 1000);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function widgetValue(node, inputName) {
  const inputs = node.inputs ?? [];
  const values = node.widgets_values;
  if (isRecord(values)) return values[inputName];
  if (!Array.isArray(values)) return undefined;
  const widgetInputs = inputs.filter((input) => input.widget);
  const index = widgetInputs.findIndex((input) => input.name === inputName || input.widget?.name === inputName);
  return index >= 0 ? values[index] : undefined;
}

function linkMap(canvas) {
  return new Map((canvas.links ?? []).map((link) => [link[0], [String(link[1]), link[2]]]));
}

function convertCanvasToApi(canvas, mediaFilename) {
  assert(Array.isArray(canvas?.nodes), '画布 JSON 缺少 nodes');
  const links = linkMap(canvas);
  const workflow = {};

  for (const node of canvas.nodes) {
    if (!Number.isFinite(node.id) || !node.type || node.type === 'Note' || node.type === 'Reroute') continue;
    const inputs = {};
    for (const input of node.inputs ?? []) {
      const linked = input.link == null ? undefined : links.get(input.link);
      if (linked) {
        inputs[input.name] = linked;
      } else if (input.widget) {
        const value = widgetValue(node, input.name);
        if (value !== undefined && input.name !== 'upload') inputs[input.name] = value;
      } else if (input.type?.includes('IMAGE') || input.type?.includes('AUDIO')) {
        inputs[input.name] = null;
      }
    }

    if (node.type === 'MiniMaxH3MediaLoader') {
      const mediaState = JSON.stringify([{
        kind: 'picture',
        file: `${mediaFilename} [input]`,
        name: path.basename(imagePath),
        duration: null,
        has_audio: false,
        audio_mode: 'off',
      }]);
      inputs.media_state = mediaState;
    }
    if (node.type === 'UNETLoader' && Array.isArray(node.widgets_values)) {
      inputs.unet_name = node.widgets_values[0];
      inputs.weight_dtype = node.widgets_values[1] ?? 'default';
    }
    if (node.type === 'CLIPLoader' && Array.isArray(node.widgets_values)) {
      inputs.clip_name = node.widgets_values[0];
      inputs.type = node.widgets_values[1] ?? 'minimax';
      inputs.device = node.widgets_values[2] ?? 'default';
    }
    if (node.type === 'VAELoader' && Array.isArray(node.widgets_values)) {
      inputs.vae_name = node.widgets_values[0];
    }
    if (node.type === 'MiniMaxH3PromptBuilder' && Array.isArray(node.widgets_values)) {
      inputs.prompt_text = node.widgets_values[0] ?? '';
      inputs.builder_state = node.widgets_values[1] ?? '{}';
    }
    if (node.type === 'MiniMaxH3ReferenceToVideo' && Array.isArray(node.widgets_values)) {
      inputs.width = node.widgets_values[1];
      inputs.height = node.widgets_values[2];
      inputs.length = node.widgets_values[3];
      inputs.ref_image_size = node.widgets_values[4] ?? 'match';
    }
    if (node.type === 'MiniMaxH3SigmaShift' && Array.isArray(node.widgets_values)) {
      inputs.shift_video = node.widgets_values[0];
      inputs.shift_audio = node.widgets_values[1];
    }
    if (node.type === 'KSamplerSelect' && Array.isArray(node.widgets_values)) {
      inputs.sampler_name = node.widgets_values[0];
    }
    if (node.type === 'BasicScheduler' && Array.isArray(node.widgets_values)) {
      inputs.scheduler = node.widgets_values[0];
      inputs.steps = node.widgets_values[1];
      inputs.denoise = node.widgets_values[2];
    }
    if (node.type === 'PathchSageAttentionKJ' && Array.isArray(node.widgets_values)) {
      inputs.sage_attention = node.widgets_values[0];
      inputs.allow_compile = node.widgets_values[1];
    }
    if (node.type === 'TESpeedMiniMaxH3' && Array.isArray(node.widgets_values)) {
      inputs.processing_control_value = node.widgets_values[0];
      inputs.processing_percent_1 = node.widgets_values[1];
      inputs.processing_percent_2 = node.widgets_values[2];
      inputs.mcs = node.widgets_values[3];
      inputs.device = node.widgets_values[4];
      inputs.cache_depth = node.widgets_values[5];
    }
    if (node.type === 'MiniMaxH3LatentUpscaleCombined' && Array.isArray(node.widgets_values)) {
      inputs.scale_by = node.widgets_values[0];
      inputs.method = node.widgets_values[1];
      inputs.audio_denoise = node.widgets_values[2];
    }
    if (node.type === 'CreateVideo' && Array.isArray(node.widgets_values)) {
      inputs.fps = node.widgets_values[0];
      inputs.bit_depth = node.widgets_values[1];
    }
    if (node.type === 'SaveVideo' && Array.isArray(node.widgets_values)) {
      inputs.filename_prefix = node.widgets_values[0];
      inputs.format = node.widgets_values[1] ?? 'auto';
      inputs.codec = node.widgets_values[2] ?? 'auto';
    }
    if (node.type === 'LoadImage' && Array.isArray(node.widgets_values)) {
      inputs.image = node.widgets_values[0];
    }
    if (node.type === 'RandomNoise' && Array.isArray(node.widgets_values)) {
      inputs.noise_seed = node.widgets_values[0];
    }
    if (node.type === 'MiniMaxH3ReferenceToVideo') {
      for (let i = 0; i < 9; i += 1) {
        const key = `ref_images.ref_image_${i}`;
        if (!(key in inputs)) inputs[key] = null;
      }
    }
    workflow[String(node.id)] = { class_type: node.type, inputs };
  }
  return workflow;
}

async function uploadImage(filename) {
  const bytes = await fs.readFile(imagePath);
  const form = new FormData();
  form.append('image', new Blob([bytes], { type: 'image/png' }), path.basename(imagePath));
  form.append('overwrite', 'true');
  const response = await fetch(`${baseUrl}/upload/image`, { method: 'POST', body: form });
  const body = await response.text();
  assert(response.ok, `上传参考图失败 HTTP ${response.status}: ${body.slice(0, 500)}`);
  const result = JSON.parse(body);
  assert(result.name, `上传参考图响应缺少 name: ${body.slice(0, 500)}`);
  return result;
}

async function submit(workflow) {
  const response = await fetch(`${baseUrl}/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: workflow, client_id: crypto.randomUUID() }),
  });
  const body = await response.text();
  assert(response.ok, `提交工作流失败 HTTP ${response.status}: ${body.slice(0, 2000)}`);
  const result = JSON.parse(body);
  assert(result.prompt_id, `提交响应缺少 prompt_id: ${body.slice(0, 500)}`);
  return result.prompt_id;
}

async function waitForResult(promptId) {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    const response = await fetch(`${baseUrl}/history/${promptId}`);
    const body = await response.text();
    assert(response.ok, `查询任务失败 HTTP ${response.status}: ${body.slice(0, 500)}`);
    const history = JSON.parse(body);
    const entry = history[promptId];
    if (entry) {
      const status = entry.status ?? {};
      if (status.status_str === 'error') {
        throw new Error(`ComfyUI 任务失败: ${JSON.stringify(status.messages ?? entry, null, 2)}`);
      }
      if (status.completed) return entry;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error(`任务 ${promptId} 超过等待时间 ${maxWaitMs}ms`);
}

function outputItems(entry) {
  const items = [];
  for (const [nodeId, output] of Object.entries(entry.outputs ?? {})) {
    for (const item of [...(output.videos ?? []), ...(output.images ?? [])]) {
      items.push({ nodeId, ...item });
    }
  }
  return items;
}

async function downloadOutput(item) {
  const query = new URLSearchParams({
    filename: item.filename,
    type: item.type ?? 'output',
  });
  if (item.subfolder) query.set('subfolder', item.subfolder);
  const response = await fetch(`${baseUrl}/view?${query}`);
  assert(response.ok, `下载输出失败 HTTP ${response.status}`);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, Buffer.from(await response.arrayBuffer()));
}

async function main() {
  const canvas = JSON.parse(await fs.readFile(canvasPath, 'utf8'));
  const upload = dryRun ? { name: '__REFERENCE_IMAGE__.png' } : await uploadImage();
  const workflow = convertCanvasToApi(canvas, upload.name);
  await fs.mkdir(path.dirname(apiPath), { recursive: true });
  await fs.writeFile(apiPath, `${JSON.stringify(workflow, null, 2)}\n`);
  console.log(`API workflow written: ${apiPath}`);
  console.log(`Nodes: ${Object.keys(workflow).length}; reference: ${upload.name}`);
  if (dryRun) return;

  const promptId = await submit(workflow);
  console.log(`Prompt ID: ${promptId}`);
  const entry = await waitForResult(promptId);
  const outputs = outputItems(entry);
  const video = outputs.find((item) => /\.(mp4|webm|mov)$/i.test(item.filename)) ?? outputs[0];
  assert(video, `任务完成但没有可下载输出: ${JSON.stringify(entry.outputs ?? {})}`);
  await downloadOutput(video);
  console.log(`Output: ${outputPath}`);
  console.log(`Remote file: ${video.filename}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
