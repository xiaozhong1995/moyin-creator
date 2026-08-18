// Node 环境下为 zustand persist 提供内存版 localStorage。
// 必须作为测试文件的第一条 import：在 store 模块求值前设置 globalThis.localStorage，
// 否则 script-store / api-config-store 等 persist 存储会在导入时崩溃。
const memory = new Map<string, string>();

(globalThis as Record<string, unknown>).localStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => { memory.set(key, String(value)); },
  removeItem: (key: string) => { memory.delete(key); },
  clear: () => { memory.clear(); },
  key: (index: number) => Array.from(memory.keys())[index] ?? null,
  get length(): number { return memory.size; },
};
