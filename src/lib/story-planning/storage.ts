import { createProjectScopedStorage } from '@/lib/project-storage';

export const storyPlanningStorage = {
  artifacts: createProjectScopedStorage('story-artifacts'),
  planning: createProjectScopedStorage('story-planning'),
  tasks: createProjectScopedStorage('task-center'),
  memory: createProjectScopedStorage('project-memory'),
  novel: createProjectScopedStorage('novel'),
  novelEvents: createProjectScopedStorage('novel-events'),
};
