// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

import { useMemo } from 'react';
import { useProjectStore } from '@/stores/project-store';
import { useActiveScriptProject } from '@/stores/script-store';
import { useCharacterLibraryStore } from '@/stores/character-library-store';
import { useSceneStore } from '@/stores/scene-store';
import { useActiveDirectorProject } from '@/stores/director-store';
import { useSClassStore } from '@/stores/sclass-store';
import { useH3Store } from '@/stores/h3-store';
import { useSimpleTimelineStore } from '@/stores/simple-timeline-store';
import { useAppSettingsStore } from '@/stores/app-settings-store';
import { useMediaPanelStore } from '@/stores/media-panel-store';
import {
  computeProjectPipelineStatus,
  type ProjectPipelineStatus,
} from '@/lib/workflow/pipeline-status';

export function useProjectPipeline(): ProjectPipelineStatus {
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const scriptProject = useActiveScriptProject();
  const characters = useCharacterLibraryStore((s) => s.characters);
  const scenes = useSceneStore((s) => s.scenes);
  const directorProject = useActiveDirectorProject();
  const sclassProjects = useSClassStore((s) => s.projects);
  const h3Projects = useH3Store((s) => s.projects);
  const timelineClips = useSimpleTimelineStore((s) => s.clips);
  const resourceSharing = useAppSettingsStore((s) => s.resourceSharing);
  const activeEpisodeIndex = useMediaPanelStore((s) => s.activeEpisodeIndex);
  const preferredProductionTab = useMediaPanelStore((s) => s.preferredProductionTab);

  return useMemo(() => {
    const libraryCharacters = resourceSharing.shareCharacters
      ? characters
      : activeProjectId
        ? characters.filter((c) => c.projectId === activeProjectId)
        : [];

    const libraryScenes = resourceSharing.shareScenes
      ? scenes
      : activeProjectId
        ? scenes.filter((s) => s.projectId === activeProjectId)
        : [];

    const sclassShotGroups = activeProjectId
      ? sclassProjects[activeProjectId]?.shotGroups || []
      : [];
    const h3Shots = activeProjectId
      ? h3Projects[activeProjectId]?.shots || []
      : [];

    return computeProjectPipelineStatus({
      scriptData: scriptProject?.scriptData || null,
      shots: scriptProject?.shots || [],
      episodeRawScripts: scriptProject?.episodeRawScripts || [],
      activeEpisodeIndex,
      libraryCharacters,
      libraryScenes,
      directorSplitScenes: directorProject?.splitScenes || [],
      sclassShotGroups,
      h3Shots,
      timelineClips,
      preferredProductionTab,
    });
  }, [
    activeProjectId,
    scriptProject?.scriptData,
    scriptProject?.shots,
    scriptProject?.episodeRawScripts,
    activeEpisodeIndex,
    characters,
    scenes,
    resourceSharing.shareCharacters,
    resourceSharing.shareScenes,
    directorProject?.splitScenes,
    sclassProjects,
    h3Projects,
    timelineClips,
    preferredProductionTab,
  ]);
}
