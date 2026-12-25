import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  RESOURCE_MIME_TYPE,
  getUiCapability,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import {
  REPO_ROOT,
  loadCatalog,
  loadUserState,
  saveUserState,
  addCustomModel,
  deleteCustomModel,
  buildResolvedProfile,
  getConfigPath,
} from '../shared/store.mjs';
import { ensureBrowserBridge, closeBrowserBridge } from './browser-bridge.mjs';

const SETTINGS_UI_URI = 'ui://model-recommender/settings.html';
const DEFAULT_UI_HTML_PATH = path.join(REPO_ROOT, 'ui', 'dist', 'settings.html');

function parseHostArg() {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--host=')) {
      return arg.slice('--host='.length).trim().toLowerCase();
    }
  }
  return 'auto';
}

const HOST_MODE = parseHostArg();

function readUiHtml() {
  const targetPath = process.env.MODEL_RECOMMENDER_UI_HTML || DEFAULT_UI_HTML_PATH;
  return fs.readFileSync(targetPath, 'utf8');
}

const server = new McpServer({
  name: 'model-recommender',
  version: '1.0.0',
});

// 1. Interactive MCP App UI Resource
registerAppResource(
  server,
  '模型选择配置面板',
  SETTINGS_UI_URI,
  {
    description: '按模型家族折叠勾选已拥有模型、入口标签、推理强度档位与自定义模型',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: SETTINGS_UI_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: readUiHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }),
);

// 2. Open interactive settings panel (Antigravity native MCP App + Codex browser fallback)
registerAppTool(
  server,
  'open_model_settings',
  {
    title: '模型配置',
    description:
      '打开“我的可用模型”可视化配置面板（支持按模型家族展开/收起、勾选已拥有模型、入口标签、推理强度开关与“其他”自定义输入）。Antigravity 原生内嵌渲染；Codex 或不支持内嵌界面的宿主自动支持在本地浏览器打开同一配置页。',
    inputSchema: {
      launchBrowser: z
        .boolean()
        .optional()
        .describe('是否同时拉起临时本地浏览器页面（Codex 端默认开启，Antigravity 端默认关闭）'),
    },
    _meta: {
      ui: {
        resourceUri: SETTINGS_UI_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: '模型配置' },
          { type: 'global', title: '模型配置' },
        ],
      },
    },
  },
  async (args = {}) => {
    const catalog = loadCatalog();
    const state = loadUserState();
    const profile = buildResolvedProfile(catalog, state);

    const clientCaps = server.server.getClientCapabilities?.();
    const uiCap = getUiCapability(clientCaps);
    const clientSupportsAppUi = Boolean(uiCap?.mimeTypes?.includes(RESOURCE_MIME_TYPE));

    const shouldLaunchBrowser =
      typeof args?.launchBrowser === 'boolean'
        ? args.launchBrowser
        : HOST_MODE === 'codex' || (HOST_MODE !== 'antigravity' && !clientSupportsAppUi);

    let browserUrl = null;
    if (shouldLaunchBrowser) {
      const bridge = await ensureBrowserBridge({ openBrowser: true });
      browserUrl = bridge.url;
    }

    const lines = [
      `已打开「我的可用模型配置」面板（当前已勾选 ${profile.ownedCount} 个模型，区分推理强度：${state.settings.distinguishReasoning ? '开启' : '关闭'}，偏好：${state.settings.preference}）。`,
      `共享配置文件：${profile.configPath}`,
    ];
    if (browserUrl) {
      lines.push(`本地浏览器配置地址：${browserUrl}（勾选后即时自动保存，双端同步）`);
    } else {
      lines.push('在面板中勾选或折叠分组会立即自动保存，Antigravity 与 Codex 双端同步。');
    }

    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: {
        catalog,
        state,
        configPath: profile.configPath,
        browserUrl,
      },
    };
  },
);

// 3. Model-facing tool: read resolved user owned models & preferences
server.registerTool(
  'get_model_profile',
  {
    title: '读取用户已拥有模型清单',
    description:
      '读取用户当前已勾选拥有的模型、入口标签、可用推理强度档位、全局“区分推理强度”开关和推荐偏好。每次做模型选择推荐前必须先调用本工具。',
    inputSchema: {
      includeExternalHints: z
        .boolean()
        .optional()
        .describe('是否附带未拥有外部模型摘要（仅用于必要时的底部可选参考提示），默认 true'),
    },
  },
  async (args = {}) => {
    const includeExternal = args?.includeExternalHints !== false;
    const profile = buildResolvedProfile();

    const responseData = {
      configPath: profile.configPath,
      updatedAt: profile.updatedAt,
      hasOwnedModels: profile.hasOwnedModels,
      ownedCount: profile.ownedCount,
      settings: profile.settings,
      ownedModels: profile.ownedModels,
      ...(includeExternal
        ? {
            externalReferencePool: profile.externalCandidates
              .filter((m) => m.tier === 'flagship' || m.tier === 'balanced')
              .slice(0, 14),
          }
        : {}),
    };

    const hint = profile.hasOwnedModels
      ? `用户已配置 ${profile.ownedCount} 个可用模型。严禁给任何任务只推荐未拥有的外部模型。`
      : '用户尚未配置任何已拥有模型（ownedCount = 0），请先调用 open_model_settings 引导用户勾选。';

    return {
      content: [
        {
          type: 'text',
          text: `${hint}\n\n${JSON.stringify(responseData, null, 2)}`,
        },
      ],
      structuredContent: responseData,
    };
  },
);

