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
