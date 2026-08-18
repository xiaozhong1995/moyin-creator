// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * Scene Prompt Generator
 * 
 * Generates prompts for split scenes.
 * 
 * Strategy:
 * 1. If scene has text descriptions (actionSummary, cameraMovement, dialogue),
 *    generate prompts directly from text WITHOUT calling any API.
 * 2. Only fall back to Vision API when scene has NO text descriptions.
 * 
 * Three-tier prompt system:
 * 1. Image Prompt (首帧提示词) - Static description for first frame image generation
 * 2. End Frame Prompt (尾帧提示词) - Static description for end frame (if needed)
 * 3. Video Prompt (视频提示词) - Dynamic action description for video generation
 * 
 * Also determines whether each scene needs an end frame based on:
 * - Large position changes (walk in/out, transformation)
 * - Camera movements (360 rotation, dolly, pan)
 * - Scene transitions
 */

export interface ScenePromptRequest {
  storyboardImage: string; // Base64 or URL
  storyPrompt: string;
  scenes: Array<{
    id: number;
    row: number;
    col: number;
    // Optional: existing script data for better context
    actionSummary?: string;
    cameraMovement?: string;
    dialogue?: string;
    duration?: number;
    shotSize?: string | null;
    visualDescription?: string;
    characterBlocking?: string;
    cameraPosition?: string;
    visualFocus?: string;
    rhythm?: string;
    ambientSound?: string;
    soundEffectText?: string;
    soundEffects?: string[];
    emotionTags?: string[];
    lightingStyle?: string;
    lightingDirection?: string;
    colorTemperature?: string;
    lightingNotes?: string;
    depthOfField?: string;
    focusTarget?: string;
    focusTransition?: string;
    cameraRig?: string;
    movementSpeed?: string;
    backgroundMusic?: string;
    audioAmbientEnabled?: boolean;
    audioSfxEnabled?: boolean;
    audioDialogueEnabled?: boolean;
    audioBgmEnabled?: boolean;
    // Additional scene description fields
    sceneName?: string;
    sceneLocation?: string;
    sceneDescription?: string;
  }>;
  apiKey: string;
  provider?: string;
  baseUrl?: string;
  model?: string;
}

/**
 * Generated prompts for a single scene with three-tier structure
 */
export interface GeneratedPrompt {
  id: number;
  
  // === 首帧提示词 (First Frame - Static) ===
  // For image generation: composition, lighting, character appearance, starting pose
  imagePrompt: string;      // English
  imagePromptZh: string;    // Chinese
  
  // === 尾帧提示词 (End Frame - Static) ===
  // For image generation: ending pose, position after movement
  needsEndFrame: boolean;   // Whether this scene needs an end frame
  endFramePrompt: string;   // English (empty if not needed)
  endFramePromptZh: string; // Chinese (empty if not needed)
  endFrameReason?: string;  // Why end frame is needed (for debugging)
  
  // === 视频提示词 (Video Action - Dynamic) ===
  // For video generation: action process, camera movement, atmosphere change
  videoPrompt: string;      // English
  videoPromptZh: string;    // Chinese
  
  // Legacy compatibility (maps to videoPrompt)
  prompt: string;
  promptZh: string;
  action?: string;
  camera?: string;
}

/**
 * Check if a scene has enough text description to skip Vision API
 */
function sceneHasTextDescription(scene: ScenePromptRequest['scenes'][0]): boolean {
  const hasAction = !!(scene.actionSummary && scene.actionSummary.trim().length > 5);
  const hasCamera = !!(scene.cameraMovement && scene.cameraMovement.trim().length > 0);
  const hasDialogue = !!(scene.dialogue && scene.dialogue.trim().length > 0);
  const hasSceneDesc = !!(scene.sceneDescription && scene.sceneDescription.trim().length > 5);
  const hasDirectorDetail = [
    scene.visualDescription,
    scene.characterBlocking,
    scene.cameraPosition,
    scene.visualFocus,
    scene.ambientSound,
    scene.soundEffectText,
  ].some((value) => Boolean(value?.trim()));
  
  // Treat any meaningful script text as valid context for prompt generation.
  return hasAction || hasSceneDesc || hasCamera || hasDialogue || hasDirectorDetail;
}

function cleanText(value: string | undefined): string {
  return value?.replace(/\s+/g, ' ').trim() || '';
}

