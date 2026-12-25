import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  loadCatalog,
  loadUserState,
  saveUserState,
  addCustomModel,
  deleteCustomModel,
  applyModelSelections,
  inferSelectionsFromNaturalLanguage,
  buildResolvedProfile,
} from '../shared/store.mjs';
import { ensureBrowserBridge, closeBrowserBridge } from '../server/browser-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-recommender-test-'));
  const tmpConfig = path.join(tmpDir, 'user-models.json');
  process.env.MODEL_RECOMMENDER_CONFIG_PATH = tmpConfig;

  try {
    console.log('1) Testing catalog & shared store persistence...');
    const catalog = loadCatalog();
    assert.equal(catalog.families.length, 9, 'Expected 9 preset families');

    const emptyProfile = buildResolvedProfile();
    assert.equal(emptyProfile.hasOwnedModels, false);
    assert.equal(emptyProfile.ownedCount, 0);

    const st = loadUserState();
    st.collapsedFamilies.anthropic = true;
    st.settings.preference = 'quality';
    st.ownedModels['gpt-6.3-astra'] = {
      enabled: true,
      platforms: ['Codex'],
      reasoningLevels: ['medium', 'high', 'xhigh'],
      note: '主力写代码',
    };
    saveUserState(st);

    const reloaded = loadUserState();
    assert.equal(reloaded.collapsedFamilies.anthropic, true);
    assert.equal(reloaded.settings.preference, 'quality');
    assert.deepEqual(reloaded.ownedModels['gpt-6.3-astra'].platforms, ['Codex']);

    const { added } = addCustomModel({
      name: 'GPT-6.4-Preview',
      familyId: 'openai',
      platforms: ['Codex', '官方 API'],
      supportedReasoning: ['low', 'medium', 'high', 'xhigh', 'ultra'],
      tags: ['架构规划', '复杂编码'],
      note: '手动添加新模型',
    });
    assert.equal(added.name, 'GPT-6.4-Preview');

    let profile = buildResolvedProfile();
    assert.equal(profile.hasOwnedModels, true);
    assert.equal(profile.ownedCount, 2);
    const customResolved = profile.ownedModels.find((m) => m.name === 'GPT-6.4-Preview');
    assert.ok(customResolved, 'Custom model GPT-6.4-Preview should be in ownedModels');
    assert.deepEqual(customResolved.availableReasoning, ['low', 'medium', 'high', 'xhigh', 'ultra']);

    // Test turning off distinguishReasoning globally
    const st2 = loadUserState();
    st2.settings.distinguishReasoning = false;
    saveUserState(st2);
    profile = buildResolvedProfile();
    assert.deepEqual(
      profile.ownedModels.find((m) => m.id === 'gpt-6.3-astra').availableReasoning,
      [],
      'Reasoning should be empty when distinguishReasoning is false',
    );

    const delRes = deleteCustomModel(added.id);
    assert.equal(delRes.removed, true);

    const inferred = inferSelectionsFromNaturalLanguage(
      '我用的是 Codex 软件里的模型，但我不知道该怎么选，只有这个，顺便加上 GPT-6.4-Preview',
    );
    assert.equal(inferred.matched, true);
    assert.ok(inferred.proposed.enableModelIds.includes('gpt-6.3-astra'));
    assert.deepEqual(inferred.proposed.platforms, ['Codex']);
    assert.equal(inferred.proposed.collapseOtherFamilies, true);
    assert.ok(inferred.proposed.customModels.some((m) => m.name === 'GPT-6.4-Preview'));

    const applied = applyModelSelections({
      ...inferred.proposed,
      replaceAll: true,
    });
    assert.ok(applied.summary.enabledIds.includes('gpt-6.3-astra'));
    assert.ok(applied.summary.addedCustomNames.includes('GPT-6.4-Preview'));
    assert.equal(applied.state.collapsedFamilies.anthropic, true);
    console.log('   OK: store persistence, collapse memory, natural-language match & AI auto-apply passed.');

    console.log('2) Testing Codex/generic browser bridge HTTP API...');
    const bridge = await ensureBrowserBridge({ openBrowser: false, idleTimeoutMs: 60000 });
    const htmlRes = await fetch(bridge.url);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.ok(htmlText.includes('我的可用模型配置'), 'UI HTML should contain title');

    const getRes = await fetch(`${bridge.url}api/state`);
    assert.equal(getRes.status, 200);
    const getJson = await getRes.json();
    assert.equal(getJson.catalog.families.length, 9);
    assert.equal(getJson.state.collapsedFamilies.anthropic, true);

    const addRes = await fetch(`${bridge.url}api/custom-models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: {
          name: 'GPT-6.4-Preview',
          familyId: 'openai',
          platforms: ['Codex'],
          supportedReasoning: ['medium', 'high', 'xhigh'],
        },
      }),
    });
    assert.equal(addRes.status, 200);
    const addJson = await addRes.json();
    assert.equal(addJson.ok, true);
    assert.equal(addJson.added.name, 'GPT-6.4-Preview');

    const pingRes = await fetch(`${bridge.url}api/ping`, { method: 'POST' });
    assert.equal(pingRes.status, 200);

    const matchRes = await fetch(`${bridge.url}api/smart-match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '我用的是 Codex 软件里的模型，但我不知道该怎么选' }),
    });
    assert.equal(matchRes.status, 200);
    const matchJson = await matchRes.json();
    assert.equal(matchJson.matched, true);
    assert.ok(matchJson.proposed.enableModelIds.includes('gpt-6.3-astra'));

    const applyHttpRes = await fetch(`${bridge.url}api/apply-selections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selections: matchJson.proposed }),
    });
    assert.equal(applyHttpRes.status, 200);
    const applyHttpJson = await applyHttpRes.json();
    assert.equal(applyHttpJson.ok, true);
    closeBrowserBridge();
    console.log('   OK: browser bridge HTML, smart-match & REST persistence passed.');

    console.log('3) Testing real MCP Server over stdio (Antigravity MCP App + tools)...');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(REPO_ROOT, 'server', 'index.mjs'), '--host=antigravity'],
      env: {
        ...process.env,
        MODEL_RECOMMENDER_CONFIG_PATH: tmpConfig,
      },
    });
    const client = new Client({ name: 'smoke-test-client', version: '1.0.0' });
    await client.connect(transport);

    const toolsRes = await client.listTools();
    const toolNames = toolsRes.tools.map((t) => t.name);
    for (const expected of [
      'open_model_settings',
      'get_model_profile',
      'list_catalog_summary',
      'apply_model_selections',
      'app_load_state',
      'app_save_state',
      'app_add_custom_model',
      'app_delete_custom_model',
      'app_smart_match',
      'app_apply_selections',
      'app_open_browser_voice',
    ]) {
      assert.ok(toolNames.includes(expected), `Missing MCP tool: ${expected}`);
    }

    const openTool = toolsRes.tools.find((t) => t.name === 'open_model_settings');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://model-recommender/settings.html');
    assert.equal(openTool._meta?.['com.google.antigravity/ui']?.entrypoints?.length, 2);

    const saveTool = toolsRes.tools.find((t) => t.name === 'app_save_state');
    assert.deepEqual(saveTool._meta?.ui?.visibility, ['app']);

    const resourcesRes = await client.listResources();
    const uiResMeta = resourcesRes.resources.find(
      (r) => r.uri === 'ui://model-recommender/settings.html',
    );
    assert.ok(uiResMeta, 'UI resource must be listed');
    assert.equal(uiResMeta.mimeType, 'text/html;profile=mcp-app');

    const uiRead = await client.readResource({ uri: 'ui://model-recommender/settings.html' });
    assert.equal(uiRead.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(uiRead.contents[0].text.length > 5000, 'Bundled UI HTML should be non-trivial');
    assert.ok(
      Buffer.byteLength(uiRead.contents[0].text, 'utf8') < 10 * 1024 * 1024,
      'Bundled UI HTML must stay under 10 MiB',
    );

    const openCall = await client.callTool({
      name: 'open_model_settings',
      arguments: { launchBrowser: false },
    });
    assert.ok(openCall.structuredContent?.catalog, 'open_model_settings should return catalog');
    assert.ok(openCall.structuredContent?.state, 'open_model_settings should return state');

    const applyToolCall = await client.callTool({
      name: 'apply_model_selections',
      arguments: {
        enableModelIds: ['gpt-6.3-astra', 'gpt-6.2-sol'],
        platforms: ['Codex'],
        collapseOtherFamilies: true,
      },
    });
    assert.ok(applyToolCall.structuredContent?.summary?.enabledIds?.includes('gpt-6.3-astra'));

    const profileCall = await client.callTool({
      name: 'get_model_profile',
      arguments: {},
    });
    assert.equal(profileCall.structuredContent?.hasOwnedModels, true);
    assert.ok(
      profileCall.structuredContent?.ownedModels.some((m) => m.name === 'GPT-6.4-Preview'),
      'MCP server should see custom model written via browser bridge (shared config!)',
    );
    assert.ok(
      profileCall.structuredContent?.ownedModels.some(
        (m) => m.id === 'gpt-6.3-astra' && m.platforms.includes('Codex'),
      ),
      'MCP server should see models enabled by apply_model_selections',
    );

    await client.close();
    console.log('   OK: MCP stdio handshake, ui:// resource, entrypoints, app-only visibility & shared state verified.');
    console.log('\nALL SMOKE TESTS PASSED!');
  } finally {
    closeBrowserBridge();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
