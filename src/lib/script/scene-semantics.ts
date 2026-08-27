/**
 * Shared scene-semantic extraction used by both script import paths and AI calibration.
 * High-confidence setting cues take precedence over incidental words in dialogue.
 */

export interface SceneSemanticInput {
  header?: string;
  location?: string;
  content?: string;
}

export interface SceneSemanticProfile {
  atmosphere: string;
  tags: string[];
  evidence: string[];
  forbiddenAtmospheres: string[];
  protected: boolean;
}

interface SemanticRule {
  category: string;
  patterns: RegExp[];
  atmosphere: string;
  forbiddenAtmospheres?: string[];
}

const SEMANTIC_RULES: SemanticRule[] = [
  {
    category: 'mourning',
    patterns: [/灵堂|葬礼|丧礼|出殡|守灵|灵柩|棺材|遗像|花圈|祭奠|吊唁|白事|香案|挽联/],
    atmosphere: '肃穆、哀伤、压抑',
    forbiddenAtmospheres: ['温馨', '欢乐', '明快', '喜庆'],
  },
  {
    category: 'horror',
    patterns: [/尸体|血泊|凶杀|鬼魂|厉鬼|恐怖|诡异|阴森|骸骨/],
    atmosphere: '阴森、恐怖、压迫',
    forbiddenAtmospheres: ['温馨', '欢乐', '轻松'],
  },
  {
    category: 'conflict',
    patterns: [/打斗|厮杀|冲突|争执|追杀|袭击|刀剑|枪声|爆炸|危险/],
    atmosphere: '紧张、危险、压迫',
    forbiddenAtmospheres: ['温馨', '欢乐', '闲适'],
  },
  {
    category: 'mystery',
    patterns: [/密室|暗号|秘密|调查|线索|黑暗|迷雾|神秘/],
    atmosphere: '神秘、冷峻、压抑',
    forbiddenAtmospheres: ['温馨', '欢乐', '喜庆'],
  },
  {
    category: 'sadness',
    patterns: [/悲伤|痛哭|哭泣|泪水|失声痛哭|诀别|离世|哀悼/],
    atmosphere: '悲伤、沉重、克制',
    forbiddenAtmospheres: ['欢乐', '喜庆', '明快'],
  },
  {
    category: 'warmth',
    patterns: [/温馨|幸福|欢笑|欢快|其乐融融|家庭团聚|相互依偎/],
    atmosphere: '温馨、亲密、柔和',
  },
];

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

export function analyzeSceneSemantics(input: SceneSemanticInput): SceneSemanticProfile {
  const source = [input.header, input.location, input.content]
    .filter(Boolean)
    .join('\n');

  for (const rule of SEMANTIC_RULES) {
    const matched = rule.patterns.filter(pattern => pattern.test(source));
    if (matched.length === 0) continue;

    const evidence = matched.flatMap(pattern => {
      const match = source.match(pattern);
      return match ? match.slice(0, 3) : [];
    });
    const location = input.location?.trim();
    const tags = unique([rule.category, location && source.includes(location) ? location : '', ...evidence]);

    return {
      atmosphere: rule.atmosphere,
      tags,
      evidence: unique(evidence),
      forbiddenAtmospheres: rule.forbiddenAtmospheres || [],
      protected: rule.category !== 'warmth',
    };
  }

  return {
    atmosphere: '平静、自然',
    tags: [],
    evidence: [],
    forbiddenAtmospheres: [],
    protected: false,
  };
}

export function isAtmosphereConflict(
  atmosphere: string | undefined,
  profile: SceneSemanticProfile,
): boolean {
  if (!atmosphere || profile.forbiddenAtmospheres.length === 0) return false;
  return profile.forbiddenAtmospheres.some(term => atmosphere.includes(term));
}
