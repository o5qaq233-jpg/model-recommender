import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const REASONING_OPTIONS = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'xHigh' },
  { id: 'max', label: 'Max' },
  { id: 'ultra', label: 'Ultra' },
  { id: 'persistent', label: 'Persistent' },
];

const TIER_LABELS = {
  flagship: '旗舰',
  balanced: '均衡',
  fast: '极速',
  custom: '自定义',
};

let catalog = null;
let state = null;
let configPath = '';
let transportMode = 'browser'; // 'mcp' | 'browser'
let mcpApp = null;
let canMessageHost = false;
let searchQuery = '';
let ownedOnly = false;
let saveTimer = null;
let syncPollTimer = null;
let recognition = null;
let isRecording = false;
let lastSmartMatch = null;
let modalSelectedPlatforms = new Set();
let modalSelectedReasoning = new Set();
let modalSelectedTags = new Set();

const $ = (id) => document.getElementById(id);

function setStatus(text, kind = 'idle') {
  const el = $('save-status');
  el.textContent = text;
  el.dataset.state = kind;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function getOwnedCount() {
  if (!state) return 0;
  let count = 0;
  for (const entry of Object.values(state.ownedModels || {})) {
    if (entry?.enabled) count += 1;
  }
  for (const cm of state.customModels || []) {
    if (cm.enabled !== false) count += 1;
  }
  return count;
}

function ensureOwnedEntry(modelId) {
  if (!state.ownedModels[modelId]) {
    state.ownedModels[modelId] = {
      enabled: false,
      platforms: [],
      reasoningLevels: [],
      note: '',
    };
  }
  return state.ownedModels[modelId];
}

async function persistStateNow() {
  if (!state) return;
  setStatus('保存中...', 'idle');
  try {
    let payload;
    if (transportMode === 'mcp' && mcpApp) {
      const res = await mcpApp.callServerTool({
        name: 'app_save_state',
        arguments: { state },
      });
      payload = res?.structuredContent;
    } else {
      const res = await fetch('/api/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      payload = await res.json();
    }
    if (payload?.state) {
      state = payload.state;
    }
    if (payload?.configPath) {
      configPath = payload.configPath;
    }
    const cnt = getOwnedCount();
    $('owned-count').textContent = String(cnt);
    setStatus(`已保存 · 已选 ${cnt} 个`, 'saved');
  } catch (err) {
    console.error('Save failed:', err);
    setStatus('保存失败，请重试', 'error');
  }
}

function scheduleSave(immediate = false) {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (immediate) {
    void persistStateNow();
  } else {
    setStatus('保存中...', 'idle');
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void persistStateNow();
    }, 240);
  }
}

function buildDisplayFamilies() {
  const familyMap = new Map();
  const ordered = [];

  for (const fam of catalog.families) {
    const copy = {
      id: fam.id,
      name: fam.name,
      badge: fam.badge || '',
      series: fam.series.map((s) => ({
        id: s.id,
        name: s.name,
        models: s.models.map((m) => ({ ...m, isCustom: false })),
      })),
    };
    familyMap.set(fam.id, copy);
    ordered.push(copy);
  }

  for (const cm of state.customModels || []) {
    let target = familyMap.get(cm.familyId);
    if (!target) {
      target = {
        id: cm.familyId,
        name: cm.familyName || (cm.familyId === 'other' ? '其他 / 自定义模型' : cm.familyId),
        badge: '自定义',
        series: [],
      };
      familyMap.set(cm.familyId, target);
      ordered.push(target);
    }
    let customSeries = target.series.find((s) => s.id === `${target.id}-custom`);
    if (!customSeries) {
      customSeries = {
        id: `${target.id}-custom`,
        name: cm.seriesName || '自定义模型',
        models: [],
      };
      target.series.push(customSeries);
    }
    customSeries.models.push({
      id: cm.id,
      name: cm.name,
      tier: 'custom',
      supportedReasoning: cm.supportedReasoning || [],
      tags: cm.tags || [],
      summary: cm.note || '用户自定义添加的模型',
      isCustom: true,
      customRef: cm,
    });
  }

  return ordered;
}

