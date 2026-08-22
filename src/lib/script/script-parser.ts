// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * Script Parser Service
 * Uses AI chat APIs to parse screenplay text and extract structured data
 * Based on CineGen-AI geminiService.ts patterns
 */

import type { ScriptData, Shot } from "@/types/script";
import { retryOperation } from "@/lib/utils/retry";
import { cleanJsonString } from "@/lib/utils/json-cleaner";
import { ApiKeyManager } from "@/lib/api-key-manager";
import { getModelLimits, parseModelLimitsFromError, cacheDiscoveredLimits, estimateTokens } from "@/lib/ai/model-registry";
import { corsFetch } from "@/lib/cors-fetch";
import { AIOutputTruncatedError } from './storyboard-contracts';
import { generateDetailedStoryboard } from './storyboard-generation';

/**
 * Normalize time value to match scene-store TIME_PRESETS
 * Maps Chinese time descriptions to standard time IDs
 */
function normalizeTimeValue(time: string | undefined): string {
  if (!time) return 'day';
  
  const timeMap: Record<string, string> = {
    // Chinese mappings
    '白天': 'day',
    '日间': 'day',
    '上午': 'day',
    '下午': 'day',
    '夜晚': 'night',
    '夜间': 'night',
    '深夜': 'midnight',
    '半夜': 'midnight',
    '黄昏': 'dusk',
    '日落': 'dusk',
    '働晚': 'dusk',
    '黎明': 'dawn',
    '早晨': 'dawn',
    '清晨': 'dawn',
    '日出': 'dawn',
    '中午': 'noon',
    '正午': 'noon',
    // English mappings (pass through)
    'day': 'day',
    'night': 'night',
    'dawn': 'dawn',
    'dusk': 'dusk',
    'noon': 'noon',
    'midnight': 'midnight',
  };
  
  const normalized = time.toLowerCase().trim();
  return timeMap[normalized] || timeMap[time] || 'day';
}

const PARSE_SYSTEM_PROMPT = `你是一个专业的剧本分析师。分析用户提供的剧本/故事文本，提取结构化信息。

请严格按照以下JSON格式返回结果（不要包含任何其他文字）：
{
  "title": "故事标题",
  "genre": "类型（如：爱情、悬疑、喜剧等）",
  "logline": "一句话概述",
  "characters": [
    {
      "id": "char_1",
      "name": "角色名",
      "gender": "性别",
      "age": "年龄",
      "role": "详细的身份背景描述，包括职业、地位、背景故事等",
      "personality": "详细的性格特点描述，包括处事方式、价值观等",
      "traits": "核心特质的详细描述，包括突出能力、特点等",
      "skills": "技能/能力描述（如武功招式、魔法、专业技能等）",
      "keyActions": "关键行为/事迹描述，重要的历史行动",
      "appearance": "外貌特征（如有）",
      "relationships": "与其他角色的关系",
      "tags": ["角色标签，如: 武侠, 男主, 剑客, 反派, 女将军"],
      "notes": "角色备注（剧情说明，如: 本剧主角，在第三幕触发激烈冲突）"
    }
  ],
  "episodes": [
    {
      "id": "ep_1",
      "index": 1,
      "title": "第1集标题",
      "description": "本集概要",
      "sceneIds": ["scene_1", "scene_2"]
    }
  ],
  "scenes": [
    {
      "id": "scene_1",
      "episodeId": "ep_1",
      "name": "场景名称（如：雁城大街、荒野古庙、宫庭内院）",
      "location": "详细地点描述（包括建筑特征、环境元素、地理特点等）",
      "time": "时间设定（day/night/dawn/dusk/noon/midnight）",
      "atmosphere": "详细氛围描述（如：紧张压抑、温馨宁静、神秘阴森、悲壮肇杀）",
      "visualPrompt": "场景的详细视觉描述，用于生成场景概念图（包括光线、天气、建筑风格、特殊元素等，用英文）",
      "tags": ["场景关键元素标签，如: 木柱, 窗棱, 古建筑, 废墟, 深林"],
      "notes": "地点备注（剧情说明，如: 决战发生的古老殿堂）"
    }
  ],
  "storyParagraphs": [
    {
      "id": 1,
      "text": "段落内容",
      "sceneRefId": "scene_1"
    }
  ]
}

重要要求：
1. 【角色信息必须详细】：不要简化角色信息！保留原文中的所有细节：
   - role: 完整的身份背景（如"北疆侠义之士，惊鸿剑持有者，曾镇守雁城..."）
   - personality: 完整的性格描述（如"重侠义、护苍生、轻权位、有原则，面对构陷不屑辩解..."）
   - traits: 完整的核心特质（如"武功卓绝，心怀苍生，淡泊名利"）
   - skills: 技能描述（如"擅惊鸿剑法、朝阳心法，以未出鞘之剑可压制强敌"）
   - keyActions: 关键事迹（如"镇守雁城十二月斩幽冒阁十三坛主..."）
   - tags: 角色标签，3-5个，描述角色类型和特征（如: 武侠, 男主, 剑客, 守护者）
   - notes: 角色备注，说明这个角色在剧情中的作用（如: "本剧主角，第三幕触发冲突"）
2. 【场景设计必须详细】：不要简化场景信息！场景是视觉生成的基础：
   - name: 场景名称要具体有辨识度（不要只写"室内""室外"）
   - location: 详细地点描述，包括建筑特征、环境元素
   - time: 使用英文时间词（day/night/dawn/dusk/noon/midnight）
   - atmosphere: 详细氛围，不要只写一个字
   - visualPrompt: 用英文写出场景的视觉描述（光线、天气、风格、建筑特征等），例如：
     "Ancient Chinese city street at dawn, misty atmosphere, traditional wooden buildings with curved roofs, lanterns hanging, cobblestone path, golden morning light, dramatic clouds"
   - tags: 场景关键元素标签，3-6个，描述环境特征（如: 木柱, 窗棱, 古建筑, 烟雾, 残垣断壁）
   - notes: 地点备注，说明这个场景在剧情中的作用（如: "决战发生的古老殿堂"）
3. 识别多集结构。如果剧本包含"第X集"、"Episode X"、"第X章"等标记，要拆分成多个 episode
4. 如果没有明确的集标记，创建单个 episode 包含所有场景
5. 角色ID使用 char_1, char_2 格式
6. 场景ID使用 scene_1, scene_2 格式
7. 集ID使用 ep_1, ep_2 格式`;


