import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const workflowsDir = path.join(root, 'public', 'workflows');
const contracts = [
  {
    workflowFile: 'minimax-h3-production-t2v-i2v.json',
    bindingFile: 'minimax-h3-production-t2v-i2v-binding.json',
    requiredInputs: [['6', 'prompt'], ['6', 'first_frame'], ['6', 'last_frame'], ['6', 'width'], ['6', 'height'], ['6', 'length'], ['8', 'noise_seed']],
    outputNode: '15',
    api: true,
  },
  {
    workflowFile: 'ltx23-two-step.json',
    bindingFile: 'ltx23-two-step-binding.json',
    requiredInputs: [['2483', 'text'], ['2612', 'text'], ['2004', 'image'], ['3059', 'length'], ['4988', 'value'], ['4989', 'value'], ['4967', 'noise_seed'], ['4832', 'noise_seed']],
    outputNode: '4852',
  },
];

for (const contract of contracts) {
  const workflow = JSON.parse(fs.readFileSync(path.join(workflowsDir, contract.workflowFile), 'utf8'));
  const binding = JSON.parse(fs.readFileSync(path.join(workflowsDir, contract.bindingFile), 'utf8'));
  if (binding.workflowFile !== contract.workflowFile) throw new Error(`${contract.bindingFile}: workflowFile mismatch`);
  for (const [nodeId, inputKey] of contract.requiredInputs) {
    const node = contract.api ? workflow[nodeId] : workflow.nodes?.find((candidate) => String(candidate.id) === nodeId);
    if (!node) throw new Error(`${contract.workflowFile}: missing ${contract.api ? 'API' : 'canvas'} node ${nodeId}`);
    const hasInput = contract.api
      ? Object.prototype.hasOwnProperty.call(node.inputs ?? {}, inputKey)
      : node.inputs?.some((input) => input.name === inputKey)
        || (Array.isArray(node.widgets_values) && ['prompt', 'width', 'height', 'length', 'value', 'noise_seed', 'text', 'image'].includes(inputKey))
        || (inputKey === 'image' && node.type === 'LoadImage');
    if (!hasInput) throw new Error(`${contract.workflowFile}: missing input ${nodeId}.${inputKey}`);
  }
  const outputNode = contract.api ? workflow[contract.outputNode] : workflow.nodes?.find((node) => String(node.id) === contract.outputNode);
  if (!outputNode) throw new Error(`${contract.workflowFile}: missing output node ${contract.outputNode}`);
  const outputs = binding.outputBindings ?? [];
  if (outputs.length !== 1 || outputs[0].nodeId !== contract.outputNode || outputs[0].role !== 'video_result' || outputs[0].kind !== 'video') {
    throw new Error(`${contract.bindingFile}: expected one video_result output`);
  }
}

console.log(`render contract OK: ${contracts.length} builtin workflows`);
