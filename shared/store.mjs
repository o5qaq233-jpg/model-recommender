import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');
export const CATALOG_PATH = path.join(REPO_ROOT, 'catalog', 'models.json');

export function getConfigPath() {
  if (process.env.MODEL_RECOMMENDER_CONFIG_PATH) {
    return path.resolve(process.env.MODEL_RECOMMENDER_CONFIG_PATH);
  }
  return path.join(os.homedir(), '.model-recommender', 'user-models.json');
}

export function loadCatalog() {
  const raw = fs.readFileSync(CATALOG_PATH, 'utf8');
  return JSON.parse(raw);
}

export function createDefaultState() {
  return {
    version: 1,
    updatedAt: null,
    settings: {
      distinguishReasoning: true,
      preference: 'balanced', // 'balanced' | 'quality' | 'economy'
    },
    collapsedFamilies: {},
    ownedModels: {},
    customModels: [],
  };
}

function sanitizeStringArray(arr, maxLen = 20) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxLen) break;
  }
  return out;
}

export function normalizeState(raw) {
  const base = createDefaultState();
  if (!raw || typeof raw !== 'object') return base;

  const pref = raw.settings?.preference;
  base.settings.distinguishReasoning =
    typeof raw.settings?.distinguishReasoning === 'boolean'
      ? raw.settings.distinguishReasoning
      : true;
  base.settings.preference =
    pref === 'quality' || pref === 'economy' || pref === 'balanced'
      ? pref
      : 'balanced';

  base.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : null;

  if (raw.collapsedFamilies && typeof raw.collapsedFamilies === 'object') {
    for (const [k, v] of Object.entries(raw.collapsedFamilies)) {
      if (typeof k === 'string' && k.trim()) {
        base.collapsedFamilies[k.trim()] = Boolean(v);
      }
    }
  }

  if (raw.ownedModels && typeof raw.ownedModels === 'object') {
    for (const [modelId, entry] of Object.entries(raw.ownedModels)) {
      if (!modelId || !entry || typeof entry !== 'object') continue;
      base.ownedModels[modelId] = {
        enabled: Boolean(entry.enabled),
        platforms: sanitizeStringArray(entry.platforms, 10),
        reasoningLevels: sanitizeStringArray(entry.reasoningLevels, 10),
        note: typeof entry.note === 'string' ? entry.note.trim().slice(0, 240) : '',
      };
    }
  }

  if (Array.isArray(raw.customModels)) {
    const seenIds = new Set();
    for (const item of raw.customModels) {
      if (!item || typeof item !== 'object') continue;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      if (!name) continue;
      const id =
        typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : `custom-${crypto.randomBytes(4).toString('hex')}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const familyId =
        typeof item.familyId === 'string' && item.familyId.trim()
          ? item.familyId.trim()
          : 'other';
      const familyName =
        typeof item.familyName === 'string' && item.familyName.trim()
          ? item.familyName.trim()
          : familyId === 'other'
            ? '其他 / 自定义'
            : familyId;

      const supportedReasoning = sanitizeStringArray(
        item.supportedReasoning ?? item.reasoningLevels,
        10,
      );
      const reasoningLevels = sanitizeStringArray(
        item.reasoningLevels ?? supportedReasoning,
        10,
      );

      base.customModels.push({
        id,
        name: name.slice(0, 120),
        familyId,
        familyName: familyName.slice(0, 80),
        seriesName:
          typeof item.seriesName === 'string' && item.seriesName.trim()
            ? item.seriesName.trim().slice(0, 60)
            : '自定义模型',
        enabled: item.enabled !== false,
        platforms: sanitizeStringArray(item.platforms, 10),
        supportedReasoning,
        reasoningLevels,
        tags: sanitizeStringArray(item.tags, 12),
        note: typeof item.note === 'string' ? item.note.trim().slice(0, 240) : '',
      });
    }
  }

  return base;
}

export function loadUserState() {
  const configPath = getConfigPath();
  if (!fs.existsSync(configPath)) {
    return createDefaultState();
  }
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    return normalizeState(JSON.parse(raw));
  } catch {
    return createDefaultState();
  }
}

export function saveUserState(nextState) {
  const configPath = getConfigPath();
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });

  const normalized = normalizeState(nextState);
  normalized.updatedAt = new Date().toISOString();

  const payload = JSON.stringify(normalized, null, 2) + '\n';
  const tmpPath = path.join(
    dir,
    `.user-models.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`,
  );

  fs.writeFileSync(tmpPath, payload, 'utf8');
  try {
    fs.renameSync(tmpPath, configPath);
  } catch {
    // Fallback on Windows if rename collides with a concurrent reader
    fs.copyFileSync(tmpPath, configPath);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
  return normalized;
}

export function addCustomModel(modelInput) {
  const state = loadUserState();
  const name = typeof modelInput?.name === 'string' ? modelInput.name.trim() : '';
  if (!name) {
    throw new Error('模型名称不能为空');
  }
  const familyId =
    typeof modelInput?.familyId === 'string' && modelInput.familyId.trim()
      ? modelInput.familyId.trim()
      : 'other';

  const catalog = loadCatalog();
  const matchedFamily = catalog.families.find((f) => f.id === familyId);
  const familyName =
    typeof modelInput?.familyName === 'string' && modelInput.familyName.trim()
      ? modelInput.familyName.trim()
      : matchedFamily
        ? matchedFamily.name
        : familyId === 'other'
          ? '其他 / 自定义'
          : familyId;

  const supportedReasoning = sanitizeStringArray(
    modelInput?.supportedReasoning ?? modelInput?.reasoningLevels,
    10,
  );

  const entry = {
    id: `custom-${crypto.randomBytes(4).toString('hex')}`,
    name: name.slice(0, 120),
    familyId,
    familyName: familyName.slice(0, 80),
    seriesName:
      typeof modelInput?.seriesName === 'string' && modelInput.seriesName.trim()
        ? modelInput.seriesName.trim().slice(0, 60)
        : '自定义模型',
    enabled: modelInput?.enabled !== false,
    platforms: sanitizeStringArray(modelInput?.platforms, 10),
    supportedReasoning,
    reasoningLevels: supportedReasoning,
    tags: sanitizeStringArray(modelInput?.tags, 12),
    note: typeof modelInput?.note === 'string' ? modelInput.note.trim().slice(0, 240) : '',
  };

  state.customModels.push(entry);
  // Auto-expand the target family so the user sees what they just added
  state.collapsedFamilies[familyId] = false;
  const saved = saveUserState(state);
  return { state: saved, added: entry };
}

export function deleteCustomModel(modelId) {
  const state = loadUserState();
  const before = state.customModels.length;
  state.customModels = state.customModels.filter((m) => m.id !== modelId);
  const saved = saveUserState(state);
  return { state: saved, removed: state.customModels.length < before };
}

export function applyModelSelections(input = {}) {
  const catalog = loadCatalog();
  const state = loadUserState();

  const modelToFamily = new Map();
  for (const fam of catalog.families) {
    for (const s of fam.series) {
      for (const m of s.models) {
        modelToFamily.set(m.id, fam.id);
      }
    }
  }

  if (input.replaceAll === true) {
    for (const entry of Object.values(state.ownedModels)) {
      entry.enabled = false;
    }
    for (const cm of state.customModels) {
      cm.enabled = false;
    }
  }

  if (typeof input.distinguishReasoning === 'boolean') {
    state.settings.distinguishReasoning = input.distinguishReasoning;
  }

  if (
    input.preference === 'balanced' ||
    input.preference === 'quality' ||
    input.preference === 'economy'
  ) {
    state.settings.preference = input.preference;
  }

  const incomingPlatforms = sanitizeStringArray(input.platforms, 10);
  const incomingReasoning = sanitizeStringArray(input.reasoningLevels, 10);
  const incomingNote =
    typeof input.note === 'string' ? input.note.trim().slice(0, 240) : '';

  const enabledIds = [];
  const disabledIds = [];
  const unknownModelIds = [];
  const addedCustomNames = [];

  for (const rawId of sanitizeStringArray(input.enableModelIds, 60)) {
    const famId = modelToFamily.get(rawId);
    if (!famId) {
      unknownModelIds.push(rawId);
      continue;
    }
    const existing = state.ownedModels[rawId] || {
      enabled: false,
      platforms: [],
      reasoningLevels: [],
      note: '',
    };
    existing.enabled = true;
    if (incomingPlatforms.length > 0) {
      existing.platforms = sanitizeStringArray(
        [...existing.platforms, ...incomingPlatforms],
        10,
      );
    }
    if (incomingReasoning.length > 0) {
      existing.reasoningLevels = incomingReasoning;
    }
    if (incomingNote) {
      existing.note = incomingNote;
    }
    state.ownedModels[rawId] = existing;
    state.collapsedFamilies[famId] = false;
    enabledIds.push(rawId);
  }

  for (const rawId of sanitizeStringArray(input.disableModelIds, 60)) {
    if (state.ownedModels[rawId]) {
      state.ownedModels[rawId].enabled = false;
      disabledIds.push(rawId);
    }
  }

  if (Array.isArray(input.customModels)) {
    for (const cmInput of input.customModels) {
      const name = typeof cmInput?.name === 'string' ? cmInput.name.trim() : '';
      if (!name) continue;
      const familyId =
        typeof cmInput?.familyId === 'string' && cmInput.familyId.trim()
          ? cmInput.familyId.trim()
          : 'other';
      const matchedFam = catalog.families.find((f) => f.id === familyId);
      const familyName =
        typeof cmInput?.familyName === 'string' && cmInput.familyName.trim()
          ? cmInput.familyName.trim()
          : matchedFam
            ? matchedFam.name
            : familyId === 'other'
              ? '其他 / 自定义模型'
              : familyId;

      const existingCustom = state.customModels.find(
        (m) =>
          m.name.toLowerCase() === name.toLowerCase() &&
          m.familyId.toLowerCase() === familyId.toLowerCase(),
      );
      const mergedPlatforms = sanitizeStringArray(
        [...(cmInput.platforms || []), ...incomingPlatforms],
        10,
      );
      const supportedReasoning = sanitizeStringArray(
        cmInput.supportedReasoning ?? cmInput.reasoningLevels ?? incomingReasoning,
        10,
      );

      if (existingCustom) {
        existingCustom.enabled = true;
        if (mergedPlatforms.length > 0) {
          existingCustom.platforms = sanitizeStringArray(
            [...existingCustom.platforms, ...mergedPlatforms],
            10,
          );
        }
        if (supportedReasoning.length > 0) {
          existingCustom.supportedReasoning = supportedReasoning;
          existingCustom.reasoningLevels = supportedReasoning;
        }
        if (Array.isArray(cmInput.tags) && cmInput.tags.length > 0) {
          existingCustom.tags = sanitizeStringArray(
            [...existingCustom.tags, ...cmInput.tags],
            12,
          );
        }
        if (typeof cmInput.note === 'string' && cmInput.note.trim()) {
          existingCustom.note = cmInput.note.trim().slice(0, 240);
        }
      } else {
        state.customModels.push({
          id: `custom-${crypto.randomBytes(4).toString('hex')}`,
          name: name.slice(0, 120),
          familyId,
          familyName: familyName.slice(0, 80),
          seriesName:
            typeof cmInput?.seriesName === 'string' && cmInput.seriesName.trim()
              ? cmInput.seriesName.trim().slice(0, 60)
              : '自定义模型',
          enabled: true,
          platforms: mergedPlatforms,
          supportedReasoning,
          reasoningLevels: supportedReasoning,
          tags: sanitizeStringArray(cmInput.tags, 12),
          note:
            typeof cmInput?.note === 'string'
              ? cmInput.note.trim().slice(0, 240)
              : incomingNote,
        });
      }
      state.collapsedFamilies[familyId] = false;
      addedCustomNames.push(name);
    }
  }

  if (input.collapseOtherFamilies === true) {
    const ownedFamilyIds = new Set();
    for (const [modelId, entry] of Object.entries(state.ownedModels)) {
      if (entry?.enabled && modelToFamily.has(modelId)) {
        ownedFamilyIds.add(modelToFamily.get(modelId));
      }
    }
    for (const cm of state.customModels) {
      if (cm.enabled !== false) ownedFamilyIds.add(cm.familyId);
    }
    for (const fam of catalog.families) {
      if (!ownedFamilyIds.has(fam.id)) {
        state.collapsedFamilies[fam.id] = true;
      }
    }
  }

  const saved = saveUserState(state);
  const profile = buildResolvedProfile(catalog, saved);

  return {
    state: saved,
    profile,
    summary: {
      enabledIds,
      addedCustomNames,
      disabledIds,
      unknownModelIds,
      totalOwned: profile.ownedCount,
    },
  };
}

export function inferSelectionsFromNaturalLanguage(rawQuery, catalog = loadCatalog()) {
  const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
  if (!query) {
    return {
      matched: false,
      confidence: 'low',
      explanation: '请输入你的使用情况，例如“我用的是 Codex 软件里的模型，不知道怎么选”或“帮我加上 GPT-6.3”。',
      proposed: null,
      previewModels: [],
      suggestedPromptForAi: '',
    };
  }

  const lower = query.toLowerCase();
  const enableSet = new Set();
  const platformSet = new Set();
  const customModels = [];
  const reasons = [];

  const allPresetModels = [];
  for (const fam of catalog.families) {
    for (const s of fam.series) {
      for (const m of s.models) {
        allPresetModels.push({ ...m, familyId: fam.id, familyName: fam.name });
      }
    }
  }

  const isNegated = (keywordPattern) => {
    const re = new RegExp(`(?:没有|没买|不用|不需要|不包含|不看|没开)[^，。,.；;!！]{0,10}${keywordPattern}`, 'i');
    return re.test(query);
  };

  // 1. Direct preset model name/id match
  for (const m of allPresetModels) {
    const idNorm = m.id.toLowerCase();
    const nameNorm = m.name.toLowerCase();
    if (lower.includes(idNorm) || lower.includes(nameNorm)) {
      enableSet.add(m.id);
    }
  }

  // 2. Platform / software / family heuristics (aligned with late-2026 active models)
  if (/\bcodex\b|codex\s*软件/i.test(query) && !isNegated('codex')) {
    enableSet.add('gpt-6.3-astra');
    enableSet.add('gpt-6.2-sol');
    enableSet.add('gpt-6.1-terra');
    enableSet.add('gpt-6-luna');
    platformSet.add('Codex');
    reasons.push('检测到你在 Codex 中使用：匹配当前在役 GPT-6.3-Astra、GPT-6.2-Sol、GPT-6.1 Terra 与 GPT-6-Luna，并打上 Codex 入口标签');
  }

  if (/\bantigravity\b|anti-gravity|反重力|\bagy\b/i.test(query) && !isNegated('(?:antigravity|anti-gravity|反重力)')) {
    enableSet.add('gemini-4-neon');
    enableSet.add('gemini-4-carbon');
    enableSet.add('gemini-4-helium');
    enableSet.add('gemini-4-hydrogen');
    platformSet.add('Antigravity');
    reasons.push('检测到你在 Antigravity 中使用：匹配 Gemini 4 Neon / Carbon / Helium / Hydrogen，并打上 Antigravity 标签');
  }

  if (/\bworkbuddy\b|codebuddy/i.test(query) && !isNegated('workbuddy')) {
    enableSet.add('deepseek-v4.1-flash');
    enableSet.add('hunyuan-hy4.1');
    platformSet.add('Workbuddy');
    reasons.push('检测到 Workbuddy：匹配内置免费的 DeepSeek-V4.1-Flash 与腾讯混元 Hy4.1 主力模型');
  }

  if (/\bchatgpt\b|\bopenai\b/i.test(query) && !isNegated('(?:chatgpt|openai)')) {
    enableSet.add('gpt-6.3-astra');
    enableSet.add('gpt-6.2-sol');
    enableSet.add('gpt-6-luna');
    platformSet.add(/\bapi\b/i.test(query) ? '官方 API' : 'Web 网页');
    reasons.push('检测到 OpenAI / ChatGPT：匹配 GPT-6.3-Astra、GPT-6.2-Sol 与 GPT-6-Luna');
  }

  if (/\bclaude\b|\banthropic\b/i.test(query) && !isNegated('(?:claude|anthropic)')) {
    enableSet.add('claude-sonnet-5.6');
    enableSet.add('claude-opus-5.6');
    if (/\bapi\b/i.test(query)) platformSet.add('官方 API');
    reasons.push('检测到 Claude：匹配 Claude Sonnet 5.6 与 Opus 5.6');
  }

  if (/\bgemini\b|google\s*ai|ai\s*studio/i.test(query) && !isNegated('(?:gemini|google)')) {
    enableSet.add('gemini-4-neon');
    enableSet.add('gemini-4-helium');
    enableSet.add('gemini-3.8-flash');
    if (/\bapi\b|studio/i.test(query)) platformSet.add('官方 API');
    reasons.push('检测到 Gemini：匹配 Gemini 4 Neon、Helium 与 3.8 Flash');
  }

  if (/\bdeepseek\b|深度求索/i.test(query) && !isNegated('(?:deepseek|深度求索)')) {
    enableSet.add('deepseek-v4.1-flash');
    if (/\bapi\b/i.test(query) && !/没有额度|没额度|用完/.test(query)) {
      enableSet.add('deepseek-v4-pro');
      platformSet.add('官方 API');
    }
    reasons.push('检测到 DeepSeek：匹配 DeepSeek-V4.1-Flash 主力模型');
  }

  if (/混元|\bhunyuan\b|\bhy4\b/i.test(query) && !isNegated('(?:混元|hunyuan)')) {
    enableSet.add('hunyuan-hy4.1');
    reasons.push('检测到腾讯混元：匹配 Hunyuan Hy4.1 主力模型');
  }

  if (/\bqwen\b|通义|千问/i.test(query) && !isNegated('(?:qwen|通义|千问)')) {
    enableSet.add('qwen4-max');
    enableSet.add('qwen4-35b-a3b');
    reasons.push('检测到通义千问 Qwen：匹配 Qwen4-Max 与 Qwen4-35B-A3B');
  }

  if (/\bglm\b|智谱/i.test(query) && !isNegated('(?:glm|智谱)')) {
    enableSet.add('glm-5.4');
    reasons.push('检测到智谱 GLM：匹配 GLM-5.4');
  }

  if (/\bkimi\b|月之暗面|moonshot/i.test(query) && !isNegated('(?:kimi|月之暗面)')) {
    enableSet.add('kimi-k3.1-pro');
    enableSet.add('kimi-k3.2-flash');
    reasons.push('检测到 Kimi：匹配 Kimi K3.1 Pro 与 K3.2 Flash');
  }

  if (/\bgrok\b|\bxai\b/i.test(query) && !isNegated('(?:grok|xai)')) {
    enableSet.add('grok-4.7');
    reasons.push('检测到 xAI Grok：匹配 Grok 4.7');
  }

  if (/本地|ollama|lm\s*studio|vllm/i.test(query)) {
    platformSet.add('本地部署');
  }

  // 3. Detect explicit versioned model names not yet in catalog (e.g. GPT-6.4-Preview, Claude 6, DeepSeek-V5)
  const versionedRegex =
    /\b(gpt|claude|gemini|deepseek|hunyuan|qwen|glm|kimi|grok|llama|mistral)[\s\-_]*([a-z]*\d+(?:\.\d+)*(?:[\-\s]*(?:astra|sol|terra|luna|neon|carbon|helium|hydrogen|fable|preview|codex|pro|flash|max|mini|nano|opus|sonnet|haiku|turbo|spark|coder|air|r\d|v\d))?)\b/gi;
  let match;
  while ((match = versionedRegex.exec(query)) !== null) {
    const rawMention = match[0].trim();
    const norm = rawMention.toLowerCase().replace(/[\s_]+/g, '-');
    const alreadyPreset = allPresetModels.some(
      (m) =>
        m.id.toLowerCase() === norm ||
        m.name.toLowerCase() === rawMention.toLowerCase() ||
        m.name.toLowerCase().replace(/[\s_]+/g, '-') === norm,
    );
    if (!alreadyPreset) {
      const prefix = match[1].toLowerCase();
      const familyMap = {
        gpt: 'openai',
        claude: 'anthropic',
        gemini: 'gemini',
        deepseek: 'deepseek',
        hunyuan: 'hunyuan',
        qwen: 'qwen',
        glm: 'glm',
        kimi: 'kimi',
        grok: 'grok',
      };
      const familyId = familyMap[prefix] || 'other';
      const famObj = catalog.families.find((f) => f.id === familyId);
      if (!customModels.some((c) => c.name.toLowerCase() === rawMention.toLowerCase())) {
        customModels.push({
          name: rawMention,
          familyId,
          familyName: famObj ? famObj.name : '其他 / 自定义模型',
          platforms: [...platformSet],
          supportedReasoning: ['low', 'medium', 'high'],
          tags: ['复杂编码', '架构规划'],
          note: '通过语音/自然语言识别添加',
        });
        reasons.push(`预置目录中暂未收录「${rawMention}」，将作为自定义模型添加到 ${famObj ? famObj.name : '其他 / 自定义模型'}`);
      }
    }
  }

  const collapseOtherFamilies = /只有|只用|其他都没有|别的没有|其余没有|其他不用看/.test(query);

  const previewModels = [
    ...[...enableSet].map((id) => {
      const found = allPresetModels.find((m) => m.id === id);
      return {
        id,
        name: found ? found.name : id,
        familyName: found ? found.familyName : '',
        isCustom: false,
      };
    }),
    ...customModels.map((c) => ({
      id: '',
      name: c.name,
      familyName: c.familyName,
      isCustom: true,
    })),
  ];

  const matched = previewModels.length > 0;
  const suggestedPromptForAi = `请使用 model-recommender 插件帮我自动识别并勾选我拥有的模型（调用 apply_model_selections 工具写入配置）。我的情况是：「${query}」`;

  return {
    matched,
    confidence: matched ? (reasons.length > 0 ? 'high' : 'medium') : 'low',
    explanation: matched
      ? reasons.join('；') || `已从你的描述中识别出 ${previewModels.length} 个模型。`
      : '未能直接从字面匹配到具体模型，你可以把下面这句话直接发给 Codex / Antigravity 对话里的 AI，让 AI 结合你的环境自动帮你选上，或点「手动填其他」录入。',
    proposed: matched
      ? {
          enableModelIds: [...enableSet],
          platforms: [...platformSet],
          customModels,
          collapseOtherFamilies,
        }
      : null,
    previewModels,
    suggestedPromptForAi,
  };
}

export function buildResolvedProfile(catalog = loadCatalog(), state = loadUserState()) {
  const owned = [];
  const externalCandidates = [];

  for (const family of catalog.families) {
    for (const series of family.series) {
      for (const model of series.models) {
        const userEntry = state.ownedModels[model.id];
        const isOwned = Boolean(userEntry?.enabled);
        if (isOwned) {
          const effectiveReasoning = state.settings.distinguishReasoning
            ? userEntry.reasoningLevels.length > 0
              ? userEntry.reasoningLevels
              : model.supportedReasoning
            : [];

          owned.push({
            id: model.id,
            name: model.name,
            familyId: family.id,
            familyName: family.name,
            seriesName: series.name,
            tier: model.tier,
            isCustom: false,
            platforms: userEntry.platforms,
            supportedReasoning: model.supportedReasoning,
            availableReasoning: effectiveReasoning,
            tags: model.tags,
            summary: model.summary,
            note: userEntry.note,
          });
        } else {
          externalCandidates.push({
            id: model.id,
            name: model.name,
            familyId: family.id,
            familyName: family.name,
            seriesName: series.name,
            tier: model.tier,
            supportedReasoning: state.settings.distinguishReasoning
              ? model.supportedReasoning
              : [],
            tags: model.tags,
            summary: model.summary,
          });
        }
      }
    }
  }

  for (const cm of state.customModels) {
    if (!cm.enabled) continue;
    const effectiveReasoning = state.settings.distinguishReasoning
      ? cm.reasoningLevels.length > 0
        ? cm.reasoningLevels
        : cm.supportedReasoning
      : [];
    owned.push({
      id: cm.id,
      name: cm.name,
      familyId: cm.familyId,
      familyName: cm.familyName,
      seriesName: cm.seriesName,
      tier: 'custom',
      isCustom: true,
      platforms: cm.platforms,
      supportedReasoning: cm.supportedReasoning,
      availableReasoning: effectiveReasoning,
      tags: cm.tags,
      summary: cm.note || '用户自定义模型',
      note: cm.note,
    });
  }

  return {
    configPath: getConfigPath(),
    updatedAt: state.updatedAt,
    settings: state.settings,
    hasOwnedModels: owned.length > 0,
    ownedCount: owned.length,
    ownedModels: owned,
    externalCandidates,
  };
}
