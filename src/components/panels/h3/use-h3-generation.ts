// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * H3 工作台生成 hook
 *
 * 负责：素材入参化（公网 http(s) URL 优先，否则图片转 base64 内联 / 音频视频走图床）→
 * 调用 H3 云端 API（提交+轮询）→ 结果落盘（saveVideoToLocal）→ 自动入库素材库；
 * 以及提示词二次生成。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useH3Store, getPreviousShot, orderShotsForContinuity, type H3SeriesAnchor, type H3Shot, type H3RefAsset } from '@/stores/h3-store';
import { useProjectStore } from '@/stores/project-store';
import { useMediaStore } from '@/stores/media-store';
import { useCharacterLibraryStore } from '@/stores/character-library-store';
import { usePropsLibraryStore } from '@/stores/props-library-store';
import { useSceneStore } from '@/stores/scene-store';
import { useAppSettingsStore } from '@/stores/app-settings-store';
import { useDirectorStore } from '@/stores/director-store';
import { getStylePrompt } from '@/lib/constants/visual-styles';
import { saveVideoToLocal } from '@/lib/image-storage';
import { getFeatureConfig, getFeatureNotConfiguredMessage } from '@/lib/ai/feature-router';
import { generateH3Video, pollH3TaskResult, type H3KeyManager } from '@/lib/h3/h3-api';
import { generateH3Keyframe } from '@/lib/h3/frame-generation';
import { resolveH3AssetSource, toPersistableHttpUrl } from '@/lib/h3/h3-asset-source';
import { rewriteH3Prompt, describeRefImage, validateH3Prompt, assessH3PromptQuality, H3_FEEDBACK_ISSUES } from '@/lib/h3/prompt-rewriter';
import { extractVideoLastFrame, isStalePrevFrame } from '@/lib/h3/video-frame-extract';