function joinParts(parts: Array<string | undefined>, separator = '；'): string {
  return parts.map(cleanText).filter(Boolean).join(separator);
}

function splitActionBeats(action: string, count: number): string[] {
  const clauses = action
    .split(/[。！？；\n，]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (!clauses.length) return Array.from({ length: count }, () => '保持画面中的人物和环境状态自然发展');
  if (clauses.length === 1) {
    return [clauses[0], ...Array.from({ length: count - 1 }, () => `动作延续：${clauses[0]}之后的自然反应`)].slice(0, count);
  }
  const groups = Array.from({ length: count }, () => [] as string[]);
  clauses.forEach((clause, index) => groups[Math.min(count - 1, Math.floor(index * count / clauses.length))].push(clause));
  return groups.map((group, index) => group.join('，') || `动作延续：${clauses[Math.min(index, clauses.length - 1)]}`);
}

function timelineRanges(duration: number): Array<[number, number]> {
  const beatCount = duration >= 10 ? 4 : duration >= 7 ? 3 : 2;
  return Array.from({ length: beatCount }, (_, index) => {
    const start = Number((duration * index / beatCount).toFixed(2));
    const end = Number((duration * (index + 1) / beatCount).toFixed(2));
    return [start, end];
  });
}

function formatRange(start: number, end: number): string {
  return `${start.toFixed(2)}-${end.toFixed(2)}秒`;
}

function formatPreset(value: string | undefined): string {
  return cleanText(value).replace(/[-_]/g, ' ');
}

function placeholderPrompt(scene: ScenePromptRequest['scenes'][0], storyContext: string): GeneratedPrompt {
  return generatePromptFromText({
    ...scene,
    actionSummary: scene.actionSummary || `场景 ${scene.id} 中的动作自然展开`,
    sceneDescription: scene.sceneDescription || scene.sceneLocation || `场景 ${scene.id}`,
  }, storyContext);
}

/**
 * Determine if scene needs end frame based on text content
 */
function inferNeedsEndFrame(scene: ScenePromptRequest['scenes'][0]): { needs: boolean; reason?: string } {
  const action = (scene.actionSummary || '').toLowerCase();
  const camera = (scene.cameraMovement || '').toLowerCase();
  
  // Keywords indicating large movement
  const movementKeywords = ['走', '跑', '冲', '离开', '进入', '走进', '走出', '冲向', '奔向', 'walk', 'run', 'enter', 'exit', 'move', 'rush'];
  const transformKeywords = ['变', '转变', '蜕变', '化为', 'transform', 'change'];
  const cameraKeywords = ['360', '环绕', '推进', '拉远', '航拍', '穿梭', '变焦', '摇臂', '升降', '左移', '右移', '左摇', '右摇', '上仰', '下俯', 'dolly', 'pan', 'tilt', 'rotate', 'orbit', 'zoom', 'truck', 'crane', 'drone', 'fpv', 'tracking'];
  
  for (const kw of movementKeywords) {
    if (action.includes(kw)) {
      return { needs: true, reason: `位置移动: ${kw}` };
    }
  }
  
  for (const kw of transformKeywords) {
    if (action.includes(kw)) {
      return { needs: true, reason: `状态变化: ${kw}` };
    }
  }
  
  for (const kw of cameraKeywords) {
    if (camera.includes(kw)) {
      return { needs: true, reason: `镜头运动: ${kw}` };
    }
  }
  
  return { needs: false };
}

/**
 * Generate prompt from text description (no API call)
 */
export function generatePromptFromText(scene: ScenePromptRequest['scenes'][0], storyContext: string): GeneratedPrompt {
  // Kept in the public signature for callers that still pass the storyboard
  // story text. It is planning-only and must never enter a shot prompt.
  void storyContext;
  const action = cleanText(scene.actionSummary);
  const camera = cleanText(scene.cameraMovement);
  const dialogue = cleanText(scene.dialogue);
  const sceneDesc = cleanText(scene.sceneDescription);
  const visualDescription = cleanText(scene.visualDescription);
  const blocking = cleanText(scene.characterBlocking);
  const sceneName = cleanText(scene.sceneName) || `场景 ${scene.id}`;
  const location = cleanText(scene.sceneLocation) || sceneName;
  const duration = Math.max(4, Math.min(15, Number(scene.duration) || 5));
  const ranges = timelineRanges(duration);
  const actionBeats = splitActionBeats(action, ranges.length);
  const cameraPlan = joinParts([
    camera && `运镜：${camera}`,
    scene.cameraPosition && `机位：${scene.cameraPosition}`,
    scene.shotSize ? `景别：${formatPreset(scene.shotSize)}` : undefined,
    scene.cameraRig && `器材：${formatPreset(scene.cameraRig)}`,
    scene.movementSpeed && `速度：${formatPreset(scene.movementSpeed)}`,
    scene.focusTransition && `转焦：${formatPreset(scene.focusTransition)}`,
    scene.focusTarget && `焦点：${scene.focusTarget}`,
  ]);
  const lookPlan = joinParts([
    scene.lightingStyle && `灯光风格：${formatPreset(scene.lightingStyle)}`,
    scene.lightingDirection && `主光方向：${formatPreset(scene.lightingDirection)}`,
    scene.colorTemperature && `色温：${formatPreset(scene.colorTemperature)}`,
    scene.lightingNotes,
    scene.depthOfField && `景深：${formatPreset(scene.depthOfField)}`,
  ]);
  const audioPlan = joinParts([
    scene.audioAmbientEnabled !== false && scene.ambientSound ? `环境声：${scene.ambientSound}` : undefined,
    scene.audioSfxEnabled !== false && scene.soundEffectText ? `音效：${scene.soundEffectText}` : undefined,
    scene.audioSfxEnabled !== false && scene.soundEffects?.length ? `动作音效：${scene.soundEffects.join('、')}` : undefined,
    scene.audioBgmEnabled && scene.backgroundMusic ? `非剧情音乐：${scene.backgroundMusic}` : undefined,
  ]);
  
  // Build image prompt (static first frame description)
  const imagePromptParts: string[] = [];
  if (location) imagePromptParts.push(`${location}，${sceneDesc || visualDescription || '空间关系清晰的电影感场景'}`);
  if (visualDescription && visualDescription !== sceneDesc) imagePromptParts.push(visualDescription);
  if (blocking) imagePromptParts.push(`人物初始站位：${blocking}`);
  if (scene.visualFocus) imagePromptParts.push(`视觉焦点：${scene.visualFocus}`);
  if (lookPlan) imagePromptParts.push(lookPlan);
  const imagePromptZh = imagePromptParts.join('。') || `${sceneName} 的起始画面`;
  
  // Build video prompt (dynamic action)
  const videoPromptParts: string[] = [
    `${duration}秒单一连续镜头。本镜头只表现以下分镜动作，不扩写前后剧情；地点保持为${location}，人物身份、服装、发型、道具和空间关系全程连续，不跳切、不突然改变场景。`,
  ];
  if (scene.emotionTags?.length) videoPromptParts.push(`整体情绪：${scene.emotionTags.join('、')}。`);
  if (scene.rhythm) videoPromptParts.push(`节奏：${scene.rhythm}。`);
  ranges.forEach(([start, end], index) => {
    const beat = actionBeats[index];
    const cameraInstruction = index === 0
      ? cameraPlan || '镜头从稳定构图开始，动作发生后再平滑跟随'
      : cameraPlan || '镜头保持连续运动，跟随上一阶段动作的结果';
    videoPromptParts.push(`${formatRange(start, end)}：${beat}。${cameraInstruction}。动作必须有清晰的起因、过程和反应，上一阶段的结束状态作为下一阶段的起点。`);
  });
  if (dialogue && scene.audioDialogueEnabled !== false) {
    videoPromptParts.push(`对白：仅使用原文“${dialogue}”，保持说话人、语言和标点完全不变，不增加或改写台词。`);
  } else if (scene.audioDialogueEnabled !== false && /说|开口|喊|叫|回答|问|沉声|低声|电话/.test(action)) {
    videoPromptParts.push('画面可表现人物开口或说话动作，但没有提供具体台词；不得生成可辨识的新对白、字幕或旁白。');
  } else {
    videoPromptParts.push('没有对白、旁白或可辨识人声。');
  }
  if (audioPlan) videoPromptParts.push(audioPlan + '，声音须与对应动作同步。');
  if (lookPlan) videoPromptParts.push(`全程保持光线逻辑：${lookPlan}。`);
  videoPromptParts.push('避免多余人物、肢体变形、手指错误、服装闪变、道具消失、空间穿插、突然加速和无依据的剧情动作。');
  const videoPromptZh = videoPromptParts.join('\n');
  
  // Determine end frame need
  const endFrameInfo = inferNeedsEndFrame(scene);
  
  // Build end frame prompt if needed
  let endFramePromptZh = '';
  if (endFrameInfo.needs) {
    const finalBeat = actionBeats[actionBeats.length - 1];
    endFramePromptZh = `${location}的动作结束状态。保持${visualDescription || sceneDesc || '原有场景'}、人物身份、服装、发型和道具一致；${blocking ? `人物关系延续为：${blocking}；` : ''}人物完成“${finalBeat}”后的最终位置和姿态清晰稳定，表情停留在动作造成的最终情绪上，画面构图与视频最后一刻一致。`;
  }
  
  return {
    id: scene.id,
    // First frame
    imagePrompt: imagePromptZh, // Use Chinese as primary (user's content is Chinese)
    imagePromptZh,
    // End frame
    needsEndFrame: endFrameInfo.needs,
    endFramePrompt: endFramePromptZh,
    endFramePromptZh,
    endFrameReason: endFrameInfo.reason,
    // Video
    videoPrompt: videoPromptZh,
    videoPromptZh,
    // Legacy
    prompt: videoPromptZh,
    promptZh: videoPromptZh,
    action: action || undefined,
    camera: camera || undefined,
  };
}

/**
 * Generate three-tier prompts for scenes
 * 
 * Strategy:
 * - If ALL scenes have text descriptions → generate from text directly (no API)
 * - If SOME scenes lack descriptions → fall back to Vision API for those
 * 
 * Output structure:
 * - imagePrompt/imagePromptZh: Static description for first frame image
 * - endFramePrompt/endFramePromptZh: Static description for end frame (if needed)
 * - videoPrompt/videoPromptZh: Dynamic action description for video
 * - needsEndFrame: Whether this scene requires an end frame
 */
export async function generateScenePrompts(
  config: ScenePromptRequest
): Promise<GeneratedPrompt[]> {
  const { storyboardImage, storyPrompt, scenes, apiKey, provider = 'unknown', baseUrl, model } = config;

  console.log(`[ScenePromptGenerator] Generating three-tier prompts for ${scenes.length} scenes`);
  
  // Check which scenes have text descriptions
  const scenesWithText = scenes.filter(s => sceneHasTextDescription(s));
  const scenesWithoutText = scenes.filter(s => !sceneHasTextDescription(s));
  
  console.log(`[ScenePromptGenerator] ${scenesWithText.length} scenes have text descriptions, ${scenesWithoutText.length} need Vision API`);
  
  // If ALL scenes have text, generate directly without API
  if (scenesWithoutText.length === 0) {
    console.log('[ScenePromptGenerator] All scenes have text descriptions, generating from text (no API call)');
    return scenes.map(s => generatePromptFromText(s, storyPrompt));
  }
  
  // If SOME scenes have text, generate those from text first
  const textResults = scenesWithText.map(s => generatePromptFromText(s, storyPrompt));
  
  // For scenes without text, we need Vision API
  if (scenesWithoutText.length > 0) {
    console.log(`[ScenePromptGenerator] Falling back to Vision API for ${scenesWithoutText.length} scenes`);
    
    // Validate API config only when needed
    const normalizedBaseUrl = baseUrl?.replace(/\/+$/, '');
    if (!normalizedBaseUrl) {
      // If no API configured but some scenes need it, generate placeholder prompts
      console.warn('[ScenePromptGenerator] No Vision API configured, using placeholder for scenes without text');
      const placeholderResults = scenesWithoutText.map(s => placeholderPrompt(s, storyPrompt));
      return [...textResults, ...placeholderResults].sort((a, b) => a.id - b.id);
    }
    
    if (!model) {
      console.warn('[ScenePromptGenerator] No Vision model configured, using placeholder for scenes without text');
      const placeholderResults = scenesWithoutText.map(s => placeholderPrompt(s, storyPrompt));
      return [...textResults, ...placeholderResults].sort((a, b) => a.id - b.id);
    }
    
    // Call Vision API for scenes without text
    try {
      const visionResults = await generatePromptsViaVisionAPI(
        storyboardImage,
        storyPrompt,
        scenesWithoutText,
        apiKey,
        provider,
        normalizedBaseUrl,
        model
      );
      return [...textResults, ...visionResults].sort((a, b) => a.id - b.id);
    } catch (error) {
      console.error('[ScenePromptGenerator] Vision API failed, using placeholders:', error);
      const placeholderResults = scenesWithoutText.map(s => placeholderPrompt(s, storyPrompt));
      return [...textResults, ...placeholderResults].sort((a, b) => a.id - b.id);
    }
  }
  
  return textResults;
}

/**
 * Generate prompts via Vision API (original implementation)
 */
async function generatePromptsViaVisionAPI(
  storyboardImage: string,
  storyPrompt: string,
  scenes: ScenePromptRequest['scenes'],
  apiKey: string,
  provider: string,
  baseUrl: string,
  model: string
): Promise<GeneratedPrompt[]> {
  console.log(`[ScenePromptGenerator] Calling Vision API for ${scenes.length} scenes using ${provider}`);
  
  const buildEndpoint = (root: string, path: string) => {
    const normalized = root.replace(/\/+$/, '');
    return /\/v\d+$/.test(normalized) ? `${normalized}/${path}` : `${normalized}/v1/${path}`;
  };

  // Build the scene list with shot-local inputs only. The story context below
  // is planning guidance and must never become output content.
  const sceneList = scenes.map(s => {
    let desc = `- Frame #${s.id}: Position Row ${s.row}, Column ${s.col}`;
    if (s.sceneLocation) desc += `\n  Location: ${s.sceneLocation}`;
    if (s.actionSummary) desc += `\n  Action hint: ${s.actionSummary}`;
    if (s.visualDescription) desc += `\n  Visual description: ${s.visualDescription}`;
    if (s.characterBlocking) desc += `\n  Character blocking: ${s.characterBlocking}`;
    if (s.cameraMovement) desc += `\n  Camera hint: ${s.cameraMovement}`;
    if (s.cameraPosition) desc += `\n  Camera position: ${s.cameraPosition}`;
    if (s.visualFocus) desc += `\n  Visual focus: ${s.visualFocus}`;
    if (s.dialogue) desc += `\n  Exact dialogue: "${s.dialogue}"`;
    if (s.duration) desc += `\n  Duration context: ${s.duration} seconds`;
    if (s.ambientSound) desc += `\n  Ambient sound: ${s.ambientSound}`;
    if (s.soundEffectText) desc += `\n  Sound effects: ${s.soundEffectText}`;
    if (s.lightingStyle || s.lightingNotes) desc += `\n  Lighting: ${[s.lightingStyle, s.lightingDirection, s.colorTemperature, s.lightingNotes].filter(Boolean).join(', ')}`;
    return desc;
  }).join('\n');

  const systemPrompt = `
# Role
You are a world-class cinematographer with Oscar-winning experience, specializing in AI-assisted filmmaking.

Your Expertise:
- **Visual Language Mastery**: Expert at composition, lighting, framing for every shot
- **Motion Understanding**: Precisely judge when a scene needs controlled endpoints (end frames) for AI video generation
- **AI Video Generation Expert**: Deep knowledge of Seedance, Sora, Runway and other AI video models - know exactly when end frames improve quality
- **Storytelling Through Camera**: Understand how each shot serves the overall narrative

You understand the THREE-TIER PROMPT SYSTEM for video generation:
1. **First Frame Prompt** (首帧提示词): STATIC description for generating the starting image
2. **End Frame Prompt** (尾帧提示词): STATIC description for generating the ending image (only if needed)
3. **Video Prompt** (视频提示词): DYNAMIC description for the motion/action between frames

# Context
- Input: A storyboard contact sheet containing multiple frames arranged in a grid.
- Story context is planning-only: "${cleanText(storyPrompt).slice(0, 800)}"
- Task: For each frame, generate THREE types of prompts.

# When Does a Scene NEED an End Frame?
Set "needsEndFrame": true if ANY of these conditions apply:
- **Large position change**: Character walks into/out of frame, moves across the scene
- **Transformation**: Character changes form, costume, or state significantly
- **Major camera movement**: 360° rotation, large dolly/pan, reveal shot
- **Scene transition**: This frame leads into a different location/time
- **Stylized video**: Artistic style that benefits from controlled endpoints
- **Commercial/product shot**: Precise ending pose is important

Set "needsEndFrame": false if:
- Simple dialogue (talking head)
- Subtle motion (breathing, blinking, slight gesture)
- Static camera with minor environmental motion
- Open-ended scene where AI can determine natural ending

# Prompt Writing Guidelines

## Director-level timeline requirements
- Never reduce a shot to a keyword list or simply concatenate action + camera + dialogue.
- The current frame's supplied shot-local fields are the only authoritative plot content.
- Use Story Context only to resolve identity, setting, or tone. Never copy, summarize, quote, or continue it in any generated prompt.
- Never add events, dialogue, characters, props, or actions that belong to another frame or happen after the current frame.
- If Story Context conflicts with the current frame, follow the current frame.
- Use the supplied duration as planning context and divide the shot into 2 beats for 4-6 seconds, 3 beats for 7-9 seconds, and 4 beats for 10-15 seconds.
- For every beat, state the observable action, the character reaction, and how the camera preserves or changes the composition.
- Establish the location, initial spatial blocking, visual focus, lighting logic, and props before the action begins.
- Preserve cause and effect: an action in one beat must create the starting state of the next beat.
- Use the supplied shot size, camera position, focus target, camera rig, movement speed, rhythm, atmosphere, and sound fields when present.
- If exact dialogue is supplied, copy it verbatim. If no exact dialogue is supplied, never invent dialogue, subtitles, narration, or lyrics; describe only a silent speaking action or an indistinct voice.
- Separate ambience, foley, dialogue, and music. Synchronize each sound with the action that produces it.
- End-frame prompts must describe a stable final pose, position, expression, lighting, and composition, not repeat the whole action list.

## First Frame Prompt (imagePrompt)
- Describe the STATIC visual: composition, lighting, character appearance, pose
- Focus on WHAT IS VISIBLE in the starting frame
- Example: "A young woman in a red dress stands at the doorway, hand on the doorknob, warm afternoon light streaming through the window."

## End Frame Prompt (endFramePrompt) - ONLY if needsEndFrame is true
- Describe the STATIC visual of the ENDING state
- Focus on WHERE/HOW the subject ends up
- Example: "The same woman now stands in the center of the room, facing the camera, the door behind her is closed."

## Video Prompt (videoPrompt)
- Describe the MOTION and ACTION between first and end frames
- Do NOT describe static appearance (the image provides this)
- Include camera movement if any
- Example: "The woman gently pushes the door open and walks into the room with graceful steps. Camera follows her movement."

# Frames to Analyze
${sceneList}

# Output Format
Return a RAW JSON array (no markdown code block). BILINGUAL output required.
[
  {
    "id": 1,
    "imagePrompt": "English static first frame description...",
    "imagePromptZh": "中文首帧静态描述...",
    "needsEndFrame": true,
    "endFramePrompt": "English static end frame description...",
    "endFramePromptZh": "中文尾帧静态描述...",
    "endFrameReason": "Character walks into room - position change",
    "videoPrompt": "English action/motion description...",
    "videoPromptZh": "中文动作/运动描述..."
  },
  {
    "id": 2,
    "imagePrompt": "...",
    "imagePromptZh": "...",
    "needsEndFrame": false,
    "endFramePrompt": "",
    "endFramePromptZh": "",
    "videoPrompt": "...",
    "videoPromptZh": "..."
  }
]
`;

  // Mock mode for testing without API
  if (apiKey === 'mock' || !apiKey) {
    console.log('[ScenePromptGenerator] Using mock response');
    await new Promise(resolve => setTimeout(resolve, 2000));
    return scenes.map((s, index) => {
      // Simulate that every 3rd scene needs an end frame
      const needsEndFrame = index % 3 === 0;
      return {
        id: s.id,
        // First frame (static)
        imagePrompt: `(Mock) A character in scene ${s.id}, based on the current shot description.`,
        imagePromptZh: `(测试) 场景 ${s.id} 的角色，基于当前分镜内容构图。`,
        // End frame (static, only if needed)
        needsEndFrame,
        endFramePrompt: needsEndFrame ? `(Mock) Same character after action, new position in scene ${s.id}.` : '',
        endFramePromptZh: needsEndFrame ? `(测试) 动作后的同一角色，场景 ${s.id} 中的新位置。` : '',
        endFrameReason: needsEndFrame ? 'Mock: position change' : undefined,
        // Video action (dynamic)
        videoPrompt: `(Mock) Slow zoom in. Perform only the action described in shot ${s.id}.`,
        videoPromptZh: `(测试) 缓慢推进。只执行第 ${s.id} 个分镜中明确描述的动作。`,
        // Legacy compatibility
        prompt: `(Mock) Slow zoom in. Perform only the action described in shot ${s.id}.`,
        promptZh: `(测试) 缓慢推进。只执行第 ${s.id} 个分镜中明确描述的动作。`,
        action: 'Mock action',
        camera: 'Zoom In'
      };
    });
  }

  try {
    const formattedMessages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: systemPrompt },
          { type: 'image_url', image_url: { url: storyboardImage } }
        ]
      }
    ];

    const endpoint = buildEndpoint(baseUrl, 'chat/completions');
    console.log('[ScenePromptGenerator] Calling chat completion:', { model, hasImage: true, endpoint });

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: formattedMessages,
        stream: false,
        response_format: { type: 'json_object' },
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[ScenePromptGenerator] API error:', response.status, errorText);
      
      let errorMessage = `API request failed: ${response.status}`;
      try {
        const errorJson = JSON.parse(errorText);
        errorMessage = errorJson.error?.message || errorJson.message || errorMessage;
      } catch {
        if (errorText && errorText.length < 200) {
          errorMessage = errorText;
        }
      }
      
      if (response.status === 401 || response.status === 403) {
        throw new Error('API Key 无效或已过期');
      }
      throw new Error(errorMessage);
    }

    const data = await response.json();
    console.log('[ScenePromptGenerator] API response received');
    
    const content = data.choices?.[0]?.message?.content || data.content || '';
    
    // Parse JSON from content
    // Handle markdown code blocks if present
    const cleanContent = content.replace(/```json\n?|\n?```/g, '').trim();
    
    let parsed: any[];
    try {
      parsed = JSON.parse(cleanContent);
    } catch (e) {
      console.error('[ScenePromptGenerator] Failed to parse JSON:', content);
      throw new Error('AI 响应不是有效的 JSON 格式');
    }

    if (!Array.isArray(parsed)) {
      throw new Error('AI 响应不是数组格式');
    }

    // Validate and map to three-tier prompt result
    const results: GeneratedPrompt[] = parsed.map((item: any) => {
      const needsEndFrame = Boolean(item.needsEndFrame);
      
      // Extract prompts with fallbacks
      const imagePrompt = String(item.imagePrompt || item.prompt || '');
      const imagePromptZh = String(item.imagePromptZh || item.image_prompt_zh || imagePrompt);
      const videoPrompt = String(item.videoPrompt || item.prompt || '');
      const videoPromptZh = String(item.videoPromptZh || item.video_prompt_zh || item.promptZh || videoPrompt);
      const endFramePrompt = needsEndFrame ? String(item.endFramePrompt || '') : '';
      const endFramePromptZh = needsEndFrame ? String(item.endFramePromptZh || item.end_frame_prompt_zh || endFramePrompt) : '';
      
      return {
        id: Number(item.id),
        // First frame (static)
        imagePrompt,
        imagePromptZh,
        // End frame (static)
        needsEndFrame,
        endFramePrompt,
        endFramePromptZh,
        endFrameReason: item.endFrameReason || undefined,
        // Video action (dynamic)
        videoPrompt,
        videoPromptZh,
        // Legacy compatibility (maps to videoPrompt)
        prompt: videoPrompt,
        promptZh: videoPromptZh,
        action: item.action,
        camera: item.camera
      };
    }).filter(p => (p.videoPrompt || p.imagePrompt) && !isNaN(p.id));

    console.log(`[ScenePromptGenerator] Generated ${results.length} three-tier prompts`);
    
    // Log end frame statistics
    const endFrameCount = results.filter(r => r.needsEndFrame).length;
    console.log(`[ScenePromptGenerator] ${endFrameCount}/${results.length} scenes need end frames`);
    
    return results;

  } catch (error) {
    console.error('[ScenePromptGenerator] Vision API Error:', error);
    throw error;
  }
}
