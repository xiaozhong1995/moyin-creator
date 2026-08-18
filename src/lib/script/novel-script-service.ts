// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import { callFeatureAPI } from '@/lib/ai/feature-router';
import { retryOperation } from '@/lib/utils/retry';

export interface NovelScriptGenerationOptions {
  language: string;
  targetDuration: string;
  styleId: string;
  totalEpisodes?: number;
  variants?: number;
  resumeDrafts?: NovelScriptResumeDraft[];
  /** Reuse the original planning result when continuing an interrupted task. */
  resumeContext?: NovelScriptResumeContext;
  onProgress?: (message: string) => void;
  /** Called after each generated episode; completed is true for the final episode. */
  onVariant?: (result: NovelScriptGenerationResult, index: number, completed?: boolean) => void;
}

export interface NovelScriptGenerationResult {
  title: string;
  content: string;
  episodeCount: number;
  totalEpisodeCount?: number;
  resumeContext?: NovelScriptResumeContext;
}

export interface NovelScriptResumeContext {
  brief: string;
  episodeCount: number;
  novelSource: string;
  storyLock: string;
}

export interface NovelScriptResumeDraft {
  variantIndex: number;
  content: string;
  episodeCount: number;
  totalEpisodeCount?: number;
  resumeContext?: NovelScriptResumeContext;
}

const MAX_NOVEL_CHARS = 120000;
const NOVEL_CHUNK_CHARS = 18000;

