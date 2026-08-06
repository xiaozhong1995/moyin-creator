import fs from 'node:fs';

const nodes = [];
const links = [];
let linkId = 0;

function addNode(id, type, pos, size, inputs, outputs, widgets = [], order = 0) {
  nodes.push({ id, type, pos, size, flags: {}, order, mode: 0, inputs, outputs, widgets_values: widgets });
}

function connect(from, fromSlot, to, toSlot, type) {
  const id = ++linkId;
  links.push([id, from, fromSlot, to, toSlot, type]);
  return id;
}

const modelOut = (id, links = []) => ({ name: 'MODEL', type: 'MODEL', slot_index: 0, links: links.length ? links : null });
const imageOut = (links = []) => ({ name: 'IMAGE', type: 'IMAGE', slot_index: 0, links: links.length ? links : null });

addNode(1, 'UNETLoader', [0, 0], [400, 90], [{ name: 'unet_name', type: 'COMBO', widget: { name: 'unet_name' }, link: null }], [modelOut()], ['minimax_h3_ref2va_pruned_int8_convrot.safetensors', 'default'], 0);
addNode(2, 'MiniMaxH3SigmaShift', [450, 0], [330, 110], [{ name: 'model', type: 'MODEL', link: null }], [modelOut()], [12, 3], 1);
addNode(3, 'CLIPLoader', [0, 140], [400, 120], [{ name: 'clip_name', type: 'COMBO', widget: { name: 'clip_name' }, link: null }], [{ name: 'CLIP', type: 'CLIP', slot_index: 0, links: null }], ['qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', 'minimax', 'default'], 2);
addNode(4, 'VAELoader', [0, 300], [400, 70], [{ name: 'vae_name', type: 'COMBO', widget: { name: 'vae_name' }, link: null }], [{ name: 'VAE', type: 'VAE', slot_index: 0, links: null }], ['minimax_h3_video_vae_fp16.safetensors'], 3);
addNode(5, 'VAELoader', [0, 400], [400, 70], [{ name: 'vae_name', type: 'COMBO', widget: { name: 'vae_name' }, link: null }], [{ name: 'VAE', type: 'VAE', slot_index: 0, links: null }], ['minimax_h3_audio_vae_fp32.safetensors'], 4);

const mediaNames = [
  ...Array.from({ length: 9 }, (_, i) => `picture_${i + 1}`),
  ...Array.from({ length: 3 }, (_, i) => `video_${i + 1}`),
  ...Array.from({ length: 3 }, (_, i) => `video_audio_${i + 1}`),
  ...Array.from({ length: 3 }, (_, i) => `audio_${i + 1}`),
];
const mediaType = (name) => name.startsWith('picture_') || name.startsWith('video_') ? 'IMAGE' : 'AUDIO';
const builderOutputs = [
  { name: 'prompt', type: 'STRING', slot_index: 0, links: null },
  ...mediaNames.map((name, i) => ({ name, type: mediaType(name), slot_index: i + 1, links: null })),
];
addNode(16, 'MiniMaxH3PromptBuilder', [-500, 1020], [520, 520], [
  { name: 'references', type: 'H3_REFS', link: null },
  { name: 'prompt_text', type: 'STRING', widget: { name: 'prompt_text' }, link: null },
  { name: 'builder_state', type: 'STRING', widget: { name: 'builder_state' }, link: null },
  ...mediaNames.map((name) => ({ name, type: mediaType(name), link: null })),
], builderOutputs, [
  'subject_definitions:\n\nsummary:\n[reference generation] Generate the target video from the supplied reference images while preserving the referenced subjects and environment.\n\nretention_analysis:\n\ndetailed_description:\n\noverall_soundscape:\nNatural synchronized environmental sound matching the described scene.\n\nnon_diegetic_music:\nN/A',
  '{"version":1,"mode":"REF","ref":{"summaryTypes":["reference generation"],"retention":[]}}',
], 5);
addNode(36, 'MiniMaxH3MediaLoader', [-1150, 1020], [520, 260], [
  { name: 'media_state', type: 'STRING', widget: { name: 'media_state' }, link: null },
], [{ name: 'references', type: 'H3_REFS', slot_index: 0, links: null }], ['[]'], 6);

