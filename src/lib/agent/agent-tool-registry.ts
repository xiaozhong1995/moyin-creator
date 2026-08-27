import type { ZodType } from 'zod';
import type { AgentContext } from './agent-context';

export type ToolSideEffect = 'read' | 'draft' | 'write';

export interface AgentTool<I, O> {
  name: string;
  description: string;
  sideEffect: ToolSideEffect;
  inputSchema: ZodType<I>;
  outputSchema: ZodType<O>;
  execute(input: I, context: AgentContext): Promise<O>;
}

export class AgentToolRegistry {
  private readonly tools = new Map<string, AgentTool<unknown, unknown>>();

  register<I, O>(tool: AgentTool<I, O>): void {
    if (this.tools.has(tool.name)) throw new Error('Duplicate agent tool: ' + tool.name);
    this.tools.set(tool.name, tool as AgentTool<unknown, unknown>);
  }

  get(name: string): AgentTool<unknown, unknown> {
    const tool = this.tools.get(name);
    if (!tool) throw new Error('UNKNOWN_TOOL: ' + name);
    return tool;
  }

  list(): Array<Pick<AgentTool<unknown, unknown>, 'name' | 'description' | 'sideEffect'>> {
    return [...this.tools.values()].map(({ name, description, sideEffect }) => ({ name, description, sideEffect }));
  }
}