interface ParseOptions {
  apiKey: string; // Supports comma-separated multiple keys
  provider: string;
  baseUrl: string;
  model: string;
  language?: string;
  sceneCount?: number; // 限制场景数量（用于预告片等）
  shotCount?: number; // 每场景分镜数提示（传递给后续 shot generation）
  keyManager?: ApiKeyManager; // Optional: use existing key manager for rotation
  temperature?: number; // 自定义温度，默认 0.7
  maxTokens?: number; // 自定义最大输出 token 数，默认 4096
  /** 关闭推理模型深度思考（智谱 GLM-4.7/4.5 等），避免 reasoning 耗尽 token */
  disableThinking?: boolean;
  /** OpenAI 推理模型的推理强度。 */
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh';
  /** 单次聊天请求超时时间，避免服务商无响应时界面永久卡住。 */
  timeoutMs?: number;
  /** 服务商临时错误的最大重试次数。 */
  maxRetries?: number;
  /** 请求阶段标识，仅用于诊断日志和错误信息。 */
  requestLabel?: string;
  /** 依赖注入的 fetch 实现（默认 corsFetch），仅用于测试。 */
  fetchImpl?: typeof corsFetch;
}

interface ShotGenerationOptions extends ParseOptions {
  targetDuration: string;
  styleId: string;
  characterDescriptions?: Record<string, string>;
  shotCount?: number; // 限制总分镜数量（用于预告片等）
  concurrency?: number; // 并行处理场景数（默认1，多 key 时可设置更高）
}

/** 兼容 OpenAI 兼容网关返回的字符串、文本分段数组和嵌套 content 结构。 */
function normalizeChatContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(normalizeChatContent).filter(Boolean).join('');
  if (!value || typeof value !== 'object') return '';
  const item = value as Record<string, unknown>;
  for (const key of ['text', 'content', 'value', 'output_text']) {
    if (key in item) {
      const text = normalizeChatContent(item[key]);
      if (text) return text;
    }
  }
  return '';
}

// Use imported cleanJsonString from json-cleaner.ts

/**
 * Call chat API (Zhipu or OpenAI compatible) with multi-key rotation support
 */
