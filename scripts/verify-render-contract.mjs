import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const workflowsDir = path.join(root, 'public', 'workflows');
const workflow = JSON.parse(fs.readFileSync(path.join(workflowsDir, 'ltx23-aniflow-shot-api.json'), 'utf8'));
const binding = JSON.parse(fs.readFileSync(path.join(workflowsDir, 'ltx23-aniflow-shot-binding.json'), 'utf8'));

if (binding.workflowFile !== 'ltx23-aniflow-shot-api.json') throw new Error('binding workflowFile does not match builtin workflow');
if (binding.version !== '1.0.0') throw new Error('builtin workflow version changed without updating contract');

const requiredBindings = [
  ['imageNodeId', 'imageInputKey'], ['startFrameNodeId', 'startFrameInputKey'],
  ['endFrameNodeId', 'endFrameInputKey'], ['motionNodeId', 'motionInputKey'],
  ['durationNodeId', 'durationInputKey'],
];
for (const [nodeKey, inputKey] of requiredBindings) {
  const nodeId = binding.bindings?.[nodeKey];
  const input = binding.bindings?.[inputKey];
  if (!nodeId || !input) throw new Error(`missing binding ${nodeKey}/${inputKey}`);
  if (!workflow[nodeId]) throw new Error(`binding node ${nodeId} is absent from workflow`);
  if (!workflow[nodeId].inputs || !(input in workflow[nodeId].inputs)) throw new Error(`binding input ${nodeId}.${input} is absent from workflow`);
}

const roles = new Set((binding.imageSlots ?? []).map((slot) => slot.role));
for (const role of ['main', 'start_frame', 'end_frame', 'scene', 'location', 'character_reference']) {
  if (!roles.has(role)) throw new Error(`missing image slot role ${role}`);
}

const outputBindings = binding.outputBindings ?? [];
const videoOutputs = outputBindings.filter((output) => output.role === 'video_result');
if (videoOutputs.length !== 1 || videoOutputs[0].kind !== 'video') throw new Error('expected exactly one video_result/video output binding');
for (const output of outputBindings) {
  if (!workflow[output.nodeId]) throw new Error(`output node ${output.nodeId} is absent from workflow`);
}

console.log(`render contract OK: ${(binding.imageSlots ?? []).length} image slots, ${outputBindings.length} declared outputs`);