const refInputs = [
  { name: 'clip', type: 'CLIP', link: null },
  { name: 'vae', type: 'VAE', link: null },
  { name: 'audio_vae', type: 'VAE', link: null },
  ...Array.from({ length: 9 }, (_, i) => ({ name: `ref_images.ref_image_${i}`, label: `ref_image_${i}`, localized_name: `ref_images.ref_image_${i}`, shape: 7, type: 'IMAGE', link: null })),
  ...Array.from({ length: 3 }, (_, i) => ({ name: `ref_videos.ref_video_${i}`, label: `ref_video_${i}`, localized_name: `ref_videos.ref_video_${i}`, shape: 7, type: 'IMAGE', link: null })),
  ...Array.from({ length: 3 }, (_, i) => ({ name: `ref_video_audios.ref_video_audio_${i}`, label: `ref_video_audio_${i}`, localized_name: `ref_video_audios.ref_video_audio_${i}`, shape: 7, type: 'AUDIO', link: null })),
  ...Array.from({ length: 3 }, (_, i) => ({ name: `ref_audios.ref_audio_${i}`, label: `ref_audio_${i}`, localized_name: `ref_audios.ref_audio_${i}`, shape: 7, type: 'AUDIO', link: null })),
  { name: 'prompt', type: 'STRING', widget: { name: 'prompt' }, link: null },
  { name: 'width', type: 'INT', widget: { name: 'width' }, link: null },
  { name: 'height', type: 'INT', widget: { name: 'height' }, link: null },
  { name: 'length', type: 'INT', widget: { name: 'length' }, link: null },
  { name: 'ref_image_size', type: 'COMBO', widget: { name: 'ref_image_size' }, link: null },
];
addNode(6, 'MiniMaxH3ReferenceToVideo', [100, 1020], [520, 620], refInputs, [
  { name: 'positive', type: 'CONDITIONING', slot_index: 0, links: null },
  { name: 'LATENT', type: 'LATENT', slot_index: 1, links: null },
], ['Use <Picture 1> as the main subject. Use <Picture 2>, <Picture 3>, and <Picture 4> as character references. Use <Picture 5> for the scene and <Picture 6> for the location. Preserve identity, wardrobe, materials, environment, and lighting. Follow the remaining text as motion and camera direction. Use smooth physically plausible motion, stable geometry, natural temporal continuity, no text, no logos, no watermark.', 1344, 768, 124, 'match'], 12);

addNode(7, 'BasicGuider', [700, 900], [360, 60], [{ name: 'model', type: 'MODEL', link: null }, { name: 'conditioning', type: 'CONDITIONING', link: null }], [{ name: 'GUIDER', type: 'GUIDER', slot_index: 0, links: null }], [], 13);
addNode(8, 'RandomNoise', [700, 1020], [280, 90], [{ name: 'noise_seed', type: 'INT', widget: { name: 'noise_seed' }, link: null }], [{ name: 'NOISE', type: 'NOISE', slot_index: 0, links: null }], [890351274, 'randomize'], 14);
addNode(9, 'KSamplerSelect', [700, 1160], [280, 90], [{ name: 'sampler_name', type: 'COMBO', widget: { name: 'sampler_name' }, link: null }], [{ name: 'SAMPLER', type: 'SAMPLER', slot_index: 0, links: null }], ['res_multistep'], 15);
addNode(10, 'BasicScheduler', [700, 1300], [300, 120], [{ name: 'model', type: 'MODEL', link: null }, { name: 'scheduler', type: 'COMBO', widget: { name: 'scheduler' }, link: null }, { name: 'steps', type: 'INT', widget: { name: 'steps' }, link: null }, { name: 'denoise', type: 'FLOAT', widget: { name: 'denoise' }, link: null }], [{ name: 'SIGMAS', type: 'SIGMAS', slot_index: 0, links: null }], ['simple', 14, 1], 16);
addNode(11, 'SamplerCustomAdvanced', [1050, 1050], [300, 180], [
  { name: 'noise', type: 'NOISE', link: null }, { name: 'guider', type: 'GUIDER', link: null }, { name: 'sampler', type: 'SAMPLER', link: null }, { name: 'sigmas', type: 'SIGMAS', link: null }, { name: 'latent_image', type: 'LATENT', link: null },
], [{ name: 'output', type: 'LATENT', slot_index: 0, links: null }, { name: 'denoised_output', type: 'LATENT', slot_index: 1, links: null }], [], 17);

