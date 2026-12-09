import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { createProjectScopedStorage } from '@/lib/project-storage';
import { DEFAULT_PLANNING_PROFILE, type PlanningProfile } from '@/lib/story-planning/profile';
import type { ShotPlanningRun } from '@/lib/story-planning/types';
import type { SkillBinding } from '@/types/skill';

export type StoryPlanningMode = 'legacy' | 'ai-plan' | 'ai-plan-with-review';

interface StoryPlanningState {
  activeProjectId: string | null;
  mode: StoryPlanningMode;
  profile: PlanningProfile;
  runs: Record<string, ShotPlanningRun>;
  skillBindings: Record<string, SkillBinding>;
  setMode: (mode: StoryPlanningMode) => void;
  setProfile: (patch: Partial<PlanningProfile>) => void;
  resetProfile: () => void;
  upsertRun: (run: ShotPlanningRun) => void;
  getRun: (runId: string) => ShotPlanningRun | undefined;
  removeRun: (runId: string) => void;
  setSkillBinding: (id: string, binding: SkillBinding | undefined) => void;
}

export const useStoryPlanningStore = create<StoryPlanningState>()(
  persist(
    (set, get) => ({
      activeProjectId: null,
      mode: 'ai-plan-with-review',
      profile: { ...DEFAULT_PLANNING_PROFILE },
      runs: {},
      skillBindings: {},
      setMode: mode => set({ mode }),
      setProfile: patch => set(state => ({
        profile: { ...DEFAULT_PLANNING_PROFILE, ...state.profile, ...patch },
      })),
      resetProfile: () => set({ profile: { ...DEFAULT_PLANNING_PROFILE } }),
      upsertRun: run => set(state => ({ runs: { ...state.runs, [run.runId]: run } })),
      getRun: runId => get().runs[runId],
      removeRun: runId => set(state => {
        const runs = { ...state.runs };
        delete runs[runId];
        return { runs };
      }),
      setSkillBinding: (id, binding) => set(state => {
        const skillBindings = { ...state.skillBindings };
        if (binding) skillBindings[id] = binding;
        else delete skillBindings[id];
        return { skillBindings };
      }),
    }),
    {
      name: 'moyin-story-planning',
      storage: createJSONStorage(() => createProjectScopedStorage('story-planning')),
      partialize: state => ({
        activeProjectId: state.activeProjectId,
        mode: state.mode,
        profile: state.profile,
        runs: state.runs,
        skillBindings: state.skillBindings,
      }),
    },
  ),
);