// 4. Model-facing tool: query full catalog with ownership status
server.registerTool(
  'list_catalog_summary',
  {
    title: '查询模型参考目录',
    description:
      '按家族或能力标签筛选内置模型目录，并标明哪些模型用户已拥有、哪些属于外部未拥有参考模型。',
    inputSchema: {
      familyId: z.string().optional().describe('可选家族 ID，如 openai / anthropic / gemini / deepseek'),
      tag: z.string().optional().describe('可选擅长标签，如 复杂编码 / 长上下文 / 深度推理'),
    },
  },
  async (args = {}) => {
    const profile = buildResolvedProfile();
    const familyFilter = args?.familyId?.trim().toLowerCase();
    const tagFilter = args?.tag?.trim().toLowerCase();

    const filterFn = (m) => {
      if (familyFilter && m.familyId.toLowerCase() !== familyFilter) return false;
      if (tagFilter && !(m.tags || []).some((t) => t.toLowerCase().includes(tagFilter))) {
        return false;
      }
      return true;
    };

    const data = {
      ownedMatches: profile.ownedModels.filter(filterFn),
      externalMatches: profile.externalCandidates.filter(filterFn),
    };

    return {
      content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      structuredContent: data,
    };
  },
);

// 5. App-only tools (hidden from model, called directly by the Settings UI iframe)
registerAppTool(
  server,
  'app_load_state',
  {
    title: '加载配置状态（UI 内部）',
    description: '供配置面板加载目录与用户当前状态',
    _meta: {
      ui: {
        resourceUri: SETTINGS_UI_URI,
        visibility: ['app'],
      },
    },
  },
  async () => {
    const catalog = loadCatalog();
    const state = loadUserState();
    const configPath = getConfigPath();
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { catalog, state, configPath },
    };
  },
);

registerAppTool(
  server,
  'app_save_state',
  {
    title: '保存配置状态（UI 内部）',
    description: '供配置面板实时持久化用户勾选、折叠状态与偏好设置',
    inputSchema: {
      state: z.record(z.unknown()).describe('完整用户配置对象'),
    },
    _meta: {
      ui: {
        resourceUri: SETTINGS_UI_URI,
        visibility: ['app'],
      },
    },
  },
  async ({ state }) => {
    const saved = saveUserState(state);
    const configPath = getConfigPath();
    return {
      content: [{ type: 'text', text: 'saved' }],
      structuredContent: { state: saved, configPath },
    };
  },
);

registerAppTool(
  server,
  'app_add_custom_model',
  {
    title: '新增自定义模型（UI 内部）',
    description: '供配置面板添加其他/自定义模型并持久化',
    inputSchema: {
      model: z.record(z.unknown()).describe('自定义模型输入字段'),
    },
    _meta: {
      ui: {
        resourceUri: SETTINGS_UI_URI,
        visibility: ['app'],
      },
    },
  },
  async ({ model }) => {
    const { state, added } = addCustomModel(model);
    const configPath = getConfigPath();
    return {
      content: [{ type: 'text', text: `added ${added.id}` }],
      structuredContent: { state, added, configPath },
    };
  },
);

registerAppTool(
  server,
  'app_delete_custom_model',
  {
    title: '删除自定义模型（UI 内部）',
    description: '供配置面板删除自定义模型并持久化',
    inputSchema: {
      modelId: z.string().min(1).describe('自定义模型 ID'),
    },
    _meta: {
      ui: {
        resourceUri: SETTINGS_UI_URI,
        visibility: ['app'],
      },
    },
  },
  async ({ modelId }) => {
    const { state, removed } = deleteCustomModel(modelId);
    const configPath = getConfigPath();
    return {
      content: [{ type: 'text', text: removed ? 'deleted' : 'not_found' }],
      structuredContent: { state, removed, configPath },
    };
  },
);

process.on('SIGINT', () => {
  closeBrowserBridge();
  process.exit(0);
});

process.on('SIGTERM', () => {
  closeBrowserBridge();
  process.exit(0);
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[model-recommender] fatal error:', err);
  process.exit(1);
});