addNode(30, 'DisableNoise', [1450, 1250], [260, 60], [], [{ name: 'NOISE', type: 'NOISE', slot_index: 0, links: null }], [], 18);
addNode(31, 'KSamplerSelect', [1450, 1350], [280, 90], [{ name: 'sampler_name', type: 'COMBO', widget: { name: 'sampler_name' }, link: null }], [{ name: 'SAMPLER', type: 'SAMPLER', slot_index: 0, links: null }], ['res_multistep'], 19);
addNode(32, 'BasicScheduler', [1450, 1470], [300, 120], [{ name: 'model', type: 'MODEL', link: null }, { name: 'scheduler', type: 'COMBO', widget: { name: 'scheduler' }, link: null }, { name: 'steps', type: 'INT', widget: { name: 'steps' }, link: null }, { name: 'denoise', type: 'FLOAT', widget: { name: 'denoise' }, link: null }], [{ name: 'SIGMAS', type: 'SIGMAS', slot_index: 0, links: null }], ['simple', 6, 1], 20);
addNode(34, 'BasicGuider', [1450, 1050], [360, 60], [{ name: 'model', type: 'MODEL', link: null }, { name: 'conditioning', type: 'CONDITIONING', link: null }], [{ name: 'GUIDER', type: 'GUIDER', slot_index: 0, links: null }], [], 21);
addNode(33, 'MiniMaxH3LatentUpscaleCombined', [1800, 1050], [420, 260], [
  { name: 'samples', type: 'LATENT', link: null }, { name: 'scale_by', type: 'FLOAT', widget: { name: 'scale_by' }, link: null }, { name: 'method', type: 'COMBO', widget: { name: 'method' }, link: null }, { name: 'model', type: 'MODEL', link: null }, { name: 'noise', type: 'NOISE', link: null }, { name: 'sigmas', type: 'SIGMAS', link: null }, { name: 'audio_denoise', type: 'FLOAT', widget: { name: 'audio_denoise' }, link: null }, { name: 'positive', type: 'CONDITIONING', link: null },
], [{ name: 'latent', type: 'LATENT', slot_index: 0, links: null }, { name: 'positive', type: 'CONDITIONING', slot_index: 1, links: null }, { name: 'negative', type: 'CONDITIONING', slot_index: 2, links: null }], [1.5, 'bilinear', 0], 22);
addNode(35, 'SamplerCustomAdvanced', [2300, 1050], [300, 180], [
  { name: 'noise', type: 'NOISE', link: null }, { name: 'guider', type: 'GUIDER', link: null }, { name: 'sampler', type: 'SAMPLER', link: null }, { name: 'sigmas', type: 'SIGMAS', link: null }, { name: 'latent_image', type: 'LATENT', link: null },
], [{ name: 'output', type: 'LATENT', slot_index: 0, links: null }, { name: 'denoised_output', type: 'LATENT', slot_index: 1, links: null }], [], 23);
addNode(12, 'VAEDecode', [2650, 1030], [230, 60], [{ name: 'samples', type: 'LATENT', link: null }, { name: 'vae', type: 'VAE', link: null }], [{ name: 'IMAGE', type: 'IMAGE', slot_index: 0, links: null }], [], 24);
addNode(13, 'VAEDecodeAudio', [2650, 1140], [230, 60], [{ name: 'samples', type: 'LATENT', link: null }, { name: 'vae', type: 'VAE', link: null }], [{ name: 'AUDIO', type: 'AUDIO', slot_index: 0, links: null }], [], 25);
addNode(14, 'CreateVideo', [2950, 1030], [270, 110], [{ name: 'images', type: 'IMAGE', link: null }, { name: 'audio', type: 'AUDIO', link: null }], [{ name: 'VIDEO', type: 'VIDEO', slot_index: 0, links: null }], [24, 8], 26);
addNode(15, 'SaveVideo', [3270, 1030], [330, 110], [{ name: 'video', type: 'VIDEO', link: null }], [{ name: 'video', type: 'VIDEO', links: null }], ['MiniMaxH3/reference_production', 'auto', 'auto'], 27);