const cleanGeneratedText = (value: string): string =>
  value.replace(/^```(?:text|markdown)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();

const getTitle = (content: string, index: number): string => {
  const title = content.match(/[《「]([^》」\n]{1,60})[》」]/)?.[1]?.trim();
  if (title) return title;
  const firstLine = content.split('\n').map((line) => line.trim()).find(Boolean);
  return firstLine?.replace(/^#+\s*/, '').slice(0, 60) || `小说改编剧本 ${index}`;
};

const hasUsableEpisode = (content: string, episodeIndex: number): boolean => {
  const episodePattern = new RegExp(`第\\s*${episodeIndex}\\s*集`);
  const sceneCount = (content.match(/\d+-\d+\s+(?:日|夜|晨|暮)\s+(?:内|外|内外|内\/外)/g) || []).length;
  const actionCount = (content.match(/(^|\n)\s*△/g) || []).length;
  const dialogueCount = (content.match(/(^|\n)\s*[^\n：:]{1,20}[：:]/g) || []).length;
  return episodePattern.test(content) && sceneCount >= 3 && actionCount >= 3 && dialogueCount >= 3;
};

const splitNovel = (novel: string): string[] => {
  const source = novel.slice(0, MAX_NOVEL_CHARS);
  const chunks: string[] = [];
  for (let start = 0; start < source.length; start += NOVEL_CHUNK_CHARS) {
    const end = Math.min(source.length, start + NOVEL_CHUNK_CHARS);
    const candidate = source.slice(start, end);
    const splitAt = candidate.lastIndexOf('\n');
    chunks.push(source.slice(start, splitAt > NOVEL_CHUNK_CHARS * 0.65 ? start + splitAt : end));
  }
  return chunks;
};

async function callWithRetry(systemPrompt: string, userPrompt: string, options: Parameters<typeof callFeatureAPI>[3]) {
  return retryOperation(
    () => callFeatureAPI('script_analysis', systemPrompt, userPrompt, options),
    { maxRetries: 2, baseDelay: 2500 },
  );
}

type NovelBriefResult = NovelScriptResumeContext;

/** Keeps each episode grounded in the corresponding original-text window. */
const getEpisodeSource = (novel: string, episodeIndex: number, episodeCount: number): string => {
  const source = novel.slice(0, MAX_NOVEL_CHARS);
  if (!source) return '原文未提供';
  const start = Math.floor(((episodeIndex - 1) / episodeCount) * source.length);
  const end = Math.max(start + 1, Math.floor((episodeIndex / episodeCount) * source.length));
  const windowSize = end - start;
  const context = Math.min(1600, Math.floor(windowSize * 0.18));
  const rawStart = Math.max(0, start - context);
  const rawEnd = Math.min(source.length, end + context);
  return source.slice(rawStart, rawEnd).trim();
};

async function buildNovelBrief(novel: string, options: NovelScriptGenerationOptions): Promise<NovelBriefResult> {
  const chunks = splitNovel(novel);
  const summaries: string[] = [];
  const systemPrompt = `你是影视改编策划和故事编辑。请从小说片段中提取后续剧本改编必须保留的信息，输出中文纯文本摘要。
请按以下结构整理，缺失项写“原文未明确”，不要凭空补写：
【故事引擎】主角、主角可见欲望、内在缺口/创伤、对立力量、核心冲突、失败代价、主题、受众承诺
【情节事件】按发生顺序列出事件、因果、转折、秘密、伏笔、高潮和结局线索
【人物关系】主要人物的身份、目标、关系、关键变化、独特功能；标记可合并或可删减的次要人物
【场景资产】关键地点、时代、道具、空间关系、可视化动作和环境线索
    【改编约束】必须保留的情节/人物/情绪；可以压缩、合并的部分；禁止改变的部分
【原著细节保真清单】逐条记录原文明确写出的姓名、称谓、年龄感、外貌、服装、动作、道具、伤痕、声音、地点、民俗、关系和对白意图；后续不得用“有人”“某物”等模糊词替代
【不可改动主线锁】用 E01、E02……列出原著事件的严格发生顺序、触发原因、直接后果、人物动机、关键转折、结局方向和不可替换的人物；标注“不可新增主线事件”“不可改变人物生死和关系”“不可改变因果”。
内心独白必须在后续改编中转化为可观察动作、潜台词对白或环境象征。不要写空泛评价，控制在 1400 字以内。`;

  for (let index = 0; index < chunks.length; index += 1) {
    options.onProgress?.(`正在分析小说内容 ${index + 1}/${chunks.length}...`);
    summaries.push(await callWithRetry(systemPrompt, `这是小说第 ${index + 1}/${chunks.length} 个片段：\n\n${chunks[index]}`, {
      temperature: 0.2,
      maxTokens: 2200,
    }));
  }

  options.onProgress?.('正在整理全剧改编规划...');
  const storyLock = await callWithRetry(
    `你是原著连续性编辑。请建立“不可改动主线事件账本”，只能依据提供的小说片段摘要整理，不能创作新剧情。
按严格发生顺序输出 E01、E02……，每条必须包含：事件事实、发生原因、直接结果、涉及人物、关键道具/线索、人物关系变化。
明确列出：主角是谁、主角目标、主要对立力量、关键转折、人物生死、最终结局方向。
如果摘要没有明确写出，标记“原文未明确”，不要猜测。禁止合并会改变因果的事件，禁止改变人物身份或关系。控制在 5000 字以内。`,
    summaries.map((summary, index) => `【片段 ${index + 1} 摘要】\n${summary}`).join('\n\n'),
    { temperature: 0.1, maxTokens: 5000 },
  );
  const brief = await callWithRetry(
    `你是资深短剧总编剧、导演和连续性统筹。请把多个小说片段摘要合并成一份可执行的全剧改编 brief。
    输出纯文本，控制在 9000 字以内。第一行必须写“建议集数：N”。剧本语言：${options.language}。目标集数：${options.totalEpisodes || '由故事体量决定'} 集。

必须包含以下章节：
    【改编定位】一句话 logline、目标画幅/时长、类型、受众承诺、视觉基调
【不可改动主线锁】完整复述事件账本中的 E01、E02……，严格保持顺序、因果、人物关系、生死和结局方向
【故事引擎】主角欲望、对立力量、核心冲突、赌注、主题
【三幕/阶段骨架】开端与触发事件、第一次转折、中段反转、至暗时刻、高潮、结局
【角色圣经】主角/对立角色/关键配角的剧情功能、目标、关系、人物弧线、外貌与服化道连续性锚点；允许合并/删减的角色
【世界与视觉圣经】时代、地点、空间、道具、色彩、光线和整体风格；禁止出现的时代/世界观矛盾
【分集规划】每集的核心事件、情绪变化、冲突升级、关键视觉动作、集尾钩子或反转；每集只保留一个主冲突
【不可改动主线锁】把原著事件按严格顺序编号，明确每个事件的原因、结果、涉及人物和关键事实；这部分是后续分集生成的验收基准，不能为了节奏改写成另一条故事线
【可调整表现层】只能调整场景合并、时间压缩、镜头切入、对白措辞和心理描写的外化方式；不得新增会改变主线的反派、秘密、恋爱关系、超自然规则或结局
          【改编规则】不采用固定比例压缩；只压缩重复描写、重复场景和不影响因果的过渡内容。不得删除或替换原文主线事件、关键人物、人物关系、关键动作、关键道具、民俗细节、伤痕线索和悬念信息；把心理描写外化为动作/潜台词/环境，避免说明性长对白。
每一集必须有：可见的开场钩子、至少一次信息/关系/危险变化、可执行的结尾悬念或反转。`,
    `【不可改动主线事件账本】\n${storyLock}\n\n${summaries.map((summary, index) => `【片段 ${index + 1} 摘要】\n${summary}`).join('\n\n')}`,
    { temperature: 0.25, maxTokens: 8000 },
  );
  const plannedCount = Number(brief.match(/建议集数\s*[：:]\s*(\d+)/)?.[1]);
  return {
    brief,
    episodeCount: options.totalEpisodes || (Number.isFinite(plannedCount) && plannedCount > 0 ? plannedCount : 6),
    novelSource: novel.slice(0, MAX_NOVEL_CHARS),
    storyLock,
  };
}

async function generateVariant(
  briefResult: NovelBriefResult,
  variantIndex: number,
  options: NovelScriptGenerationOptions,
  resumeDraft?: NovelScriptResumeDraft,
): Promise<NovelScriptGenerationResult> {
  const { brief, episodeCount, novelSource, storyLock } = briefResult;
  const direction = [
    '原著事实优先，突出人物关系和情绪递进',
    '原著事实不变，强化短剧节奏和集尾钩子',
    '原著事实不变，增强画面化表达和可拍摄动作',
  ][variantIndex];
  const commonPrompt = `你是资深影视编剧和剧本统筹。你现在执行的是“忠实改编”，不是根据小说另写一个相似故事。原著文本和改编 brief 是唯一事实来源。

主线锁定规则（优先级最高）：
- 必须保持主角、主要人物关系、人物目标、关键事件顺序、因果链、反转、死亡/生还状态、关键道具意义和结局方向不变。
- 不得把具体人物换成泛称，不得为了短剧效果新增另一套主线、反派、秘密、世界规则或结局。
- 允许的变化只有：合并重复场景、压缩时间、把内心描写外化为动作/潜台词、重写更短的对白、在不改变因果的前提下调整场景切入点。
- 如果 brief 与原著片段冲突，以原著明确写出的事实为准；如果原文未明确，写“原文未明确”，不要自行定案。

根据给定的小说改编 brief，生成可以直接进入制作流程的短剧剧本。

    严格输出可直接拍摄的剧本正文，不能写成剧情梗概、散文摘要或一句话串联事件。输出纯文本，不要解释过程，不要输出 Markdown 代码围栏。
格式要求：
1. ${variantIndex === 0 ? '先输出《剧名》、大纲和人物小传。' : '不要重复输出剧名、大纲和人物小传。'}
2. 场景头必须使用“1-1 日 内 地点”或“1-1 夜 外 地点”。
3. 场景中使用“人物：角色A、角色B”、动作行“△动作描写”、对白行“角色名：（情绪/动作）台词”。
4. 必须保留 brief 的角色圣经和原著细节保真清单中的姓名、关系、动作、道具、伤痕、声音、民俗和线索；不得把具体人物改写成“父母”“有人”“白衣人”等泛称。
5. 把心理活动改写成观众能看到或听到的动作、表情、潜台词、道具或环境反应；每场戏至少包含人物、可见动作、人物阻碍和情绪变化。
6. 候选版本只能改变镜头组织、节奏和对白表达，三个版本必须共享同一组 E01/E02 主线事件、人物关系、因果和结局；不得把候选写成三个不同故事。
7. 每集开头尽快呈现一个钩子，中段必须发生一次新的发现/决定/危险/关系变化，结尾必须落实 brief 中的悬念或反转；钩子和反转必须来自主线锁或原著事实，不得凭空新增改变主线的事件。
8. 角色首次出现时给出简短可视化特征，后续严格沿用角色圣经中的年龄感、发型、服装主线、标志道具和表演习惯。
9. 每集最长 8 分钟，建议 5-8 个场景，正文约 1200-2200 字，绝不能只用一段话概括全集。当前参考时长为${options.targetDuration === 'auto' ? '自动' : options.targetDuration}，但不得超过 8 分钟；对白短、可表演、有潜台词，避免人物互相复述已知信息。
10. 视觉风格参考：${options.styleId}；输出语言：${options.language}。
11. 本次改编方向：${direction}`;
  let content = resumeDraft?.content || '';
  const startEpisode = Math.max(1, (resumeDraft?.episodeCount || 0) + 1);
  if (!content && variantIndex === 0) {
    options.onProgress?.('正在生成剧名、全剧大纲和人物小传...');
    content = cleanGeneratedText(await callWithRetry(commonPrompt, `只生成剧名、大纲和人物小传，不要生成分集场景。\n\n【小说改编 brief】\n${brief}`, {
      temperature: 0.5,
      maxTokens: 3000,
    }));
  } else if (!content) {
    content = `《小说改编候选 ${variantIndex + 1}》\n\n**大纲：**\n${brief}`;
  }
  if (startEpisode > episodeCount) {
    return {
      title: getTitle(content, variantIndex + 1),
      content,
      episodeCount: episodeCount,
      totalEpisodeCount: episodeCount,
      resumeContext: briefResult,
    };
  }
  for (let episodeIndex = startEpisode; episodeIndex <= episodeCount; episodeIndex += 1) {
    options.onProgress?.(`正在生成候选 ${variantIndex + 1} 的第 ${episodeIndex}/${episodeCount} 集...`);
    const previousTail = content.slice(-1800);
    const episodeSource = getEpisodeSource(novelSource, episodeIndex, episodeCount);
    const episodePrompt = `只生成第 ${episodeIndex} 集完整可拍剧本，必须以“第${episodeIndex}集”开头，包含 5-8 个有编号的场景、人物行、动作行和对白。不要生成其他集，不要写剧情简介，不要把事件压缩成一段叙述，也不要重复全剧大纲。
先在内部检查：本集是否只有一个主冲突；开场是否有钩子；是否有一次明确的信息/关系/危险变化；结尾是否有悬念或反转；每个场景是否能被拍摄和被观众看见。

【本集对应的原著原文（必须优先忠实还原）】
${episodeSource}

【全剧改编 brief】
${brief}

【不可改动主线事件账本】
${storyLock}

【上一段内容，用于保持连续性】
${previousTail}

【输出前硬性自检】
- 至少 3 个场景头、3 行“△动作”、3 行角色对白；
- 必须出现原著中至少 3 个具体人物名和 3 个具体道具/动作细节；
- 本集事件必须来自上面的原著原文和 brief，不得用另一个原创事件替换；
- 结尾必须是可表演、可拍摄的画面或对白，不得用“故事未完”收尾。`;
    let episode = cleanGeneratedText(await callWithRetry(commonPrompt, episodePrompt, {
      temperature: 0.6 + variantIndex * 0.05,
      maxTokens: 5000,
    }));
    if (!hasUsableEpisode(episode, episodeIndex)) {
      options.onProgress?.(`第 ${episodeIndex} 集格式不完整，正在自动重试...`);
      episode = cleanGeneratedText(await callWithRetry(commonPrompt, `${episodePrompt}

上一次返回缺少完整剧本结构或细节。请只返回修正后的第${episodeIndex}集，必须补齐场景、人物、动作、对白和具体原著细节，不要解释。`, {
        temperature: 0.45,
        maxTokens: 5000,
      }));
    }
    content += `\n\n${episode}`;
    // Persist each completed episode so a long-running generation remains visible and recoverable.
    options.onVariant?.({
      title: getTitle(content, variantIndex + 1),
      content,
      episodeCount: episodeIndex,
      totalEpisodeCount: episodeCount,
      resumeContext: briefResult,
    }, variantIndex, episodeIndex === episodeCount);
  }
  return { title: getTitle(content, variantIndex + 1), content, episodeCount, totalEpisodeCount: episodeCount, resumeContext: briefResult };
}

/** Uses bounded intermediate summaries so long novels do not become one gateway-timeout request. */
export async function generateScreenplaysFromNovel(
  novel: string,
  options: NovelScriptGenerationOptions,
): Promise<NovelScriptGenerationResult[]> {
  const variants = Math.min(3, Math.max(1, options.variants || 1));
  const persistedContext = options.resumeContext || options.resumeDrafts?.find((draft) => draft.resumeContext)?.resumeContext;
  // Older drafts did not persist the planning context. Preserve their known total
  // episode count while rebuilding it once, instead of letting auto-planning change
  // the episode boundaries during resume.
  const legacyResumeEpisodeCount = options.resumeDrafts
    ?.map((draft) => draft.totalEpisodeCount || 0)
    .reduce((max, count) => Math.max(max, count), 0);
  const brief = persistedContext || await buildNovelBrief(novel, {
    ...options,
    totalEpisodes: options.totalEpisodes || legacyResumeEpisodeCount || undefined,
  });
  const resumeMap = new Map((options.resumeDrafts || []).map((draft) => [draft.variantIndex, draft]));
  // Keep candidates independent so episode 1 can be compared immediately.
  return Promise.all(Array.from({ length: variants }, (_, index) => {
    options.onProgress?.(`正在并行生成候选 ${index + 1}/${variants}...`);
    return generateVariant(brief, index, options, resumeMap.get(index));
  }));
}