export async function callChatAPI(
  systemPrompt: string,
  userPrompt: string,
  options: ParseOptions
): Promise<string> {
  const { apiKey, provider, baseUrl, model } = options;
  const requestLabel = options.requestLabel || 'chat';
  const requestStartedAt = Date.now();
  
  console.log('\n[callChatAPI] ==================== API 调用开始 ====================');
  console.log('[callChatAPI] provider:', provider);
  console.log('[callChatAPI] apiKey 长度:', apiKey?.length || 0);
  console.log('[callChatAPI] apiKey 是否为空:', !apiKey);
  console.log('[callChatAPI] baseUrl:', baseUrl);
  console.log('[callChatAPI] systemPrompt 长度:', systemPrompt.length);
  console.log('[callChatAPI] userPrompt 长度:', userPrompt.length);
  
  if (!apiKey) {
    console.error('[callChatAPI] ❌ API Key 为空！');
    throw new Error('API Key 未配置');
  }
  
  // Create or use existing key manager for rotation
  const keyManager = options.keyManager || new ApiKeyManager(apiKey);
  
  const totalKeys = keyManager.getTotalKeyCount();
  console.log(`[callChatAPI] 使用 ${provider}，共 ${totalKeys} 个 API keys`);

  if (!baseUrl) {
    throw new Error('Base URL 未配置');
  }
  if (!model) {
    throw new Error('模型未配置');
  }
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
  const url = /\/v\d+$/.test(normalizedBaseUrl)
    ? `${normalizedBaseUrl}/chat/completions`
    : `${normalizedBaseUrl}/v1/chat/completions`;
  
  // 从 Model Registry 查询模型限制（三层查找：缓存→静态→default）
  const modelLimits = getModelLimits(model);
  const requestedMaxTokens = options.maxTokens ?? 4096;
  const effectiveMaxTokens = Math.min(requestedMaxTokens, modelLimits.maxOutput);
  if (effectiveMaxTokens < requestedMaxTokens) {
    console.log(`[callChatAPI] max_tokens 自动 clamp: ${requestedMaxTokens} -> ${effectiveMaxTokens} (${model} maxOutput=${modelLimits.maxOutput})`);
  }
  
  // === Token Budget Calculator ===
  const inputTokens = estimateTokens(systemPrompt + userPrompt);
  const safetyMargin = Math.ceil(modelLimits.contextWindow * 0.1);
  const availableForOutput = modelLimits.contextWindow - inputTokens - safetyMargin;
  const utilization = Math.round((inputTokens / modelLimits.contextWindow) * 100);
  
  console.log(
    `[Dispatch] ${model}: input≈${inputTokens} / ctx=${modelLimits.contextWindow}, ` +
    `output=${effectiveMaxTokens} (余量${100 - utilization}%)`
  );
  
  // 输入已超过 context window 的 90% → 抛出错误（不发请求，省钱）
  if (inputTokens > modelLimits.contextWindow * 0.9) {
    const err = new Error(
      `[TokenBudget] 输入 token (≈${inputTokens}) 超出 ${model} 的 context window ` +
      `(${modelLimits.contextWindow}) 的 90%，请缩减输入或使用更大上下文的模型`
    );
    (err as any).code = 'TOKEN_BUDGET_EXCEEDED';
    (err as any).inputTokens = inputTokens;
    (err as any).contextWindow = modelLimits.contextWindow;
    throw err;
  }
  
  // 输出空间不到请求的 50% → 打印 warning
  if (availableForOutput < requestedMaxTokens * 0.5) {
    console.warn(
      `[Dispatch] ⚠️ ${model}: 输出空间紧张！可用≈${availableForOutput} tokens，` +
      `请求=${requestedMaxTokens}，可能导致输出被截断`
    );
  }
  
  console.log(`[callChatAPI] [${requestLabel}] 请求 URL:`, url);

  // Use retryOperation with key rotation on rate limit
  return await retryOperation(async () => {
    const attemptStartedAt = Date.now();
    // Get current key from rotation
    const currentKey = keyManager.getCurrentKey();
    if (!currentKey) {
      throw new Error('No API keys available');
    }
    
    const fetchImpl = options.fetchImpl ?? corsFetch;
    console.log(`[callChatAPI] Using key index, available: ${keyManager.getAvailableKeyCount()}/${totalKeys}`);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${currentKey}`,
    };
    
    // 模型选择逻辑：必须使用配置 model
    const modelName = model;
    console.log('[callChatAPI] 使用模型:', modelName);
    
    const body: Record<string, any> = {
      model: modelName,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: options.temperature ?? 0.7,
      max_tokens: effectiveMaxTokens,
    };

    // GPT-5/o 系列使用 reasoning_effort；thinking.type 对这类模型无效。
    // gpt-5.6-luna is exposed through an OpenAI-compatible gateway that
    // accepts neither reasoning_effort nor thinking.type.
    const isGatewayGptModel = /^(?:gpt-5|o[1-4])(?:[.-]|$)/i.test(modelName) && /luna/i.test(modelName);
    const isOpenAIReasoningModel = /^(?:gpt-5|o[1-4])(?:[.-]|$)/i.test(modelName) && !isGatewayGptModel;
    const reasoningEffort = options.reasoningEffort ?? (
      options.disableThinking && isOpenAIReasoningModel ? 'none' : undefined
    );
    if (reasoningEffort) {
      body.reasoning_effort = reasoningEffort;
      console.log(`[callChatAPI] 已设置 OpenAI 推理强度: ${reasoningEffort}`);
    } else if (options.disableThinking && !isGatewayGptModel) {
      body.thinking = { type: 'disabled' };
      console.log('[callChatAPI] 已关闭深度思考 (thinking: disabled)');
    }

    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? 120_000;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      console.log(`[callChatAPI] [${requestLabel}] fetch 发起，距请求开始 ${Date.now() - requestStartedAt}ms`);
      response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (requestError) {
      if (controller.signal.aborted) {
        const timeoutError = new Error(`AI 请求[${requestLabel}]超过 ${Math.round(timeoutMs / 1000)} 秒未响应，已自动终止。请检查 API 服务或稍后重试。`);
        (timeoutError as any).code = 'AI_REQUEST_TIMEOUT';
        (timeoutError as any).requestLabel = requestLabel;
        (timeoutError as any).elapsedMs = Date.now() - requestStartedAt;
        throw timeoutError;
      }
      // Browser/Electron often collapses DNS, connection reset, CORS and
      // invalid URL failures into the unhelpful "Failed to fetch" message.
      // Preserve the original error while adding the stage and endpoint so
      // the UI can tell which request failed and what to fix.
      const detail = requestError instanceof Error ? requestError.message : String(requestError);
      const networkError = new Error(
        `AI 请求[${requestLabel}]网络连接失败（${url}）：${detail || '请检查 Base URL、网络连接或 API 服务状态'}`,
      );
      (networkError as any).cause = requestError;
      (networkError as any).requestLabel = requestLabel;
      (networkError as any).url = url;
      throw networkError;
    } finally {
      clearTimeout(timeoutId);
    }

    console.log(`[callChatAPI] [${requestLabel}] 收到响应头 status=${response.status}，本次耗时 ${Date.now() - attemptStartedAt}ms`);

    if (!response.ok) {
      const errorText = await response.text();
      
      // Handle rate limit or auth error with key rotation
      if (keyManager.handleError(response.status, errorText)) {
        console.log(`[callChatAPI] Rotated to next API key due to error ${response.status}, available: ${keyManager.getAvailableKeyCount()}/${totalKeys}`);
      }
      
      // === Error-driven Discovery: 400 错误自动发现模型限制并重试 ===
      if (response.status === 400) {
        const discovered = parseModelLimitsFromError(errorText);
        if (discovered) {
          cacheDiscoveredLimits(model, discovered);
          
          // 如果发现了 maxOutput 限制且当前请求超出，立即用正确值重试
          if (discovered.maxOutput && effectiveMaxTokens > discovered.maxOutput) {
            const correctedMaxTokens = Math.min(requestedMaxTokens, discovered.maxOutput);
            console.warn(
              `[callChatAPI] 🧠 发现 ${model} maxOutput=${discovered.maxOutput}，` +
              `以 max_tokens=${correctedMaxTokens} 自动重试...`
            );
            const retryBody = { ...body, max_tokens: correctedMaxTokens };
            const retryResp = await fetchImpl(url, {
              method: 'POST',
              headers,
              body: JSON.stringify(retryBody),
            });
            if (retryResp.ok) {
              const retryData = await retryResp.json();
              const retryContent = normalizeChatContent(
                retryData.choices?.[0]?.message?.content ?? retryData.choices?.[0]?.message?.output_text ?? retryData.output_text,
              );
              if (retryContent) {
                if (totalKeys > 1) keyManager.rotateKey();
                return retryContent;
              }
            } else {
              console.warn('[callChatAPI] 发现重试仍失败:', retryResp.status);
            }
          }
        }
      }
      
      const error = new Error(`API request failed: ${response.status} - ${errorText}`);
      (error as any).status = response.status;
      try {
        const responseError = JSON.parse(errorText)?.error;
        if (typeof responseError?.type === 'string') {
          (error as any).errorType = responseError.type;
        }
      } catch {
        // Non-JSON gateway errors are classified from their status/message.
      }
      throw error;
    }

    let data: any;
    try {
      // Some gateways return headers first and stream the large JSON body later.
      // Keep a separate body deadline so response.json() cannot hang forever.
      const bodyTimeoutId = setTimeout(() => controller.abort(), timeoutMs);
      try {
        data = await response.json();
      } finally {
        clearTimeout(bodyTimeoutId);
      }
    } catch (bodyError) {
      if (controller.signal.aborted) {
        const timeoutError = new Error(`AI 请求[${requestLabel}]响应体超过 ${Math.round(timeoutMs / 1000)} 秒未读完，已自动终止。`);
        (timeoutError as any).code = 'AI_REQUEST_TIMEOUT';
        (timeoutError as any).requestLabel = requestLabel;
        (timeoutError as any).elapsedMs = Date.now() - requestStartedAt;
        throw timeoutError;
      }
      throw bodyError;
    }
    console.log(`[callChatAPI] [${requestLabel}] 响应体读取完成，总耗时 ${Date.now() - attemptStartedAt}ms`);
    const message = data.choices?.[0]?.message;
    const content = normalizeChatContent(
      message?.content ?? message?.output_text ?? data.output_text ?? data.content,
    );

    if (!content) {
      // 诊断日志：记录 API 实际返回的结构
      const finishReason = data.choices?.[0]?.finish_reason;
      const usage = data.usage;
      const reasoningContent = normalizeChatContent(
        message?.reasoning_content ?? message?.reasoning ?? data.reasoning_content,
      );
      console.error('[callChatAPI] ⚠️ API 返回空内容！诊断信息:');
      console.error('[callChatAPI]   finish_reason:', finishReason);
      console.error('[callChatAPI]   usage:', JSON.stringify(usage));
      console.error('[callChatAPI]   choices length:', data.choices?.length);
      console.error('[callChatAPI]   message keys:', data.choices?.[0]?.message ? Object.keys(data.choices[0].message) : 'N/A');
      console.error('[callChatAPI]   reasoning_content 长度:', reasoningContent?.length || 0);
      console.error('[callChatAPI]   raw response (前500字):', JSON.stringify(data).slice(0, 500));
      
      // 智谱 API 的 sensitive 过滤：尝试轮换 key 重试
      if (finishReason === 'sensitive' || finishReason === 'content_filter') {
        if (keyManager.handleError(403)) {
          console.warn(`[callChatAPI] 内容被安全过滤(${finishReason})，轮换 key 重试`);
        }
        throw new Error(`内容被安全过滤(finish_reason: ${finishReason})`);
      }
      
      // 某些 OpenAI 兼容网关不会返回 reasoning_content；只要 finish_reason
      // 是 length 且正文为空，就应扩大预算重试，而不能直接报 Empty response。
      if (finishReason === 'length') {
        // 先尝试从 reasoning_content 提取 JSON（少数情况下思考中已包含结果）
        const jsonMatch = reasoningContent.match(/```json\s*([\s\S]*?)```/) ||
                          reasoningContent.match(/(\{[\s\S]*"characters"[\s\S]*\})/);
        if (jsonMatch) {
          console.log('[callChatAPI] ✅ 从 reasoning_content 中提取到 JSON');
          return jsonMatch[1] || jsonMatch[0];
        }
        
        // 不再自动翻倍 max_tokens 重试：那会把单次请求输出推到模型上限（上万 token）
        // 且对推理型模型无效（思考会吃掉更大的预算）。截断恢复统一由调用方
        // （分镜展开管线的「关推理 → 拆批 → 紧凑 → 最小字段」阶梯）按有界预算完成。
        console.warn(
          `[callChatAPI] 推理模型 token 耗尽：reasoning ${reasoningContent.length} 字，content 为空。` +
          `(reasoning_tokens=${usage?.completion_tokens_details?.reasoning_tokens || 0}, ` +
          `completion_tokens=${usage?.completion_tokens || 0}, max_tokens=${body.max_tokens})`
        );
      }
      
      if (finishReason === 'length') {
        // 类型化截断错误：携带预算/模型/可见性元数据，供分镜展开管线做
        // 「关推理 → 拆批 → 紧凑重试」恢复；普通调用方仍只读 message。
        throw new AIOutputTruncatedError({
          message: `AI 输出被截断且未返回正文（max_tokens=${body.max_tokens}）。请减少单集内容或更换支持更大输出的模型`,
          stage: requestLabel,
          requestedMaxTokens,
          effectiveMaxTokens: body.max_tokens,
          model: modelName,
          hasVisibleContent: false,
        });
      }
      throw new Error(`Empty response from API (finish_reason: ${finishReason || 'unknown'})`);
    }

    // Rotate key after successful request to distribute load
    if (totalKeys > 1) {
      keyManager.rotateKey();
    }

    return content;
  }, { maxRetries: options.maxRetries ?? 2, baseDelay: 2000 });
}

/**
 * Parse screenplay text into structured data
 */
export async function parseScript(
  rawScript: string,
  options: ParseOptions
): Promise<ScriptData> {
  // 构建场景数量限制提示
  const sceneCountHint = options.sceneCount 
    ? `\n\n【重要】请仅提取最重要的 ${options.sceneCount} 个场景，挑选剧情中最具代表性和视觉冲击力的场景。`
    : '';

  const userPrompt = `请分析以下剧本/故事内容：

${rawScript}

语言：${options.language || '中文'}${sceneCountHint}`;

  const response = await callChatAPI(PARSE_SYSTEM_PROMPT, userPrompt, options);
  const cleaned = cleanJsonString(response);

  try {
    const parsed = JSON.parse(cleaned);

    // Validate and transform scenes with detailed visual design
    const scenes = (parsed.scenes || []).map((s: any, i: number) => ({
      id: s.id || `scene_${i + 1}`,
      name: s.name || s.location || `场景${i + 1}`,
      location: s.location || '未知地点',
      time: normalizeTimeValue(s.time),
      atmosphere: s.atmosphere || '',
      visualPrompt: s.visualPrompt || '', // 用于场景概念图生成
      tags: s.tags || [],        // 场景标签
      notes: s.notes || '',      // 场景备注
      episodeId: s.episodeId,
    }));

    // Validate and transform characters with ALL extended fields
    const characters = (parsed.characters || []).map((c: any, i: number) => ({
      id: c.id || `char_${i + 1}`,
      name: c.name || `角色${i + 1}`,
      gender: c.gender,
      age: c.age,
      personality: c.personality,
      role: c.role,
      traits: c.traits,
      skills: c.skills,           // 保留技能字段
      keyActions: c.keyActions,   // 保留关键事迹
      appearance: c.appearance,   // 保留外貌描述
      relationships: c.relationships, // 保留人物关系
      tags: c.tags || [],         // 角色标签
      notes: c.notes || '',       // 角色备注
    }));

    // Parse episodes - use AI-generated if available, otherwise create default
    let episodes = (parsed.episodes || []).map((e: any, i: number) => ({
      id: e.id || `ep_${i + 1}`,
      index: e.index || i + 1,
      title: e.title || `第${i + 1}集`,
      description: e.description,
      sceneIds: e.sceneIds || [],
    }));

    // If no episodes from AI, create default episode with all scenes
    if (episodes.length === 0) {
      episodes = [{
        id: 'ep_1',
        index: 1,
        title: parsed.title || '第1集',
        description: parsed.logline,
        sceneIds: scenes.map((s: any) => s.id),
      }];
    } else {
      // Ensure all scenes are assigned to an episode
      const assignedSceneIds = new Set(episodes.flatMap((e: any) => e.sceneIds));
      const unassignedScenes = scenes.filter((s: any) => !assignedSceneIds.has(s.id));
      if (unassignedScenes.length > 0 && episodes.length > 0) {
        // Add unassigned scenes to the last episode
        episodes[episodes.length - 1].sceneIds.push(...unassignedScenes.map((s: any) => s.id));
      }
    }

    const scriptData: ScriptData = {
      title: parsed.title || '未命名剧本',
      genre: parsed.genre,
      logline: parsed.logline,
      language: options.language || '中文',
      characters,
      scenes,
      episodes,
      storyParagraphs: (parsed.storyParagraphs || []).map((p: any, i: number) => ({
        id: p.id || i + 1,
        text: p.text || '',
        sceneRefId: p.sceneRefId || 'scene_1',
      })),
    };

    return scriptData;
  } catch (e) {
    console.error('[parseScript] Failed to parse JSON:', cleaned);
    throw new Error('无法解析AI返回的剧本数据');
  }
}

/**
 * Generate shot list from parsed script data
 * Uses per-scene generation with parallel processing support for multi-key
 */
export async function generateShotList(
  scriptData: ScriptData,
  options: ShotGenerationOptions,
  onSceneProgress?: (sceneIndex: number, total: number) => void,
  onShotsGenerated?: (newShots: Shot[], sceneIndex: number) => void, // 流式回调，每批校验通过后立即通知
  onWarning?: (stage: string, message: string, plannedShotIds: string[]) => void, // 非阻塞警告（如连续性审查失败）
): Promise<Shot[]> {
  if (!scriptData.scenes || scriptData.scenes.length === 0) {
    return [];
  }

  const sceneIndexById = new Map(scriptData.scenes.map((scene, index) => [scene.id, index]));

  console.log(`[generateShotList] 使用有弹性的分镜管线处理 ${scriptData.scenes.length} 个场景（${scriptData.episodes?.length || 1} 集）`);

  const shots = await generateDetailedStoryboard(
    scriptData,
    {
      apiKey: options.apiKey,
      provider: options.provider,
      baseUrl: options.baseUrl,
      model: options.model,
      language: options.language || scriptData.language || '中文',
      targetDuration: options.targetDuration,
      styleId: options.styleId,
      characterDescriptions: options.characterDescriptions,
      temperature: options.temperature,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
    },
    {
      onShotsGenerated: (batch) => {
        const first = batch[0];
        const sceneIndex = first ? sceneIndexById.get(first.sceneRefId) ?? 0 : 0;
        onShotsGenerated?.(batch, sceneIndex);
      },
      onProgress: (progress) => {
        if (progress.stage === 'review_warning') {
          onWarning?.(progress.stage, progress.message, progress.plannedShotIds);
        }
      },
    },
  );

  // 重新编号为顺序 ID（与旧行为一致）
  let finalShots = shots.map((shot, index) => ({
    ...shot,
    id: `shot-${index + 1}`,
    index: index + 1,
  }));

  // 如果设置了分镜数量限制，截取到指定数量（按场景均匀挑选，与旧行为一致）
  const targetShotCount = options.shotCount;
  if (targetShotCount && finalShots.length > targetShotCount) {
    const sceneShotMap = new Map<string, Shot[]>();
    for (const shot of finalShots) {
      const sceneId = shot.sceneRefId;
      if (!sceneShotMap.has(sceneId)) {
        sceneShotMap.set(sceneId, []);
      }
      sceneShotMap.get(sceneId)!.push(shot);
    }

    const selectedShots: Shot[] = [];
    const sceneIds = Array.from(sceneShotMap.keys());
    const shotsNeededPerScene = Math.ceil(targetShotCount / sceneIds.length);

    for (const sceneId of sceneIds) {
      const sceneShots = sceneShotMap.get(sceneId)!;
      // 取前 N 个（最重要的）
      selectedShots.push(...sceneShots.slice(0, shotsNeededPerScene));
    }

    // 截取到目标数量并重新编号
    finalShots = selectedShots.slice(0, targetShotCount).map((s, idx) => ({
      ...s,
      id: `shot-${idx + 1}`,
      index: idx + 1,
    }));
  }

  return finalShots;
}

/**
 * Generate a screenplay from creative input (idea, MV concept, ad brief, or storyboard script)
 * Output format is compatible with importFullScript() for seamless integration
 * 
 * Supports:
 * - One-liner ideas: "A love story in a coffee shop"
 * - MV concepts: "A music video about summer youth"
 * - Ad briefs: "30-second energy drink commercial"
 * - Detailed storyboard scripts: Scripts with shot descriptions
 */
// 基础 prompt（用于无分镜结构的创意输入：MV、广告、一句话创意等）
const CREATIVE_SCRIPT_BASE_PROMPT = `你是一位专业的影视编剧和分镜师。根据用户的创意输入，生成完整的剧本。

用户可能输入：
- 一句话创意："咖啡店的爱情故事"
- MV概念："夏日青春的音乐视频"
- 广告简报："30秒运动饮料广告"

输出格式必须严格遵循（这是导入系统的标准格式）：

---
《剧本标题》

**大纲：**
[简短描述整体故事/主题/概念]

**人物小传：**
角色A：[XX岁]，[身份/职业]，[性格特点]，[外貌特征]
角色B：[XX岁]，[身份/职业]，[性格特点]，[外貌特征]

**第1集**

**1-1 日 内 地点名称**
人物：角色A、角色B

△[场景描写，包括环境、光线、氛围]

角色A：（动作/表情）台词内容

角色B：（动作/表情）台词内容

**1-2 夜 外 另一个地点**
...
---

重要要求：
1. 必须包含《标题》、**大纲：**、**人物小传：**、**第X集**
2. 场景头格式：**编号 日/夜 内/外 地点**
3. 每个场景必须有"人物："行
4. 动作描写用 △ 开头
5. 对白格式：角色名：（动作）台词
6. MV/广告也要拆分成场景和分镜，只是内容侧重画面和音效
7. 语言与用户输入保持一致（中文输入用中文输出）
8. **时代一致性**：大纲中必须明确时代背景；人物小传中的服装、发型、道具必须严格符合该时代（如古代剧不得出现现代服装/电子产品；现代剧不得出现古代服饰）
9. **世界观一致性**：场景地点、建筑风格、社会规则必须符合剧本设定的世界观，不得出现矛盾元素`;

// 针对已有分镜结构输入的额外指令（如【镜头1】到【镜夷12】）
const STORYBOARD_STRUCTURE_PROMPT = `

**★★★ 检测到已有分镜结构，必须遵守以下规则 ★★★**

1. 保留原有的每一个镜头/场景，一个都不能少
2. 用户输入有12个镜头，输出必须有12个场景
3. 每个原始镜头转换为一个 **X-X 日/夜 内/外 地点** 格式的场景
4. 绝对禁止合并、省略、压缩镜头数量

**★★★ 场景内容格式（极其重要）★★★**

每个场景内只能有：
1. 人物行：人物：角色A、角色B
2. 一个动作行：△[将该镜头所有画面、动作、对白、音效等压缩为一句完整的视觉描述]

禁止在场景内写多行！禁止分别列出对白、音效！所有内容必须压缩到一个 △ 行中。

示例：
用户输入【镜头1】包含画面描述+对白+音效，你的输出应该是：
**1-1 日 内 篮球馆**
人物：马一花、沈星晴
△记分牌特写显示68:70，马一花带球被包夹表情焦躁，全场屏息，心跳声逐渐响起

而不是：
**1-1 日 内 篮球馆**
人物：马一花、沈星晴
△记分牌特写
马一花：（焦躁）...
【音效】心跳声

后者是错误的！会导致生成多个分镜！`;

export interface ScriptGenerationOptions {
  apiKey: string;
  provider: string;
  baseUrl: string;
  model: string;
  language?: string;
  targetDuration?: string;
  sceneCount?: number;
  shotCount?: number;
  styleId?: string;
}

/**
 * Generate screenplay from creative input
 * Returns script text in import-compatible format
 */
export async function generateScriptFromIdea(
  idea: string,
  options: ScriptGenerationOptions
): Promise<string> {
  const { language = '中文', targetDuration = '60s', sceneCount, shotCount, styleId } = options;
  
  // 根据时长生成参考范围（不是硬限制，是给 AI 的参考）
  const durationSeconds = targetDuration === 'auto' ? 0 : (parseInt(targetDuration) || 60);
  let durationGuidance = '';
  if (durationSeconds > 0 && !sceneCount && !shotCount) {
    // 参考：每个镜头约2-5秒
    const minShots = Math.max(2, Math.ceil(durationSeconds / 5));
    const maxShots = Math.max(3, Math.ceil(durationSeconds / 2));
    durationGuidance = `\n- 时长参考：${durationSeconds}秒视频通常包含 ${minShots}-${maxShots} 个分镜，请根据内容需要自行把握节奏`;
  }

  // 检测输入类型
  const inputType = detectInputType(idea);
  
  // 统计原始输入中的镜头/场景数量
  // 支持多种格式：【镜头1】、**【镜头1：...】**、镜头1、场景1 等
  const shotMatches = idea.match(/\*?\*?[\[\u3010]\s*镜头\s*\d+/g) || [];
  const sceneMatches = idea.match(/场景\s*\d+/g) || [];
  const originalShotCount = Math.max(shotMatches.length, sceneMatches.length);
  
  console.log('[generateScriptFromIdea] 镜头匹配:', shotMatches);
  console.log('[generateScriptFromIdea] 场景匹配:', sceneMatches);
  
  // 如果检测到已有分镜结构，强调保留
  const preserveStructureNote = originalShotCount > 0 
    ? `\n\n**★★★ 特别注意 ★★★**
用户输入包含 ${originalShotCount} 个镜头/场景，你的输出必须有对应的 ${originalShotCount} 个场景（**1-1** 到 **1-${originalShotCount}**）。

重要：每个场景内只能有一个 △ 动作行！将该镜头的所有画面、对白、音效压缩成一句话。
禁止分别列出多行对白或音效，否则会生成多个分镜！`
    : '';
  
  const userPrompt = `请根据以下创意输入生成完整剧本：

[输入类型] ${inputType}

[创意内容]
${idea}

[要求]
- 语言：${language}
- 目标时长：${targetDuration === 'auto' ? '根据内容自行决定' : `约 ${targetDuration}`}${durationGuidance}
${originalShotCount > 0 ? `- 场景数量：必须有 ${originalShotCount} 个（与原始镜头一一对应）` : sceneCount ? `- 场景数量：约 ${sceneCount} 个` : '- 场景数量：根据内容和时长自行决定'}
${originalShotCount > 0 ? '' : shotCount ? `- 分镜数量：约 ${shotCount} 个` : '- 分镜数量：根据内容和时长自行决定'}
${styleId ? `- 视觉风格：${styleId}` : ''}

请生成符合标准格式的完整剧本，包含：
1. 剧本标题
2. 大纲（简述主题/故事）
3. 人物小传（每个角色的基本信息）
4. 完整的场景和对白${preserveStructureNote}`;

  console.log('[generateScriptFromIdea] 输入类型:', inputType);
  console.log('[generateScriptFromIdea] 创意内容:', idea.substring(0, 100));
  console.log('[generateScriptFromIdea] 检测到原始镜头数:', originalShotCount);
  
  // 根据是否有分镜结构选择不同的 system prompt
  // - 有分镜结构：使用基础 + 分镜结构特殊指令（每个场景只能有一个动作行）
  // - 无分镜结构：使用基础 prompt（允许正常展开多个动作/对白）
  const systemPrompt = originalShotCount > 0
    ? CREATIVE_SCRIPT_BASE_PROMPT + STORYBOARD_STRUCTURE_PROMPT
    : CREATIVE_SCRIPT_BASE_PROMPT;
  
  console.log('[generateScriptFromIdea] 使用 prompt 类型:', originalShotCount > 0 ? '分镜结构模式' : '普通创意模式');
  
  // 对于详细分镜脚本，需要更高的 max_tokens
  const extendedOptions = {
    ...options,
    maxTokens: originalShotCount > 5 ? 8192 : 4096, // 多镜头时增加输出长度
  };
  
  const response = await callChatAPI(systemPrompt, userPrompt, extendedOptions);
  
  console.log('[generateScriptFromIdea] 生成剧本长度:', response.length);
  
  return response;
}

/**
 * Detect the type of creative input
 */
function detectInputType(input: string): string {
  const trimmed = input.trim();
  const lineCount = trimmed.split('\n').filter(l => l.trim()).length;
  
  // 检测已有分镜结构：【镜头X】或 **【镜头X】**
  if (/[【\[]\s*镜头\s*\d+/i.test(trimmed) || /\*\*.*镜头.*\*\*/i.test(trimmed)) {
    return '详细分镜脚本';
  }
  
  // 检测MV概念
  if (/MV|[音乐][视音][频像]|music\s*video/i.test(trimmed)) {
    return 'MV概念';
  }
  
  // 检测广告简报
  if (/广告|宣传[片视频]|commercial|ad\s*brief|品牌/i.test(trimmed)) {
    return '广告简报';
  }
  
  // 检测预告片
  if (/预告[片视频]|trailer|宣传片/i.test(trimmed)) {
    return '预告片脚本';
  }
  
  // 检测短视频
  if (/短视频|抹音|tiktok|快手|reels/i.test(trimmed)) {
    return '短视频创意';
  }
  
  // 根据长度判断
  if (lineCount <= 3 && trimmed.length < 100) {
    return '一句话创意';
  } else if (lineCount <= 10) {
    return '故事大纲';
  } else {
    return '详细故事描述';
  }
}

export type { ParseOptions, ShotGenerationOptions };