const pairs = [
  [1, 0, 2, 0, 'MODEL'], [2, 0, 7, 0, 'MODEL'], [2, 0, 10, 0, 'MODEL'], [2, 0, 32, 0, 'MODEL'], [2, 0, 33, 3, 'MODEL'],
  [3, 0, 6, 0, 'CLIP'], [4, 0, 6, 1, 'VAE'], [5, 0, 6, 2, 'VAE'], [36, 0, 16, 0, 'H3_REFS'], [16, 0, 6, 21, 'STRING'],
  [6, 0, 7, 1, 'CONDITIONING'], [6, 1, 11, 4, 'LATENT'], [7, 0, 11, 1, 'GUIDER'], [8, 0, 11, 0, 'NOISE'], [9, 0, 11, 2, 'SAMPLER'], [10, 0, 11, 3, 'SIGMAS'],
  [11, 1, 33, 0, 'LATENT'], [30, 0, 33, 4, 'NOISE'], [32, 0, 33, 5, 'SIGMAS'], [6, 0, 33, 7, 'CONDITIONING'], [2, 0, 34, 0, 'MODEL'], [33, 1, 34, 1, 'CONDITIONING'], [34, 0, 35, 1, 'GUIDER'], [30, 0, 35, 0, 'NOISE'], [31, 0, 35, 2, 'SAMPLER'], [32, 0, 35, 3, 'SIGMAS'], [33, 0, 35, 4, 'LATENT'],
  [35, 0, 12, 0, 'LATENT'], [4, 0, 12, 1, 'VAE'], [35, 0, 13, 0, 'LATENT'], [5, 0, 13, 1, 'VAE'], [12, 0, 14, 0, 'IMAGE'], [13, 0, 14, 1, 'AUDIO'], [14, 0, 15, 0, 'VIDEO'],
];
for (const [from, fromSlot, to, toSlot, type] of pairs) {
  const id = connect(from, fromSlot, to, toSlot, type);
  const source = nodes.find((n) => n.id === from);
  const target = nodes.find((n) => n.id === to);
  source.outputs[fromSlot].links ??= [];
  source.outputs[fromSlot].links.push(id);
  target.inputs[toSlot].link = id;
}

for (const [fromSlot, toSlot, type] of [
  ...Array.from({ length: 9 }, (_, i) => [i + 1, i + 3, 'IMAGE']),
  ...Array.from({ length: 3 }, (_, i) => [i + 10, i + 12, 'IMAGE']),
  ...Array.from({ length: 3 }, (_, i) => [i + 13, i + 15, 'AUDIO']),
  ...Array.from({ length: 3 }, (_, i) => [i + 16, i + 18, 'AUDIO']),
]) {
  const id = connect(16, fromSlot, 6, toSlot, type);
  nodes.find((n) => n.id === 16).outputs[fromSlot].links = [id];
  nodes.find((n) => n.id === 6).inputs[toSlot].link = id;
}

const workflow = {
  last_node_id: 36,
  last_link_id: linkId,
  nodes,
  links,
  groups: [],
  config: {},
  extra: { ds: { scale: 0.55, offset: [0, 0] } },
  version: 0.4,
};
fs.writeFileSync('public/workflows/minimax-h3-production-reference-t2v-upscale-canvas.json', `${JSON.stringify(workflow, null, 2)}\n`);