export function useH3Generation() {
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const updateShot = useH3Store((s) => s.updateShot);
  const { addMediaFromUrl, getOrCreateCategoryFolder } = useMediaStore();

  /** 批量生成最大并发路数（云端 ComfyUI 通常限制并发，2 路兼顾速度与稳定；手动逐个点击不受此限） */
  const MAX_CONCURRENT_VIDEO = 2;

  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const frameControllersRef = useRef<Map<string, AbortController>>(new Map());
  /** 正在「检测生成进度」的镜头（防重复点击导致同一任务多次落盘/入库） */
  const resumingRef = useRef<Set<string>>(new Set());
  const isStoppedRef = useRef(false);
  /** 已提示过的质量提示（镜头 id → 消息文本）：同一镜头同一消息不重复弹，避免每次点改写都弹同一条警告 */
  const qualityTipShownRef = useRef<Map<string, string>>(new Map());
  const [isGeneratingAll, setIsGeneratingAll] = useState(false);

  // 组件卸载时中止全部进行中的生成/首尾帧/检测轮询：
  // 否则切页（工作台↔生成配置）或切走板块后，旧轮询循环仍在后台每 3 秒写 videoProgress，
  // 重新进入时 resumeStuckTasks 又发起新检测循环 → 两条循环交错写同一镜头进度 → 进度乱跳（如 6%/40% 来回）
  useEffect(() => {
    return () => {
      controllersRef.current.forEach((c) => c.abort());
      controllersRef.current.clear();
      frameControllersRef.current.forEach((c) => c.abort());
      frameControllersRef.current.clear();
      resumingRef.current.clear();
    };
  }, []);

  const getVideoFolderId = useCallback(
    () => getOrCreateCategoryFolder('ai-video'),
    [getOrCreateCategoryFolder]
  );
  const getImageFolderId = useCallback(
    () => getOrCreateCategoryFolder('ai-image'),
    [getOrCreateCategoryFolder]
  );

  // ==================== 提示词二次生成 ====================

  const rewriteShotPrompt = useCallback(
    async (shot: H3Shot, options?: { anchor?: H3SeriesAnchor | null; issues?: string[] }): Promise<boolean> => {
      if (!shot.sourcePrompt?.trim() && !shot.h3Prompt?.trim()) {
        toast.error(`「${shot.name}」缺少原始提示词，请先填写分镜描述`);
        return false;
      }

      // 链式连续性上下文：按叙事顺序取上一镜；优先级 options.anchor > 项目存储的 anchor
      const h3State = useH3Store.getState();
      const pid = h3State.activeProjectId || activeProjectId;
      const projectShots = pid ? h3State.projects[pid]?.shots || [] : [];
      const prevShot = getPreviousShot(projectShots, shot.id);
      const storedAnchor = pid ? h3State.projects[pid]?.anchor ?? null : null;
      const anchor = options?.anchor !== undefined ? options.anchor : storedAnchor;
      const prevShotCtx =
        prevShot
        && (prevShot.lastFrameDescription?.trim() || prevShot.h3Prompt?.trim() || prevShot.sourcePrompt?.trim())
          ? {
              name: prevShot.name || null,
              lastFrameDescription: prevShot.lastFrameDescription || null,
              lastFrameRefDescription:
                prevShot.refImages.find((a) => a.role === 'prev-frame')?.description || null,
              h3Prompt: prevShot.h3Prompt || null,
              sourcePrompt: prevShot.sourcePrompt || null,
            }
          : undefined;

      // 全能参考模式：为缺少描述的参考图自动识图（内容+作用），回写 store 供用户查看/修改；
      // 识别失败的参考图给用户显式提示（否则角色/场景漂移时无从排查）
      let refImages = shot.refImages;
      if (shot.mode === 'omni' && refImages.some((a) => !a.description?.trim())) {
        let describeFailed = 0;
        const described = await Promise.all(
          refImages.map(async (asset) => {
            if (asset.description?.trim()) return asset;
            const desc = await describeRefImage(asset.dataUrl);
            if (!desc) {
              describeFailed += 1;
              return asset;
            }
            return { ...asset, description: desc };
          })
        );
        refImages = described;
        updateShot(shot.id, { refImages: described });
        if (describeFailed > 0) {
          toast.warning(
            `「${shot.name}」有 ${describeFailed} 张参考图未能自动识别，建议在素材描述中手动填写，否则角色/场景一致性可能漂移`,
            { duration: 8000 }
          );
        }
      }

      updateShot(shot.id, { promptStatus: 'generating', promptError: null });
      try {
        const prompt = await rewriteH3Prompt({
          mode: shot.mode,
          sourcePrompt: shot.sourcePrompt,
          firstFrameDescription: shot.firstFrameDescription,
          lastFrameDescription: shot.lastFrameDescription,
          dialogue: shot.dialogue,
          cameraMovement: shot.cameraMovement,
          ambientSound: shot.ambientSound,
          atmosphere: shot.atmosphere,
          visualAccent: shot.visualAccent,
          feedback: options?.issues ?? null,
          duration: shot.duration,
          refImages: refImages.map((a) => ({
            description: a.description?.trim() || a.fileName || '（内容未知）',
            role: a.role,
          })),
          refAudioDescriptions: shot.refAudios.map((a) => ({
            description: a.description?.trim() || a.fileName || '（内容未知）',
            kind: a.kind === 'video' ? 'video' : 'audio',
          })),
          prevShot: prevShotCtx,
          seriesAnchor: anchor,
        });
        // 版本历史：改写前把上一版留档（去重、最多 10 条），供对比/恢复
        const previous = shot.h3Prompt?.trim();
        const note = options?.issues?.length
          ? `按问题反馈重写：${options.issues.map((c) => H3_FEEDBACK_ISSUES.find((f) => f.code === c)?.label || c).join('、')}`
          : 'AI 改写';
        const promptVersions =
          previous && previous !== prompt.trim()
            ? [...(shot.promptVersions || []).slice(-9), { prompt: previous, note, createdAt: Date.now() }]
            : shot.promptVersions || [];
        updateShot(shot.id, { h3Prompt: prompt, promptStatus: 'completed', promptVersions });
        if (options?.issues?.length) {
          toast.success(`「${shot.name}」已按反馈重新改写，上一版已保留到版本历史`);
        }

        // 硬格式校验仅提示，不阻塞（用户可能手动微调过规范外的内容）
        const violations = validateH3Prompt(
          prompt,
          shot.mode,
          shot.duration,
          refImages.length,
          shot.refAudios.map((a) => ({ kind: a.kind === 'video' ? 'video' : 'audio' }))
        );
        // 内容质量提示（不阻塞）：把 medium 级风险（如音频段的否定式/留白/排程写法，会出机械底噪）
        // 明确告诉用户，比静默生成出问题再排查更省事；改写成功始终给成功反馈——质量提示不再吞掉成功 toast，
        // 且同一镜头同一质量提示只提示一次（否则每次点「改写」都弹同一条，用户会误以为功能报错）。
        const qualityIssues = assessH3PromptQuality(prompt);
        if (violations.length > 0) {
          toast.warning(`「${shot.name}」提示词可能不符合 H3 格式：${violations[0]}。建议在生成前手动检查。`, { duration: 8000 });
        } else {
          if (!options?.issues?.length) {
            toast.success(`「${shot.name}」提示词已按 H3 官方规范改写`);
          }
          if (qualityIssues.length > 0 && !options?.issues?.length) {
            const tip = qualityIssues[0].message;
            if (qualityTipShownRef.current.get(shot.id) !== tip) {
              qualityTipShownRef.current.set(shot.id, tip);
              toast.warning(`「${shot.name}」提示词质量提示：${tip}`, { duration: 8000 });
            }
          } else {
            qualityTipShownRef.current.delete(shot.id);
          }
        }
        return true;
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : '提示词改写失败';
        updateShot(shot.id, { promptStatus: 'error', promptError: msg });
        toast.error(`「${shot.name}」提示词改写失败: ${msg}`);
        return false;
      }
    },
    [activeProjectId, updateShot]
  );

  // ==================== 首尾帧 AI 生成 ====================

  /**
   * 在 H3 板块内直接生成首帧/尾帧图片（不再依赖导演台先出图）：
   * 角色身份锁 + 角色参考图 + 场景背景参考图 + 可选风格锚（导演台 storyboard），
   * 尾帧生成时自动带首帧作为一致性参考；结果落盘（local-image://）并自动入库素材库。
   */
  const generateFrame = useCallback(
    async (shot: H3Shot, target: 'first' | 'last'): Promise<boolean> => {
      const statusKey = target === 'first' ? 'firstFrameGenStatus' : 'lastFrameGenStatus';
      const errorKey = target === 'first' ? 'firstFrameGenError' : 'lastFrameGenError';
      updateShot(shot.id, { [statusKey]: 'generating', [errorKey]: null } as Partial<H3Shot>);
      const controller = new AbortController();
      frameControllersRef.current.set(shot.id, controller);

      try {
        // 项目角色/场景（跟随资源分享设置）
        const h3State = useH3Store.getState();
        const pid = h3State.activeProjectId || activeProjectId;
        const projectShots = pid ? h3State.projects[pid]?.shots || [] : [];
        const allCharacters = useCharacterLibraryStore.getState().characters;
        const allScenes = useSceneStore.getState().scenes;
        const allProps = usePropsLibraryStore.getState().items;
        const { resourceSharing } = useAppSettingsStore.getState();
        const projectCharacters = resourceSharing.shareCharacters
          ? allCharacters
          : allCharacters.filter((c) => c.projectId === activeProjectId);
        const projectScenes = resourceSharing.shareScenes
          ? allScenes
          : allScenes.filter((s) => s.projectId === activeProjectId);

        // 风格锚 + 全局角色兜底图（来自导演台 storyboard 配置）
        const directorState = useDirectorStore.getState();
        const storyboardConfig = pid ? directorState.projects[pid]?.storyboardConfig : null;
        const stylePrompt = shot.stylePrompt
          || (storyboardConfig?.visualStyleId ? getStylePrompt(storyboardConfig.visualStyleId) : storyboardConfig?.styleTokens?.join(', '))
          || undefined;
        const fallbackCharacterRefs = storyboardConfig?.characterReferenceImages || [];

        const ordered = orderShotsForContinuity(projectShots);
        const shotIndex = ordered.findIndex((s) => s.id === shot.id);

        const result = await generateH3Keyframe({
          target,
          shot: {
            name: shot.name,
            sourcePrompt: shot.sourcePrompt,
            firstFrameDescription: shot.firstFrameDescription,
            lastFrameDescription: shot.lastFrameDescription,
            characterIds: shot.characterIds,
            characterVariationMap: shot.characterVariationMap,
            propIds: shot.propIds,
            sceneLibraryId: shot.sceneLibraryId,
            viewpointId: shot.viewpointId,
            subViewId: shot.subViewId,
            endFrameSceneLibraryId: shot.endFrameSceneLibraryId,
            endFrameViewpointId: shot.endFrameViewpointId,
            endFrameSubViewId: shot.endFrameSubViewId,
            resolution: shot.resolution,
            aspectRatio: shot.aspectRatio,
            stylePrompt: shot.stylePrompt,
            firstFrameUrl: shot.firstFrameUrl,
            firstFrameHttpUrl: shot.firstFrameHttpUrl,
            keyframeReferenceImages: shot.keyframeReferenceImages,
          },
          characters: projectCharacters,
          scenes: projectScenes,
          props: allProps,
          stylePrompt,
          fallbackCharacterRefs,
          shotOrdinal: shotIndex >= 0 ? shotIndex : shot.createdAt % 10000,
          signal: controller.signal,
        });

        if (controller.signal.aborted) return false;

        // 写回镜头：落盘路径 + 图床 URL + 生成状态
        if (target === 'first') {
          updateShot(shot.id, {
            firstFrameUrl: result.localPath,
            firstFrameHttpUrl: result.httpUrl,
            firstFrameGenStatus: 'completed',
            firstFrameGenError: null,
          });
        } else {
          updateShot(shot.id, {
            lastFrameUrl: result.localPath,
            lastFrameHttpUrl: result.httpUrl,
            lastFrameGenStatus: 'completed',
            lastFrameGenError: null,
          });
        }

        // 自动入库素材库（与导演台行为一致，可在其他板块复用）
        try {
          addMediaFromUrl({
            url: result.localPath,
            name: `${shot.name} - ${target === 'first' ? '首帧' : '尾帧'}`,
            type: 'image',
            source: 'ai-image',
            folderId: getImageFolderId(),
            projectId: activeProjectId || undefined,
          });
        } catch (e) {
          console.warn('[H3] Failed to auto-save keyframe to library:', e);
        }

        toast.success(`「${shot.name}」${target === 'first' ? '首帧' : '尾帧'}生成完成，已保存到素材库`);
        return true;
      } catch (e: unknown) {
        const err = e instanceof Error ? e : new Error(String(e));
        if (err.message === '用户已取消' || err.name === 'AbortError' || controller.signal.aborted) {
          updateShot(shot.id, { [statusKey]: 'idle' } as Partial<H3Shot>);
          console.log('[H3] Keyframe generation cancelled:', shot.name, target);
        } else {
          const msg = err.message || `${target === 'first' ? '首帧' : '尾帧'}生成失败`;
          updateShot(shot.id, { [statusKey]: 'error', [errorKey]: msg } as Partial<H3Shot>);
          toast.error(`「${shot.name}」${target === 'first' ? '首帧' : '尾帧'}生成失败: ${msg}`);
        }
        return false;
      } finally {
        frameControllersRef.current.delete(shot.id);
      }
    },
    [activeProjectId, addMediaFromUrl, getImageFolderId, updateShot]
  );

  // ==================== 视频生成 ====================

  /** 视频落盘 + 自动入库素材库 + 状态回写（生成流程与重启恢复流程共用） */
  const finalizeShotVideo = useCallback(
    async (shot: H3Shot, url: string, taskId: string): Promise<string> => {
      // 去重：同一任务已落盘收尾过（例如重复点「检测生成进度」/ 自动恢复重复触发）
      // 不再重复下载本地文件、不再重复入库素材库
      if (shot.videoUrl && shot.videoStatus === 'completed' && (shot.taskId === taskId || shot.videoMediaId)) {
        console.log(`[H3] Task ${taskId} already finalized, skipping re-save`);
        return shot.videoUrl;
      }
      let finalUrl = url;
      try {
        finalUrl = await saveVideoToLocal(url, `h3_${shot.name}_${Date.now()}.mp4`);
        console.log('[H3] Video saved locally:', finalUrl);
      } catch (e) {
        console.warn('[H3] Failed to save video locally, using remote URL:', e);
      }
      const mediaId = addMediaFromUrl({
        url: finalUrl,
        name: `${shot.name} - H3视频`,
        type: 'video',
        source: 'ai-video',
        thumbnailUrl: shot.firstFrameUrl || shot.refImages[0]?.dataUrl || undefined,
        duration: shot.duration,
        folderId: getVideoFolderId(),
        projectId: activeProjectId || undefined,
      });
      updateShot(shot.id, {
        videoStatus: 'completed',
        videoProgress: 100,
        videoUrl: finalUrl,
        videoMediaId: mediaId,
        taskId,
      });
      return finalUrl;
    },
    [activeProjectId, addMediaFromUrl, getVideoFolderId, updateShot]
  );

  // ==================== 任务恢复（重启/切页后卡住的"生成中"任务） ====================

  /** 重新检测某个生成中任务在云端的真实状态并收口：完成→落盘入库；失败/丢失→标错 */
  const resumeShotTask = useCallback(
    async (shot: H3Shot) => {
      // 并发保护：同一镜头已有检测在跑时忽略重复点击（否则会多次落盘/入库同一任务）
      if (resumingRef.current.has(shot.id)) {
        toast.info(`「${shot.name}」正在检测中，请稍候`);
        return;
      }
      // 生成循环本身在跑时无需检测（本地轮询活跃，检测会造成进度交错乱跳）
      if (controllersRef.current.has(shot.id)) {
        toast.info(`「${shot.name}」正在生成中（本地轮询活跃），无需检测`);
        return;
      }
      if (!shot.taskId) {
        // 任务号在重启前未持久化（旧版只在完成时写 taskId）→ 云端结果无法找回，明确标错而不是静默复位
        updateShot(shot.id, {
          videoStatus: 'error',
          videoError: '应用重启时丢失任务号，云端结果无法找回，请点击「重新生成」',
          videoProgress: 0,
        });
        toast.error(`「${shot.name}」任务号丢失，无法恢复进度，请重新生成`);
        return;
      }
      const featureConfig = getFeatureConfig('h3_video');
      if (!featureConfig) {
        updateShot(shot.id, { videoStatus: 'error', videoError: getFeatureNotConfiguredMessage('h3_video') });
        return;
      }
      // 检测循环纳入 AbortController（放进 controllersRef）：
      // 「停止生成」/切页卸载能停掉检测；且检测期间点「生成」会被并发保护正确拦截
      const controller = new AbortController();
      controllersRef.current.set(shot.id, controller);
      resumingRef.current.add(shot.id);
      try {
        const result = await pollH3TaskResult(shot.taskId, {
          baseUrl: featureConfig.baseUrl,
          apiKey: featureConfig.apiKey,
          keyManager: featureConfig.keyManager as H3KeyManager | undefined,
          signal: controller.signal,
          onProgress: (p) => updateShot(shot.id, { videoProgress: p }),
        });
        if (result.status === 'completed' && result.url) {
          await finalizeShotVideo(shot, result.url, shot.taskId);
          toast.success(`「${shot.name}」任务已完成，视频已保存到素材库`);
        } else {
          updateShot(shot.id, {
            videoStatus: 'error',
            videoError: result.error || '任务已结束（未成功）',
            videoProgress: 0,
          });
          toast.error(`「${shot.name}」任务未成功: ${result.error || '未知原因'}`);
        }
      } catch (e: unknown) {
        const err = e instanceof Error ? e : new Error(String(e));
        // 被「停止生成」/切页卸载中止：云端任务不受影响，保持生成中以便稍后重新检测
        if (err.message === '用户已取消' || err.name === 'AbortError') return;
        updateShot(shot.id, { videoStatus: 'error', videoError: err.message });
        toast.error(`「${shot.name}」任务检测失败: ${err.message}`);
      } finally {
        controllersRef.current.delete(shot.id);
        resumingRef.current.delete(shot.id);
      }
    },
    [finalizeShotVideo, updateShot]
  );

  /** 手动结束一个卡住的生成中任务（云端任务不受影响，仅本地复位以便重新生成） */
  const cancelShotTask = useCallback(
    (shot: H3Shot) => {
      updateShot(shot.id, { videoStatus: 'idle', videoProgress: 0, videoError: null, taskId: null });
      toast.info(`「${shot.name}」任务已结束，可重新生成`);
    },
    [updateShot]
  );

  /** 启动/进入 H3 工作台时，自动恢复当前项目所有"生成中"但已无本地轮询的任务 */
  const resumeStuckTasks = useCallback(() => {
    const h3State = useH3Store.getState();
    const pid = h3State.activeProjectId;
    if (!pid) return;
    const stuck = (h3State.projects[pid]?.shots || []).filter((s) => s.videoStatus === 'generating');
    if (stuck.length === 0) return;
    console.warn(`[H3] Detected ${stuck.length} stuck generating task(s), resuming detection...`);
    stuck.forEach((shot) => { void resumeShotTask(shot); });
  }, [resumeShotTask]);

  const generateShot = useCallback(
    async (shot: H3Shot): Promise<boolean> => {
      // 并发保护：同一镜头已有生成/检测轮询在跑时忽略重复触发
      // （否则会出现两条循环交错写 videoProgress → 进度乱跳，且重复提交任务）
      if (controllersRef.current.has(shot.id) || resumingRef.current.has(shot.id)) {
        toast.info(`「${shot.name}」已在生成/检测中，请稍候`);
        return false;
      }
      const featureConfig = getFeatureConfig('h3_video');
      if (!featureConfig) {
        toast.error('请先在「生成配置」页绑定 H3 视频生成服务');
        return false;
      }

      updateShot(shot.id, { videoStatus: 'generating', videoProgress: 0, videoError: null });
      const controller = new AbortController();
      controllersRef.current.set(shot.id, controller);

      try {
        // 1. 素材入参化：公网 URL 优先，图片就地转 base64 内联（无需图床）
        let firstFrameUrl: string | undefined;
        let lastFrameUrl: string | undefined;
        const refImageUrls: string[] = [];
        const refAudioUrls: string[] = [];

        // 上一镜（按叙事顺序）：用于承接锚清洗
        const h3GenState = useH3Store.getState();
        const h3GenPid = h3GenState.activeProjectId || activeProjectId;
        const prevShot = h3GenPid ? getPreviousShot(h3GenState.projects[h3GenPid]?.shots || [], shot.id) : null;

        if (shot.mode === 'frames') {
          if (!shot.firstFrameUrl && !shot.firstFrameHttpUrl) {
            throw new Error('首尾帧模式需要先上传首帧图片');
          }
          if (!shot.lastFrameUrl && !shot.lastFrameHttpUrl) {
            throw new Error('首尾帧模式需要先上传尾帧图片');
          }
          const first = await resolveH3AssetSource(
            { dataUrl: shot.firstFrameUrl, httpUrl: shot.firstFrameHttpUrl },
            // 优先上传图床转公网 URL：云端工作流对超大 base64 请求体会报"参数值非法"；图床不可用时自动回退 base64
            { kind: 'image', preferUpload: true, uploadName: `h3_first_${Date.now()}` }
          );
          const last = await resolveH3AssetSource(
            { dataUrl: shot.lastFrameUrl, httpUrl: shot.lastFrameHttpUrl },
            { kind: 'image', preferUpload: true, uploadName: `h3_last_${Date.now()}` }
          );
          firstFrameUrl = first.value;
          lastFrameUrl = last.value;
          // base64 内联不回写 httpUrl（避免持久化膨胀），同时清掉历史遗留的本地路径脏数据
          updateShot(shot.id, {
            firstFrameHttpUrl: toPersistableHttpUrl(first),
            lastFrameHttpUrl: toPersistableHttpUrl(last),
          });
        } else {
          if (shot.refImages.length === 0) {
            throw new Error('全能参考模式至少需要 1 张参考图（接口 ref_image_0 必填），参考音频/视频可选');
          }
          // 承接锚清洗（修复"尾帧=首帧"占位）：prev-frame 与上一镜首帧同图时，
          // 有上一镜视频 → 替换为【实际尾帧】（保持数组位置，提示词 <Picture N> 编号不变）；
          // 无视频/提取失败 → 移除并提示重新改写对齐编号
          let refImages = shot.refImages;
          if (prevShot && shot.refImages.some((a) => a.role === 'prev-frame')) {
            const prevFirstUrl = (prevShot.firstFrameUrl || prevShot.firstFrameHttpUrl || '').trim();
            if (prevFirstUrl) {
              const hasStale = shot.refImages.some(
                (a) => a.role === 'prev-frame' && isStalePrevFrame(a.dataUrl, a.httpUrl, prevFirstUrl)
              );
              if (hasStale) {
                const sanitized: H3RefAsset[] = [];
                let replaced = 0;
                let removed = 0;
                for (const asset of shot.refImages) {
                  if (asset.role !== 'prev-frame' || !isStalePrevFrame(asset.dataUrl, asset.httpUrl, prevFirstUrl)) {
                    sanitized.push(asset);
                    continue;
                  }
                  if (prevShot.videoUrl?.trim()) {
                    const extracted = await extractVideoLastFrame(prevShot.videoUrl);
                    if (extracted) {
                      sanitized.push({
                        ...asset,
                        dataUrl: extracted,
                        httpUrl: null,
                        fileName: `上一镜尾帧(实际)·${prevShot.name}`,
                        description: `「${prevShot.name}」上一镜视频实际尾帧（承接锚点）`,
                      });
                      replaced += 1;
                    } else {
                      removed += 1;
                    }
                  } else {
                    removed += 1;
                  }
                }
                if (replaced > 0 || removed > 0) {
                  refImages = sanitized;
                  updateShot(shot.id, { refImages: sanitized });
                  if (removed > 0) {
                    toast.warning(
                      `「${shot.name}」${removed} 个无效的上一镜尾帧引用已移除（尾帧=首帧占位且无法提取实际尾帧），建议重新「AI 改写」提示词以对齐参考图编号`,
                      { duration: 8000 }
                    );
                  } else if (replaced > 0) {
                    console.log(`[H3] ${shot.name}: 上一镜尾帧占位已替换为实际尾帧 ×${replaced}`);
                  }
                }
              }
            }
          }
          const updatedImages = [...refImages];
          for (let i = 0; i < updatedImages.length; i++) {
            const asset = updatedImages[i];
            try {
              const resolved = await resolveH3AssetSource(
                { dataUrl: asset.dataUrl, httpUrl: asset.httpUrl },
                { kind: 'image', preferUpload: true, uploadName: `h3_img${i}_${Date.now()}` }
              );
              updatedImages[i] = { ...asset, httpUrl: toPersistableHttpUrl(resolved) };
              refImageUrls.push(resolved.value);
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              throw new Error(`参考图 ${i + 1} 不可用: ${msg}`);
            }
          }
          const updatedAudios = [...shot.refAudios];
          for (let i = 0; i < updatedAudios.length; i++) {
            const asset = updatedAudios[i];
            try {
              // 官方接口要求视频/音频参数为 URL 或 base64，MIME 必须是
              // [audio/mpeg, audio/wav, audio/mp4, audio/flac]（视频 MP4 用 audio/mp4）。
              // 图床不保证该 MIME（图片床返回 video/mp4 → 参数值非法），故一律 base64 内联，
              // MIME 由 resolveH3AssetSource 规范化保证（见 normalizeAudioDataUrl）。
              const resolved = await resolveH3AssetSource(
                { dataUrl: asset.dataUrl, httpUrl: asset.httpUrl },
                {
                  kind: asset.kind === 'video' ? 'video' : 'audio',
                  preferUpload: false,
                  uploadName: `h3_aud${i}_${Date.now()}`,
                }
              );
              updatedAudios[i] = { ...asset, httpUrl: toPersistableHttpUrl(resolved) };
              refAudioUrls.push(resolved.value);
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              throw new Error(`参考音频/视频 ${i + 1} 不可用: ${msg}`);
            }
          }
          updateShot(shot.id, { refImages: updatedImages, refAudios: updatedAudios });
        }

        // 2. 调用 H3 云端 API（提交 + 轮询）
        const prompt = (shot.h3Prompt || '').trim() || (shot.sourcePrompt || '').trim();
        if (!prompt) {
          throw new Error('提示词为空，请先填写分镜描述或执行提示词改写');
        }

        // 格式提醒（不阻塞）：H3 对提示词格式有硬性要求
        const fmtViolations = validateH3Prompt(
          prompt,
          shot.mode,
          shot.duration,
          shot.refImages.length,
          shot.refAudios.map((a) => ({ kind: a.kind === 'video' ? 'video' : 'audio' }))
        );
        if (fmtViolations.length > 0) {
          toast.warning(`「${shot.name}」提示词可能不符合 H3 格式（${fmtViolations[0]}），仍将继续生成`, { duration: 6000 });
        }

        const { url, taskId, notice } = await generateH3Video(
          {
            mode: shot.mode,
            prompt,
            duration: shot.duration,
            resolution: shot.resolution,
            seed: shot.seed,
            firstFrameUrl,
            lastFrameUrl,
            refImageUrls,
            refAudioUrls,
          },
          {
            onProgress: (p) => updateShot(shot.id, { videoProgress: p }),
            // 提交成功立刻持久化 taskId：应用中途重启时，靠它恢复云端进度检测
            onTaskId: (taskId) => updateShot(shot.id, { taskId }),
            signal: controller.signal,
          }
        );
        if (notice) {
          toast.warning(`「${shot.name}」${notice}`, { duration: 8000 });
        }

        // 3. 落盘 + 自动入库素材库 + 状态回写
        await finalizeShotVideo(shot, url, taskId);
        toast.success(`「${shot.name}」视频生成完成，已保存到素材库`);
        return true;
      } catch (e: unknown) {
        const err = e instanceof Error ? e : new Error(String(e));
        if (err.message === '用户已取消' || err.name === 'AbortError') {
          updateShot(shot.id, { videoStatus: 'idle', videoProgress: 0 });
          console.log('[H3] Generation cancelled:', shot.name);
        } else {
          const msg = err.message || '视频生成失败';
          updateShot(shot.id, { videoStatus: 'error', videoError: msg });
          toast.error(`「${shot.name}」生成失败: ${msg}`);
        }
        return false;
      } finally {
        controllersRef.current.delete(shot.id);
      }
    },
    [finalizeShotVideo, updateShot, activeProjectId]
  );

  // ==================== 批量操作 ====================

  const generateAll = useCallback(
    async (shots: H3Shot[]): Promise<void> => {
      const pending = shots.filter((s) => s.videoStatus !== 'completed' && s.videoStatus !== 'generating');
      if (pending.length === 0) {
        toast.info('没有待生成的镜头');
        return;
      }

      // 共享 seed（配置开启时）：批量生成统一随机 seed，稳定整体影调；单镜头生成不受影响
      const h3State = useH3Store.getState();
      const pid = h3State.activeProjectId || activeProjectId;
      const config = pid ? h3State.projects[pid]?.config : null;
      if (config?.continuity?.shareSeed) {
        const baseSeed = Math.floor(Math.random() * 999999999);
        pending.forEach((shot) => updateShot(shot.id, { seed: baseSeed }));
        console.log(`[H3] Shared seed for batch: ${baseSeed}`);
      }

      setIsGeneratingAll(true);
      try {
        // 并行批量生成：最多 MAX_CONCURRENT_VIDEO 个镜头同时提交（云端通常限制并发，2 路兼顾速度与稳定）
        let cursor = 0;
        const worker = async () => {
          while (cursor < pending.length) {
            if (isStoppedRef.current) break;
            const shot = pending[cursor++];
            // 快照后可能已被用户手动点开/已完成 → 跳过（generateShot 内部也有并发保护兜底）
            if (shot.videoStatus === 'generating' || shot.videoStatus === 'completed') continue;
            await generateShot(shot);
          }
        };
        const workers = Array.from({ length: Math.min(MAX_CONCURRENT_VIDEO, pending.length) }, worker);
        await Promise.all(workers);
      } finally {
        isStoppedRef.current = false;
        setIsGeneratingAll(false);
      }
    },
    [activeProjectId, generateShot, updateShot]
  );

  const stopAll = useCallback((): void => {
    isStoppedRef.current = true;
    controllersRef.current.forEach((c) => c.abort());
    controllersRef.current.clear();
    frameControllersRef.current.forEach((c) => c.abort());
    frameControllersRef.current.clear();
    toast.info('已停止全部 H3 生成任务');
  }, []);

  return {
    generateShot,
    generateAll,
    stopAll,
    rewriteShotPrompt,
    generateFrame,
    resumeShotTask,
    cancelShotTask,
    resumeStuckTasks,
    isGeneratingAll,
  };
}