function matchesSearch(family, series, model, q) {
  if (!q) return true;
  const hay = [
    family.name,
    family.badge,
    series.name,
    model.name,
    model.id,
    model.summary,
    ...(model.tags || []),
  ]
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

function renderHeaderControls() {
  $('toggle-reasoning').checked = Boolean(state.settings.distinguishReasoning);
  $('owned-count').textContent = String(getOwnedCount());
  $('config-path').textContent = configPath ? `共享配置：${configPath}` : '';
  $('mode-badge').textContent =
    transportMode === 'mcp' ? 'MCP App 原生模式' : '本地浏览器同步模式（Codex / 通用）';

  const modeHint = $('ai-mode-hint');
  const localPreviewBtn = $('btn-ai-local-preview');
  if (transportMode === 'mcp' && canMessageHost) {
    modeHint.textContent = '已连接当前对话 AI · 说完直接让 AI 自动勾选';
    localPreviewBtn.hidden = false;
  } else {
    modeHint.textContent = '本地智能识别一键勾选 · 也可在 Codex/Antigravity 对话中直接让 AI 选';
    localPreviewBtn.hidden = true;
  }

  for (const btn of $('pref-segmented').querySelectorAll('.seg-btn')) {
    btn.classList.toggle('active', btn.dataset.pref === state.settings.preference);
  }
}

function renderModelRow(model) {
  const isCustom = Boolean(model.isCustom);
  const entry = isCustom
    ? {
        enabled: model.customRef.enabled !== false,
        platforms: model.customRef.platforms || [],
        reasoningLevels: model.customRef.reasoningLevels || [],
        note: model.customRef.note || '',
      }
    : ensureOwnedEntry(model.id);

  const owned = Boolean(entry.enabled);
  const showReasoning =
    Boolean(state.settings.distinguishReasoning) &&
    Array.isArray(model.supportedReasoning) &&
    model.supportedReasoning.length > 0;

  const platformHtml = (catalog.platformPresets || [])
    .map((p) => {
      const active = entry.platforms.includes(p);
      return `<button type="button" class="pill-btn ${active ? 'active' : ''}" data-action="toggle-platform" data-model-id="${escapeHtml(model.id)}" data-custom="${isCustom}" data-value="${escapeHtml(p)}">${escapeHtml(p)}</button>`;
    })
    .join('');

  const reasoningHtml = showReasoning
    ? `
      <div class="detail-row">
        <span class="detail-label">可用推理档位</span>
        ${model.supportedReasoning
          .map((lvl) => {
            const active = entry.reasoningLevels.includes(lvl);
            const label = REASONING_OPTIONS.find((r) => r.id === lvl)?.label || lvl;
            return `<button type="button" class="pill-btn ${active ? 'active' : ''}" data-action="toggle-reasoning-level" data-model-id="${escapeHtml(model.id)}" data-custom="${isCustom}" data-value="${escapeHtml(lvl)}">${escapeHtml(label)}</button>`;
          })
          .join('')}
        <span class="detail-hint">不单独选 = 默认全档位可用</span>
      </div>
    `
    : '';

  const detailHtml = owned
    ? `
      <div class="model-details">
        <div class="detail-row">
          <span class="detail-label">使用入口（可选）</span>
          ${platformHtml}
        </div>
        ${reasoningHtml}
        <div class="detail-row">
          <span class="detail-label">备注（可选）</span>
          <input type="text" class="note-input" data-action="edit-note" data-model-id="${escapeHtml(model.id)}" data-custom="${isCustom}" value="${escapeHtml(entry.note)}" placeholder="如：额度紧、公司订阅、仅写代码用..." maxlength="240" />
        </div>
      </div>
    `
    : '';

  const tagsHtml = (model.tags || [])
    .slice(0, 6)
    .map((t) => `<span class="mini-tag">${escapeHtml(t)}</span>`)
    .join('');

  const deleteBtn = isCustom
    ? `<button type="button" class="btn-danger-text" data-action="delete-custom" data-model-id="${escapeHtml(model.id)}">删除</button>`
    : '';

  return `
    <div class="model-row ${owned ? 'is-owned' : ''}" data-model-card="${escapeHtml(model.id)}">
      <div class="model-main">
        <label class="model-check">
          <input type="checkbox" data-action="toggle-model" data-model-id="${escapeHtml(model.id)}" data-custom="${isCustom}" ${owned ? 'checked' : ''} />
          <div class="model-info">
            <div class="model-name-line">
              <span class="model-name">${escapeHtml(model.name)}</span>
              <span class="tier-tag tier-${escapeHtml(model.tier)}">${escapeHtml(TIER_LABELS[model.tier] || model.tier)}</span>
            </div>
            ${model.summary ? `<p class="model-summary">${escapeHtml(model.summary)}</p>` : ''}
            ${tagsHtml ? `<div class="model-tags">${tagsHtml}</div>` : ''}
          </div>
        </label>
        ${deleteBtn}
      </div>
      ${detailHtml}
    </div>
  `;
}

function renderFamilies() {
  const container = $('family-list');
  if (!catalog || !state) return;

  renderHeaderControls();

  const q = searchQuery.trim().toLowerCase();
  const families = buildDisplayFamilies();
  const blocks = [];

  for (const fam of families) {
    let totalInFamily = 0;
    let ownedInFamily = 0;
    const filteredSeries = [];

    for (const s of fam.series) {
      const visibleModels = [];
      for (const m of s.models) {
        totalInFamily += 1;
        const isOwned = m.isCustom
          ? m.customRef.enabled !== false
          : Boolean(state.ownedModels[m.id]?.enabled);
        if (isOwned) ownedInFamily += 1;

        if (ownedOnly && !isOwned) continue;
        if (!matchesSearch(fam, s, m, q)) continue;
        visibleModels.push(m);
      }
      if (visibleModels.length > 0) {
        filteredSeries.push({ ...s, models: visibleModels });
      }
    }

    if ((q || ownedOnly) && filteredSeries.length === 0) {
      continue;
    }

    // When searching, temporarily force expand matching families without mutating persisted collapse state
    const isCollapsed = q ? false : Boolean(state.collapsedFamilies[fam.id]);

    const seriesHtml = filteredSeries
      .map(
        (s) => `
          <div class="series-block">
            <h3 class="series-title">${escapeHtml(s.name)}</h3>
            ${s.models.map((m) => renderModelRow(m)).join('')}
          </div>
        `,
      )
      .join('');

    blocks.push(`
      <section class="family-card ${isCollapsed ? 'is-collapsed' : ''}" data-family-id="${escapeHtml(fam.id)}">
        <div class="family-header" data-action="toggle-family" data-family-id="${escapeHtml(fam.id)}">
          <div class="family-left">
            <span class="chevron" aria-hidden="true">
              <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                <path d="M5.5 3.2L11.2 8l-5.7 4.8V3.2z"/>
              </svg>
            </span>
            <h2 class="family-title">${escapeHtml(fam.name)}</h2>
            ${fam.badge ? `<span class="family-badge">${escapeHtml(fam.badge)}</span>` : ''}
          </div>
          <div class="family-right">
            <span class="count-pill ${ownedInFamily > 0 ? 'has-owned' : ''}">已选 ${ownedInFamily} / ${totalInFamily}</span>
            <button type="button" class="btn btn-ghost btn-sm" data-action="open-add-for-family" data-family-id="${escapeHtml(fam.id)}">+ 添加</button>
            ${
              ownedInFamily > 0
                ? `<button type="button" class="btn btn-ghost btn-sm" data-action="clear-family" data-family-id="${escapeHtml(fam.id)}">清空</button>`
                : ''
            }
          </div>
        </div>
        <div class="family-body">
          ${seriesHtml || '<div class="empty-box">该分组暂无模型</div>'}
        </div>
      </section>
    `);
  }

  if (blocks.length === 0) {
    container.innerHTML = `
      <div class="empty-box">
        ${
          ownedOnly
            ? '当前还没有勾选任何模型。取消“仅看已拥有”或点击右上角“+ 其他 / 自定义模型”开始配置。'
            : `没有找到匹配“${escapeHtml(searchQuery)}”的模型。你可以点右上角“+ 其他 / 自定义模型”手动添加。`
        }
      </div>
    `;
  } else {
    container.innerHTML = blocks.join('');
  }
}

function getTargetRecord(modelId, isCustom) {
  if (isCustom) {
    return (state.customModels || []).find((m) => m.id === modelId);
  }
  return ensureOwnedEntry(modelId);
}

function openCustomModal(preselectedFamilyId = 'other', prefillName = '') {
  const select = $('cm-family');
  const options = [
    ...catalog.families.map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name)}</option>`),
    `<option value="other">其他 / 自定义模型</option>`,
    `<option value="__new__">+ 新建分组名称...</option>`,
  ];
  select.innerHTML = options.join('');
  select.value = catalog.families.some((f) => f.id === preselectedFamilyId)
    ? preselectedFamilyId
    : 'other';

  $('cm-name').value = prefillName || '';
  $('cm-note').value = '';
  $('cm-custom-family').value = '';
  $('cm-custom-family-wrap').hidden = true;

  modalSelectedPlatforms = new Set();
  modalSelectedReasoning = new Set();
  modalSelectedTags = new Set();

  renderModalChips();
  $('modal-backdrop').hidden = false;
  $('cm-name').focus();
}

function closeCustomModal() {
  $('modal-backdrop').hidden = true;
}

function renderModalChips() {
  $('cm-platforms').innerHTML = (catalog.platformPresets || [])
    .map(
      (p) =>
        `<button type="button" class="pill-btn ${modalSelectedPlatforms.has(p) ? 'active' : ''}" data-modal-chip="platform" data-value="${escapeHtml(p)}">${escapeHtml(p)}</button>`,
    )
    .join('');

  $('cm-reasoning').innerHTML = REASONING_OPTIONS.map(
    (r) =>
      `<button type="button" class="pill-btn ${modalSelectedReasoning.has(r.id) ? 'active' : ''}" data-modal-chip="reasoning" data-value="${escapeHtml(r.id)}">${escapeHtml(r.label)}</button>`,
  ).join('');

  $('cm-tags').innerHTML = (catalog.capabilityTagPresets || [])
    .map(
      (t) =>
        `<button type="button" class="pill-btn ${modalSelectedTags.has(t) ? 'active' : ''}" data-modal-chip="tag" data-value="${escapeHtml(t)}">${escapeHtml(t)}</button>`,
    )
    .join('');
}

async function submitCustomModel(e) {
  e.preventDefault();
  const name = $('cm-name').value.trim();
  if (!name) return;

  let familyId = $('cm-family').value;
  let familyName = '';
  if (familyId === '__new__') {
    const customFam = $('cm-custom-family').value.trim();
    if (!customFam) {
      $('cm-custom-family').focus();
      return;
    }
    familyId = `custom-fam-${customFam.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')}`;
    familyName = customFam;
  } else if (familyId === 'other') {
    familyName = '其他 / 自定义模型';
  } else {
    familyName = catalog.families.find((f) => f.id === familyId)?.name || familyId;
  }

  const modelInput = {
    name,
    familyId,
    familyName,
    platforms: [...modalSelectedPlatforms],
    supportedReasoning: [...modalSelectedReasoning],
    reasoningLevels: [...modalSelectedReasoning],
    tags: [...modalSelectedTags],
    note: $('cm-note').value.trim(),
    enabled: true,
  };

  setStatus('正在添加...', 'idle');
  try {
    let payload;
    if (transportMode === 'mcp' && mcpApp) {
      const res = await mcpApp.callServerTool({
        name: 'app_add_custom_model',
        arguments: { model: modelInput },
      });
      payload = res?.structuredContent;
    } else {
      const res = await fetch('/api/custom-models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelInput }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      payload = await res.json();
    }
    if (payload?.state) {
      state = payload.state;
    }
    closeCustomModal();
    renderFamilies();
    setStatus(`已添加 · 已选 ${getOwnedCount()} 个`, 'saved');
  } catch (err) {
    console.error(err);
    setStatus('添加失败', 'error');
  }
}

async function removeCustomModel(modelId) {
  setStatus('删除中...', 'idle');
  try {
    let payload;
    if (transportMode === 'mcp' && mcpApp) {
      const res = await mcpApp.callServerTool({
        name: 'app_delete_custom_model',
        arguments: { modelId },
      });
      payload = res?.structuredContent;
    } else {
      const res = await fetch(`/api/custom-models/${encodeURIComponent(modelId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      payload = await res.json();
    }
    if (payload?.state) {
      state = payload.state;
    }
    renderFamilies();
    setStatus(`已保存 · 已选 ${getOwnedCount()} 个`, 'saved');
  } catch (err) {
    console.error(err);
    setStatus('删除失败', 'error');
  }
}

async function reloadStateFromServer(silent = false) {
  try {
    let payload;
    if (transportMode === 'mcp' && mcpApp) {
      const res = await mcpApp.callServerTool({
        name: 'app_load_state',
        arguments: {},
      });
      payload = res?.structuredContent;
    } else {
      const res = await fetch('/api/state');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      payload = await res.json();
    }
    if (payload) {
      hydrate(payload);
      if (!silent) {
        setStatus(`已刷新 · 已选 ${getOwnedCount()} 个`, 'saved');
      }
    }
  } catch (err) {
    if (!silent) {
      console.error('Reload failed:', err);
      setStatus('刷新失败', 'error');
    }
  }
}

function showAiFeedback(html) {
  const box = $('ai-feedback');
  box.innerHTML = html;
  box.hidden = false;
}

function hideAiFeedback() {
  const box = $('ai-feedback');
  box.hidden = true;
  box.innerHTML = '';
}

function startShortSyncPolling() {
  if (syncPollTimer) clearInterval(syncPollTimer);
  let ticks = 0;
  syncPollTimer = setInterval(() => {
    ticks += 1;
    void reloadStateFromServer(true);
    if (ticks >= 8) {
      clearInterval(syncPollTimer);
      syncPollTimer = null;
    }
  }, 2500);
}

async function runLocalSmartMatch(query) {
  setStatus('正在识别...', 'idle');
  try {
    let result;
    if (transportMode === 'mcp' && mcpApp) {
      const res = await mcpApp.callServerTool({
        name: 'app_smart_match',
        arguments: { query },
      });
      result = res?.structuredContent;
    } else {
      const res = await fetch('/api/smart-match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      result = await res.json();
    }
    lastSmartMatch = result;
    setStatus(`已同步 · 已选 ${getOwnedCount()} 个`, 'saved');

    if (!result) return;
    const chipsHtml = (result.previewModels || [])
      .map(
        (m) =>
          `<span class="ai-preview-chip">${escapeHtml(m.familyName ? `${m.familyName} · ` : '')}${escapeHtml(m.name)}${m.isCustom ? '（自定义）' : ''}</span>`,
      )
      .join('');
    const platformHint =
      result.proposed?.platforms?.length > 0
        ? `（自动打入口标签：${escapeHtml(result.proposed.platforms.join('、'))}）`
        : '';

    showAiFeedback(`
      <p class="ai-feedback-text">${escapeHtml(result.explanation)}${platformHint}</p>
      ${chipsHtml ? `<div class="ai-preview-chips">${chipsHtml}</div>` : ''}
      <div class="ai-feedback-actions">
        ${
          result.matched
            ? '<button type="button" class="btn btn-primary btn-sm" data-ai-action="apply-preview">一键自动勾选这些模型</button>'
            : ''
        }
        ${
          result.suggestedPromptForAi
            ? '<button type="button" class="btn btn-ghost btn-sm" data-ai-action="copy-prompt">复制发给对话 AI</button>'
            : ''
        }
        <button type="button" class="btn btn-ghost btn-sm" data-ai-action="open-manual">转为手动填「其他」</button>
        <button type="button" class="btn btn-ghost btn-sm" data-ai-action="dismiss">收起</button>
      </div>
    `);
  } catch (err) {
    console.error('Smart match failed:', err);
    setStatus('识别失败', 'error');
  }
}

async function applyPreviewSelections() {
  if (!lastSmartMatch?.proposed) return;
  setStatus('正在自动勾选...', 'idle');
  try {
    let payload;
    if (transportMode === 'mcp' && mcpApp) {
      const res = await mcpApp.callServerTool({
        name: 'app_apply_selections',
        arguments: { selections: lastSmartMatch.proposed },
      });
      payload = res?.structuredContent;
    } else {
      const res = await fetch('/api/apply-selections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selections: lastSmartMatch.proposed }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      payload = await res.json();
    }
    if (payload?.state) {
      state = payload.state;
    }
    renderFamilies();
    $('ai-query-input').value = '';
    setStatus(`已自动勾选 · 共 ${getOwnedCount()} 个`, 'saved');
    showAiFeedback(`
      <p class="ai-feedback-text">已自动帮你勾选完成并写入双端共享配置！你可以直接在下方列表微调入口标签或推理档位。</p>
      <div class="ai-feedback-actions">
        <button type="button" class="btn btn-ghost btn-sm" data-ai-action="dismiss">知道了</button>
      </div>
    `);
  } catch (err) {
    console.error('Apply preview failed:', err);
    setStatus('自动勾选失败', 'error');
  }
}

async function handleAiAssistSubmit() {
  const query = $('ai-query-input').value.trim();
  if (!query) {
    $('ai-query-input').focus();
    return;
  }

  // If inside an active Antigravity conversation with message capability, ask the real AI directly!
  if (transportMode === 'mcp' && mcpApp && canMessageHost) {
    try {
      const promptText = `请帮我自动识别并勾选我的可用模型（请使用 model-recommender 的 apply_model_selections 工具写入配置，并在完成后告诉我帮我勾选了哪些模型）。我的说明：「${query}」`;
      await mcpApp.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: promptText }],
      });
      showAiFeedback(`
        <p class="ai-feedback-text">已发送给当前对话里的 AI，AI 正在自动帮你识别并勾选模型（完成后本面板会自动刷新，也可点右上角「↻ 刷新」）。</p>
        <div class="ai-feedback-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-ai-action="local-fallback">改用本地快速识别</button>
          <button type="button" class="btn btn-ghost btn-sm" data-ai-action="dismiss">收起</button>
        </div>
      `);
      startShortSyncPolling();
      return;
    } catch (err) {
      console.warn('sendMessage failed, falling back to local smart match:', err);
    }
  }

  await runLocalSmartMatch(query);
}

function setVoiceUiState(recording) {
  isRecording = recording;
  const btn = $('btn-voice');
  const label = $('btn-voice-label');
  btn.classList.toggle('is-recording', recording);
  label.textContent = recording ? '停止' : '语音';
}

function showVoiceFallbackNotice(reasonText) {
  const openBrowserBtn =
    transportMode === 'mcp'
      ? '<button type="button" class="btn btn-primary btn-sm" data-ai-action="open-browser-voice">在浏览器打开（支持语音）</button>'
      : '';
  showAiFeedback(`
    <p class="ai-feedback-text">${escapeHtml(reasonText)}。你也可以直接按系统语音听写快捷键 <strong>Win + H</strong>（macOS 按听写键）往上方输入框说话，或直接打字输入。</p>
    <div class="ai-feedback-actions">
      ${openBrowserBtn}
      <button type="button" class="btn btn-ghost btn-sm" data-ai-action="dismiss">知道了</button>
    </div>
  `);
}

function toggleVoiceInput() {
  if (isRecording && recognition) {
    try {
      recognition.stop();
    } catch {
      // ignore
    }
    setVoiceUiState(false);
    return;
  }

  const SpeechRecognition =
    window.SpeechRecognition || window.webkitSpeechRecognition;

  if (!SpeechRecognition) {
    showVoiceFallbackNotice('当前内置视图不支持网页麦克风语音 API');
    return;
  }

  try {
    recognition = new SpeechRecognition();
    recognition.lang = 'zh-CN';
    recognition.interimResults = true;
    recognition.continuous = false;

    const baseText = $('ai-query-input').value.trim();

    recognition.onstart = () => {
      setVoiceUiState(true);
      setStatus('正在聆听语音...', 'idle');
    };

    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i += 1) {
        transcript += event.results[i][0].transcript;
      }
      $('ai-query-input').value = baseText ? `${baseText} ${transcript}`.trim() : transcript.trim();
    };

    recognition.onerror = (event) => {
      setVoiceUiState(false);
      setStatus(`已同步 · 已选 ${getOwnedCount()} 个`, 'saved');
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        showVoiceFallbackNotice('当前窗口安全沙箱限制了麦克风权限');
      } else if (event.error === 'no-speech') {
        showAiFeedback(`
          <p class="ai-feedback-text">没有检测到语音输入，请靠近麦克风后再试一次。</p>
          <div class="ai-feedback-actions"><button type="button" class="btn btn-ghost btn-sm" data-ai-action="dismiss">收起</button></div>
        `);
      } else {
        showVoiceFallbackNotice(`语音识别暂不可用（${event.error}）`);
      }
    };

    recognition.onend = () => {
      setVoiceUiState(false);
      setStatus(`已同步 · 已选 ${getOwnedCount()} 个`, 'saved');
      $('ai-query-input').focus();
    };

    recognition.start();
  } catch (err) {
    setVoiceUiState(false);
    showVoiceFallbackNotice(`无法启动语音输入（${err?.message || '权限受限'}）`);
  }
}

function bindEvents() {
  $('btn-refresh').addEventListener('click', () => {
    void reloadStateFromServer(false);
  });

  $('btn-voice').addEventListener('click', toggleVoiceInput);
  $('btn-ai-assist').addEventListener('click', () => {
    void handleAiAssistSubmit();
  });
  $('btn-ai-local-preview').addEventListener('click', () => {
    const q = $('ai-query-input').value.trim();
    if (q) void runLocalSmartMatch(q);
  });
  $('ai-query-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleAiAssistSubmit();
    }
  });

  $('ai-feedback').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-ai-action]');
    if (!btn) return;
    const action = btn.dataset.aiAction;
    if (action === 'dismiss') {
      hideAiFeedback();
    } else if (action === 'apply-preview') {
      await applyPreviewSelections();
    } else if (action === 'local-fallback') {
      const q = $('ai-query-input').value.trim();
      if (q) await runLocalSmartMatch(q);
    } else if (action === 'open-manual') {
      const typed = $('ai-query-input').value.trim();
      openCustomModal('other', typed.length <= 40 ? typed : '');
    } else if (action === 'copy-prompt') {
      const text = lastSmartMatch?.suggestedPromptForAi || $('ai-query-input').value.trim();
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = '已复制，去对话粘贴发送';
      } catch {
        window.prompt('复制以下内容发送给 Codex / Antigravity 对话中的 AI：', text);
      }
    } else if (action === 'open-browser-voice') {
      if (transportMode === 'mcp' && mcpApp) {
        try {
          const res = await mcpApp.callServerTool({
            name: 'app_open_browser_voice',
            arguments: {},
          });
          const url = res?.structuredContent?.url;
          showAiFeedback(`
            <p class="ai-feedback-text">已在系统默认浏览器打开本地配置页${url ? `（${escapeHtml(url)}）` : ''}，可直接使用语音输入，勾选后与当前面板实时共享同步。</p>
            <div class="ai-feedback-actions"><button type="button" class="btn btn-ghost btn-sm" data-ai-action="dismiss">知道了</button></div>
          `);
        } catch (err) {
          console.error(err);
        }
      }
    }
  });

  window.addEventListener('focus', () => {
    if (catalog && state) {
      void reloadStateFromServer(true);
    }
  });
  $('toggle-reasoning').addEventListener('change', (e) => {
    state.settings.distinguishReasoning = e.target.checked;
    renderFamilies();
    scheduleSave(true);
  });

  $('pref-segmented').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.settings.preference = btn.dataset.pref;
    renderFamilies();
    scheduleSave(true);
  });

  $('search-input').addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderFamilies();
  });

  $('filter-owned-only').addEventListener('change', (e) => {
    ownedOnly = e.target.checked;
    renderFamilies();
  });

  $('btn-expand-all').addEventListener('click', () => {
    for (const fam of buildDisplayFamilies()) {
      state.collapsedFamilies[fam.id] = false;
    }
    renderFamilies();
    scheduleSave(true);
  });

  $('btn-collapse-all').addEventListener('click', () => {
    for (const fam of buildDisplayFamilies()) {
      state.collapsedFamilies[fam.id] = true;
    }
    renderFamilies();
    scheduleSave(true);
  });

  $('btn-add-custom').addEventListener('click', () => {
    const typed = $('ai-query-input').value.trim();
    openCustomModal('other', typed.length > 0 && typed.length <= 40 ? typed : '');
  });
  $('modal-close').addEventListener('click', closeCustomModal);
  $('modal-cancel').addEventListener('click', closeCustomModal);
  $('modal-backdrop').addEventListener('click', (e) => {
    if (e.target === $('modal-backdrop')) closeCustomModal();
  });
  $('cm-family').addEventListener('change', (e) => {
    $('cm-custom-family-wrap').hidden = e.target.value !== '__new__';
  });

  $('custom-model-form').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-modal-chip]');
    if (!chip) return;
    const kind = chip.dataset.modalChip;
    const val = chip.dataset.value;
    const set =
      kind === 'platform'
        ? modalSelectedPlatforms
        : kind === 'reasoning'
          ? modalSelectedReasoning
          : modalSelectedTags;
    if (set.has(val)) set.delete(val);
    else set.add(val);
    renderModalChips();
  });

  $('custom-model-form').addEventListener('submit', submitCustomModel);

  const list = $('family-list');
  list.addEventListener('click', (e) => {
    const addBtn = e.target.closest('[data-action="open-add-for-family"]');
    if (addBtn) {
      e.stopPropagation();
      openCustomModal(addBtn.dataset.familyId);
      return;
    }

    const clearBtn = e.target.closest('[data-action="clear-family"]');
    if (clearBtn) {
      e.stopPropagation();
      const famId = clearBtn.dataset.familyId;
      const fam = catalog.families.find((f) => f.id === famId);
      if (fam) {
        for (const s of fam.series) {
          for (const m of s.models) {
            if (state.ownedModels[m.id]) {
              state.ownedModels[m.id].enabled = false;
            }
          }
        }
      }
      for (const cm of state.customModels || []) {
        if (cm.familyId === famId) cm.enabled = false;
      }
      renderFamilies();
      scheduleSave(true);
      return;
    }

    const header = e.target.closest('[data-action="toggle-family"]');
    if (header) {
      const famId = header.dataset.familyId;
      state.collapsedFamilies[famId] = !state.collapsedFamilies[famId];
      renderFamilies();
      scheduleSave(true);
      return;
    }

    const delBtn = e.target.closest('[data-action="delete-custom"]');
    if (delBtn) {
      void removeCustomModel(delBtn.dataset.modelId);
      return;
    }

    const platformBtn = e.target.closest('[data-action="toggle-platform"]');
    if (platformBtn) {
      const rec = getTargetRecord(
        platformBtn.dataset.modelId,
        platformBtn.dataset.custom === 'true',
      );
      if (!rec) return;
      const val = platformBtn.dataset.value;
      const idx = rec.platforms.indexOf(val);
      if (idx >= 0) rec.platforms.splice(idx, 1);
      else rec.platforms.push(val);
      renderFamilies();
      scheduleSave(true);
      return;
    }

    const reasoningBtn = e.target.closest('[data-action="toggle-reasoning-level"]');
    if (reasoningBtn) {
      const rec = getTargetRecord(
        reasoningBtn.dataset.modelId,
        reasoningBtn.dataset.custom === 'true',
      );
      if (!rec) return;
      const val = reasoningBtn.dataset.value;
      const idx = rec.reasoningLevels.indexOf(val);
      if (idx >= 0) rec.reasoningLevels.splice(idx, 1);
      else rec.reasoningLevels.push(val);
      renderFamilies();
      scheduleSave(true);
    }
  });

  list.addEventListener('change', (e) => {
    const chk = e.target.closest('[data-action="toggle-model"]');
    if (!chk) return;
    const rec = getTargetRecord(chk.dataset.modelId, chk.dataset.custom === 'true');
    if (!rec) return;
    rec.enabled = chk.checked;
    renderFamilies();
    scheduleSave(true);
  });

  list.addEventListener('input', (e) => {
    const noteInput = e.target.closest('[data-action="edit-note"]');
    if (!noteInput) return;
    const rec = getTargetRecord(
      noteInput.dataset.modelId,
      noteInput.dataset.custom === 'true',
    );
    if (!rec) return;
    rec.note = noteInput.value;
    scheduleSave(false);
  });
}

function hydrate(payload) {
  if (!payload) return;
  if (payload.catalog) catalog = payload.catalog;
  if (payload.state) state = payload.state;
  if (payload.configPath) configPath = payload.configPath;
  if (catalog && state) {
    renderFamilies();
    setStatus(`已同步 · 已选 ${getOwnedCount()} 个`, 'saved');
  }
}

async function initBrowserMode() {
  transportMode = 'browser';
  try {
    const res = await fetch('/api/state');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    hydrate(payload);
    // Keep ephemeral local server alive while tab is open
    setInterval(() => {
      fetch('/api/ping', { method: 'POST' }).catch(() => {});
    }, 20000);
  } catch (err) {
    console.error('Browser load failed:', err);
    $('family-list').innerHTML =
      '<div class="empty-box">无法连接到本地配置服务，请重新从 Codex / Antigravity 打开配置面板。</div>';
    setStatus('连接失败', 'error');
  }
}

async function initMcpMode() {
  transportMode = 'mcp';
  mcpApp = new App({ name: 'Model Recommender Settings', version: '1.0.0' }, {});

  mcpApp.ontoolresult = (result) => {
    if (result?.structuredContent) {
      hydrate(result.structuredContent);
    }
  };

  mcpApp.onhostcontextchanged = (ctx) => {
    if (ctx?.theme) {
      applyDocumentTheme(ctx.theme);
      document.documentElement.dataset.theme = ctx.theme;
    }
    if (ctx?.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
  };

  await mcpApp.connect();
  const caps = mcpApp.getHostCapabilities?.();
  canMessageHost = Boolean(caps?.message);
  const ctx = mcpApp.getHostContext();
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }

  // Fallback fetch if opened directly from entrypoint without structuredContent yet
  if (!catalog || !state) {
    const res = await mcpApp.callServerTool({
      name: 'app_load_state',
      arguments: {},
    });
    if (res?.structuredContent) {
      hydrate(res.structuredContent);
    }
  }
}

async function bootstrap() {
  bindEvents();
  const isEmbedded = window.parent && window.parent !== window;
  if (isEmbedded) {
    try {
      await initMcpMode();
      return;
    } catch (err) {
      console.warn('MCP App handshake failed, falling back to browser mode:', err);
    }
  }
  await initBrowserMode();
}

void bootstrap();
