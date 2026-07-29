// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Timeline project store — T15
 * Persists TimelineProject (segments, audio, subtitles) for the active project.
 * Uses milliseconds throughout, distinct from simple-timeline-store (seconds).
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { createProjectScopedStorage } from '@/lib/project-storage';
import type { TimelineProject, AudioTrack, SubtitleCue, TimelineSegment } from '@/lib/render/types';
import { createEmptyTimeline, buildSegmentsFromShots, validateTimeline } from '@/lib/timeline/timeline-builder';
import type { ShotForTimeline, TimelineValidationError } from '@/lib/timeline/timeline-builder';
import { nanoid } from 'nanoid';

interface TimelineProjectState {
  timeline: TimelineProject | null;
  /** All asset IDs known to be available (populated by caller) */
  availableAssetIds: string[];
  validationErrors: TimelineValidationError[];

  // Actions
  initTimeline: (projectId: string) => void;
  resetTimeline: (projectId: string) => void;
  rebuildSegments: (shots: ShotForTimeline[]) => void;
  setAudioTrack: (track: AudioTrack | undefined) => void;
  setSubtitles: (cues: SubtitleCue[]) => void;
  addSubtitle: (cue: Omit<SubtitleCue, 'id'>) => void;
  removeSubtitle: (id: string) => void;
  setFps: (fps: number) => void;
  setResolution: (width: number, height: number) => void;
  setExportStatus: (status: TimelineProject['exportStatus'], error?: string) => void;
  setAvailableAssets: (assetIds: string[]) => void;
  validate: () => TimelineValidationError[];
}

export const useTimelineProjectStore = create<TimelineProjectState>()(
  persist(
    (set, get) => ({
      timeline: null,
      availableAssetIds: [],
      validationErrors: [],

      initTimeline: (projectId) => {
        const { timeline } = get();
        if (timeline?.projectId === projectId) return;
        set({ timeline: createEmptyTimeline(projectId), validationErrors: [] });
      },

      resetTimeline: (projectId) => {
        set({ timeline: createEmptyTimeline(projectId), validationErrors: [] });
      },

      rebuildSegments: (shots) => {
        const { timeline } = get();
        if (!timeline) return;
        const segments = buildSegmentsFromShots(shots);
        set({ timeline: { ...timeline, segments } });
      },

      setAudioTrack: (track) => {
        const { timeline } = get();
        if (!timeline) return;
        set({ timeline: { ...timeline, audioTrack: track } });
      },

      setSubtitles: (cues) => {
        const { timeline } = get();
        if (!timeline) return;
        set({ timeline: { ...timeline, subtitles: cues } });
      },

      addSubtitle: (cue) => {
        const { timeline } = get();
        if (!timeline) return;
        const newCue: SubtitleCue = { ...cue, id: nanoid() };
        set({ timeline: { ...timeline, subtitles: [...timeline.subtitles, newCue] } });
      },

      removeSubtitle: (id) => {
        const { timeline } = get();
        if (!timeline) return;
        set({ timeline: { ...timeline, subtitles: timeline.subtitles.filter((c) => c.id !== id) } });
      },

      setFps: (fps) => {
        const { timeline } = get();
        if (!timeline) return;
        set({ timeline: { ...timeline, fps } });
      },

      setResolution: (width, height) => {
        const { timeline } = get();
        if (!timeline) return;
        set({ timeline: { ...timeline, width, height } });
      },

      setExportStatus: (status, error) => {
        const { timeline } = get();
        if (!timeline) return;
        set({ timeline: { ...timeline, exportStatus: status, exportError: error } });
      },

      setAvailableAssets: (assetIds) => {
        set({ availableAssetIds: assetIds });
      },

      validate: () => {
        const { timeline, availableAssetIds } = get();
        if (!timeline) {
          const err: TimelineValidationError[] = [{ type: 'empty', message: 'Timeline not initialized' }];
          set({ validationErrors: err });
          return err;
        }
        const errors = validateTimeline(timeline, new Set(availableAssetIds));
        set({ validationErrors: errors });
        return errors;
      },
    }),
    {
      name: 'moyin-timeline-project-store',
      storage: createJSONStorage(() => createProjectScopedStorage('timeline-project')),
      partialize: (state) => ({
        timeline: state.timeline,
      }),
    },
  ),
);
