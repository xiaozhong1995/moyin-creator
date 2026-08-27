export type MemoryCategory = 'world' | 'character' | 'scene' | 'visual' | 'continuity' | 'decision' | 'event';
export type MemoryStatus = 'candidate' | 'confirmed' | 'rejected' | 'archived' | 'conflict';
export type MemoryScope = { projectId: string; episodeIndex?: number; sceneId?: string; characterId?: string };

export interface MemoryRecord {
  id: string;
  projectId: string;
  category: MemoryCategory;
  content: string;
  scope: MemoryScope;
  sourceRef: { type: string; id: string; field?: string };
  confidence: number;
  priority: number;
  status: MemoryStatus;
  validFrom?: number;
  validTo?: number;
  supersedesId?: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  contentHash: string;
}

export interface MemoryConflict {
  id: string;
  memoryIds: string[];
  reason: string;
  status: 'open' | 'resolved';
  resolutionId?: string;
}

export interface MemoryEvent {
  id: string;
  memoryId: string;
  type: 'created' | 'updated' | 'reverted';
  at: number;
  before?: MemoryRecord;
  after: MemoryRecord;
}

export interface MemoryContext {
  records: MemoryRecord[];
  injectedIds: string[];
  truncatedIds: string[];
  text: string;
}
