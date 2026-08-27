export type EventStatus = 'candidate' | 'confirmed' | 'rejected' | 'superseded';

export interface SourceRef {
  chapterId: string;
  startOffset: number;
  endOffset: number;
  quote: string;
}

export interface ChapterEvent {
  id: string;
  chapterId: string;
  order: number;
  title: string;
  participants: Array<{ name: string; characterId?: string }>;
  locations: string[];
  time: string;
  conflict: string;
  action: string;
  result: string;
  foreshadowing: string[];
  importance: 'low' | 'medium' | 'high';
  confidence: number;
  sourceRefs: SourceRef[];
  unsupportedClaims: string[];
  possibleDuplicate?: { eventId: string; reason: string };
  status: EventStatus;
  editedBy: 'ai' | 'user';
  revision: number;
}

export interface EventExtractionRun {
  runId: string;
  chapterId: string;
  sourceHash: string;
  status: 'queued' | 'running' | 'partial' | 'completed' | 'failed' | 'cancelled';
  chunkIds: string[];
  eventIds: string[];
  artifactIds: string[];
  failedChunkIds?: string[];
}
