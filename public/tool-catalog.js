import { renderToolBatch } from './tool-batch.js';

const byId = (id) => document.getElementById(id);
const catalogApi = async (path, options = {}) => {
  const response = await fetch(path, {
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `服务器返回了 HTTP ${response.status} 错误。`);
  return payload;
};

const LEGACY_FAVORITES_KEY = 'relay.tool-catalog.favorites';
const RECENTS_KEY = 'relay.tool-catalog.recents';
function readArray(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

let tools = [];
let profiles = [];
let sessions = [];
let catalogSnapshots = [];
let snapshotLoadSequence = 0;
let schemaCompareRequestSequence = 0;
let clientConfigRequestSequence = 0;
let clientConfigPreview = '';
let clientConfigLoading = false;
let selectedId = '';
let activeFilter = 'all';
let activeTag = '';
let favorites = new Set();
let favoriteEntries = [];
let legacyFavoriteMigration;
let recents = readArray(RECENTS_KEY);
let historyQuery = '';
let historyFrom = '';
let historyTo = '';
let historyToolId = '';
let historyTimer;
let historyOwnerId = '';
let globalHistoryQuery = '';
let globalHistoryFrom = '';
let globalHistoryTo = '';
let globalHistoryServerId = '';
let globalHistoryToolName = '';
let globalHistoryTimer;
const globalHistoryServers = new Map();
const globalHistoryTools = new Map();
let queuedToolPresetId = '';
const toolCallRuns = new WeakMap();
const toolSdkSnippetUpdates = new WeakMap();

function favoriteId(serverId, toolName) {
  return `${serverId}:${toolName}`;
}

function toolId(tool) {
  return tool.id || favoriteId(tool.serverId, tool.name || tool.toolName);
}

function selectedTool() {
  return tools.find((tool) => toolId(tool) === selectedId);
}

function setNotice(message, error = false) {
  const notice = byId('tool-catalog-notice');
  notice.textContent = message;
  notice.classList.toggle('error', error);
  notice.classList.toggle('hidden', !message);
}

function setActiveTab(showHistory = false, selectedTabId = showHistory ? 'call-history-tab' : 'tool-catalog-tab') {
  const showPinboard = selectedTabId === 'result-pinboard-tab';
  document.querySelectorAll('.workspace-tab[role="tab"]').forEach((tab) => {
    tab.classList.remove('active');
    tab.setAttribute('aria-selected', 'false');
  });
  const tab = byId(selectedTabId);
  tab.classList.add('active');
  tab.setAttribute('aria-selected', 'true');
  for (const id of [
    'empty-state', 'tool-view', 'catalog-view', 'recipe-view', 'workflow-view', 'tool-recipe-view',
    'artifact-gallery-view', 'openapi-view',
  ]) byId(id)?.classList.add('hidden');
  document.querySelector('.connect-panel')?.classList.add('hidden');
  byId('discovery-summary')?.classList.add('hidden');
  document.querySelector('.rail')?.classList.remove('recipes-mode', 'gallery-mode', 'workflows-mode');
  byId('tool-catalog-view').classList.remove('hidden');
  byId('tool-catalog-history-view').classList.toggle('hidden', !showHistory);
  byId('result-pinboard-view').classList.toggle('hidden', !showPinboard);
  for (const id of [
    'tool-catalog-notice', 'tool-catalog-toolbar', 'tool-catalog-tags', 'tool-catalog-result-status',
    'tool-catalog-snapshots', 'tool-catalog-schema-compare', 'tool-catalog-client-config',
  ]) {
    byId(id).classList.toggle('hidden', showHistory || showPinboard);
  }
  document.querySelector('.tool-catalog-view > .tool-catalog-heading').classList.toggle('hidden', showHistory || showPinboard);
  byId('tool-catalog-layout').classList.toggle('hidden', showHistory || showPinboard);
  byId('crumb-tool').textContent = showHistory ? '调用记录' : showPinboard ? '结果工作台' : selectedTabId === 'favorites-tab' ? '收藏工具' : '工具目录';
}

function setCatalogFilter(filter) {
  activeFilter = filter;
  byId('tool-catalog-filters').querySelectorAll('[data-filter]').forEach((button) => {
    button.classList.toggle('active', button.dataset.filter === filter);
  });
  renderList();
}

function profileOptionLabel(profile) {
  return `${profile.name} · ${profile.transport === 'http' ? 'HTTP' : 'stdio'}`;
}

function selectedProfile() {
  return profiles.find((profile) => profile.id === byId('tool-catalog-profile').value);
}

function selectedProfileIsConnected() {
  const profile = selectedProfile();
  return Boolean(profile && sessions.some((session) => session.id === profile.id));
}

function setClientConfigStatus(message, error = false) {
  const status = byId('tool-catalog-client-config-status');
  status.textContent = message;
  status.classList.toggle('error', error);
}

function renderClientConfigActions() {
  const canGenerate = selectedProfileIsConnected();
  byId('tool-catalog-client-config-format').disabled = !selectedProfile();
  byId('tool-catalog-client-config-refresh').disabled = !canGenerate || clientConfigLoading;
  byId('tool-catalog-client-config-copy').disabled = !canGenerate || clientConfigLoading || !clientConfigPreview;
  byId('tool-catalog-client-config-download').disabled = !canGenerate || clientConfigLoading || !clientConfigPreview;
}

async function loadClientConfig() {
  const requestSequence = ++clientConfigRequestSequence;
  const profile = selectedProfile();
  const format = byId('tool-catalog-client-config-format').value;
  const preview = byId('tool-catalog-client-config-preview');
  const hints = byId('tool-catalog-client-config-hints');
  clientConfigPreview = '';
  preview.textContent = '正在生成客户端配置…';
  hints.replaceChildren();

  if (!profile) {
    preview.textContent = '尚无可用配置预览。';
    clientConfigLoading = false;
    setClientConfigStatus('请先选择一个已保存的服务器配置。');
    renderClientConfigActions();
    return;
  }
  if (!selectedProfileIsConnected()) {
    preview.textContent = '连接服务器后即可生成配置。';
    clientConfigLoading = false;
    setClientConfigStatus('请先连接当前选中的服务器配置。');
    renderClientConfigActions();
    return;
  }

  clientConfigLoading = true;
  setClientConfigStatus('正在生成客户端配置…');
  renderClientConfigActions();
  try {
    const payload = await catalogApi(`/api/connections/${encodeURIComponent(profile.id)}/client-config?format=${encodeURIComponent(format)}`);
    if (requestSequence !== clientConfigRequestSequence
      || selectedProfile()?.id !== profile.id
      || byId('tool-catalog-client-config-format').value !== format) return;
    if (typeof payload.preview !== 'string') throw new Error('服务器未返回有效的 JSON 配置预览。');
    clientConfigPreview = payload.preview;
    preview.textContent = payload.preview;
    for (const message of Array.isArray(payload.hints) ? payload.hints : []) {
      const item = document.createElement('li');
      item.textContent = message;
      hints.append(item);
    }
    setClientConfigStatus('配置已生成；请查看上方提示并确认目标客户端的配置格式。');
  } catch (error) {
    if (requestSequence !== clientConfigRequestSequence) return;
    preview.textContent = '无法生成配置预览。';
    setClientConfigStatus(error instanceof Error ? error.message : '生成客户端配置失败。', true);
  } finally {
    if (requestSequence === clientConfigRequestSequence) {
      clientConfigLoading = false;
      renderClientConfigActions();
    }
  }
}

function downloadClientConfig() {
  if (!clientConfigPreview) return;
  const format = byId('tool-catalog-client-config-format').value;
  const file = new Blob([clientConfigPreview], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = `mcp-client-config-${format}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setClientConfigStatus('已下载客户端 JSON 配置。');
}

function setSnapshotStatus(message, error = false) {
  const status = byId('tool-catalog-snapshot-status');
  status.textContent = message;
  status.classList.toggle('error', error);
}

function renderSnapshotActions() {
  const profile = selectedProfile();
  const connected = selectedProfileIsConnected();
  const save = byId('tool-catalog-save-snapshot');
  const snapshotSelect = byId('tool-catalog-snapshot');
  const compare = byId('tool-catalog-compare-snapshot');
  save.disabled = !connected;
  save.title = connected ? '' : '请先选择并连接一个服务器配置。';
  snapshotSelect.disabled = !profile || catalogSnapshots.length === 0;
  compare.disabled = !connected || !snapshotSelect.value;
}

function formatSnapshotTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN', { hour12: false });
}

async function loadCatalogSnapshots(selectedSnapshotId = '') {
  const requestSequence = ++snapshotLoadSequence;
  const profile = selectedProfile();
  const profileId = profile?.id;
  const snapshotSelect = byId('tool-catalog-snapshot');
  byId('tool-catalog-diff').replaceChildren();
  if (!profile) {
    catalogSnapshots = [];
    snapshotSelect.replaceChildren(new Option('先选择服务器配置…', ''));
    setSnapshotStatus('选择服务器配置后可查看或保存该服务器的快照。');
    renderSnapshotActions();
    return;
  }

  setSnapshotStatus('正在读取已保存的工具清单快照…');
  snapshotSelect.disabled = true;
  try {
    const payload = await catalogApi(`/api/tool-catalog/snapshots?serverId=${encodeURIComponent(profile.id)}`);
    if (requestSequence !== snapshotLoadSequence || selectedProfile()?.id !== profileId) return;
    catalogSnapshots = Array.isArray(payload.snapshots) ? payload.snapshots : [];
    snapshotSelect.replaceChildren(new Option(
      catalogSnapshots.length ? '选择升级前的快照…' : '暂无已保存的快照',
      '',
    ));
    for (const snapshot of catalogSnapshots) {
      const label = `${formatSnapshotTime(snapshot.createdAt)} · ${snapshot.tools?.length ?? 0} 个工具`;
      snapshotSelect.append(new Option(label, snapshot.id));
    }
    if (catalogSnapshots.some((snapshot) => snapshot.id === selectedSnapshotId)) {
      snapshotSelect.value = selectedSnapshotId;
    }
    if (catalogSnapshots.length) {
      setSnapshotStatus(`已保存 ${catalogSnapshots.length} 个快照。连接此服务器后，选择旧快照即可查看差异。`);
    } else {
      setSnapshotStatus('尚无快照；连接服务器后点击“保存当前快照”记录升级前的工具清单。');
    }
  } catch (error) {
    if (requestSequence !== snapshotLoadSequence || selectedProfile()?.id !== profileId) return;
    catalogSnapshots = [];
    snapshotSelect.replaceChildren(new Option('无法读取快照', ''));
    setSnapshotStatus(`读取快照失败：${error instanceof Error ? error.message : '未知错误'}`, true);
  }
  renderSnapshotActions();
}

function makeDiffSection(title, className, entries, renderEntry) {
  if (!entries.length) return null;
  const section = document.createElement('section');
  section.className = `tool-catalog-diff-section ${className}`;
  const heading = document.createElement('h4');
  heading.textContent = `${title}（${entries.length}）`;
  section.append(heading);
  const list = document.createElement('div');
  list.className = 'tool-catalog-diff-list';
  entries.forEach((entry) => list.append(renderEntry(entry)));
  section.append(list);
  return section;
}

function renderToolDiffEntry(tool, kind) {
  const item = document.createElement('article');
  item.className = 'tool-catalog-diff-item tool-catalog-diff-tool';
  const name = document.createElement('strong');
  name.textContent = tool.name || '未命名工具';
  const badge = document.createElement('span');
  badge.className = `tool-catalog-diff-kind ${kind}`;
  badge.textContent = kind === 'added' ? '新增' : '已移除';
  item.append(name, badge);
  if (tool.description) {
    const description = document.createElement('p');
    description.textContent = tool.description;
    item.append(description);
  }
  return item;
}

function parameterValueText(value) {
  if (!value) return '不存在';
  return `${value.type || '未说明类型'} · ${value.required ? '必填' : '选填'}`;
}

function renderParameterDiffEntry(change) {
  const item = document.createElement('article');
  item.className = 'tool-catalog-diff-item tool-catalog-diff-parameter';
  const top = document.createElement('div');
  top.className = 'tool-catalog-diff-item-heading';
  const name = document.createElement('strong');
  name.textContent = `${change.toolName || '未命名工具'} · ${change.name || '未命名参数'}`;
  const badge = document.createElement('span');
  badge.className = `tool-catalog-diff-kind ${change.kind}`;
  badge.textContent = change.kind === 'added' ? '新增参数' : change.kind === 'removed' ? '已移除参数' : '参数变化';
  top.append(name, badge);
  item.append(top);
  const values = document.createElement('div');
  values.className = 'tool-catalog-diff-values';
  for (const [label, value] of [['旧值', change.before], ['新值', change.after]]) {
    const row = document.createElement('p');
    const key = document.createElement('span');
    key.textContent = label;
    const text = document.createElement('code');
    text.textContent = parameterValueText(value);
    row.append(key, text);
    values.append(row);
  }
  item.append(values);
  return item;
}

function renderCatalogDiff(payload) {
  const container = byId('tool-catalog-diff');
  container.replaceChildren();
  const diff = payload.diff || {};
  const addedTools = Array.isArray(diff.addedTools) ? diff.addedTools : [];
  const removedTools = Array.isArray(diff.removedTools) ? diff.removedTools : [];
  const parameterChanges = Array.isArray(diff.parameterChanges) ? diff.parameterChanges : [];
  const sections = [
    makeDiffSection('新增工具', 'added', addedTools, (tool) => renderToolDiffEntry(tool, 'added')),
    makeDiffSection('已移除工具', 'removed', removedTools, (tool) => renderToolDiffEntry(tool, 'removed')),
    makeDiffSection('参数变化', 'changed', parameterChanges, renderParameterDiffEntry),
  ].filter(Boolean);
  if (!sections.length) {
    const empty = document.createElement('p');
    empty.className = 'tool-catalog-diff-empty';
    empty.textContent = '两个版本的工具和参数没有变化。';
    container.append(empty);
    return;
  }
  const snapshot = payload.snapshot;
  if (snapshot) {
    const intro = document.createElement('p');
    intro.className = 'tool-catalog-diff-intro';
    intro.textContent = `对照快照：${snapshot.serverName || snapshot.serverId} · ${formatSnapshotTime(snapshot.createdAt)}`;
    container.append(intro);
  }
  container.append(...sections);
}

async function saveCatalogSnapshot() {
  const profile = selectedProfile();
  if (!profile || !selectedProfileIsConnected()) {
    setSnapshotStatus('请先连接要保存快照的服务器。', true);
    return;
  }
  const button = byId('tool-catalog-save-snapshot');
  button.disabled = true;
  button.textContent = '正在保存…';
  try {
    const payload = await catalogApi('/api/tool-catalog/snapshots', {
      method: 'POST',
      body: JSON.stringify({ serverId: profile.id }),
    });
    const snapshot = payload.snapshot || payload;
    await loadCatalogSnapshots(snapshot.id || '');
    setSnapshotStatus(`已保存“${snapshot.serverName || profile.name}”快照（${formatSnapshotTime(snapshot.createdAt)}）。`);
  } catch (error) {
    setSnapshotStatus(`保存快照失败：${error instanceof Error ? error.message : '未知错误'}`, true);
  } finally {
    button.textContent = '保存当前快照';
    renderSnapshotActions();
  }
}

async function compareCatalogSnapshot() {
  const snapshotId = byId('tool-catalog-snapshot').value;
  const profileId = selectedProfile()?.id;
  if (!snapshotId || !selectedProfileIsConnected()) {
    setSnapshotStatus('请选择快照，并确认对应服务器已连接。', true);
    return;
  }
  const button = byId('tool-catalog-compare-snapshot');
  button.disabled = true;
  button.textContent = '正在对照…';
  byId('tool-catalog-diff').replaceChildren();
  setSnapshotStatus('正在读取当前工具清单并与快照比较…');
  try {
    const payload = await catalogApi(`/api/tool-catalog/snapshots/${encodeURIComponent(snapshotId)}/diff`);
    if (byId('tool-catalog-snapshot').value !== snapshotId || selectedProfile()?.id !== profileId) return;
    renderCatalogDiff(payload);
    setSnapshotStatus('对照完成。比较过程只读取工具清单，没有执行工具。');
  } catch (error) {
    setSnapshotStatus(`对照失败：${error instanceof Error ? error.message : '未知错误'}`, true);
  } finally {
    button.textContent = '查看差异';
    renderSnapshotActions();
  }
}

async function exportToolCatalog() {
  const button = byId('tool-catalog-export');
  button.disabled = true;
  button.textContent = '正在导出…';
  try {
    const response = await fetch('/api/tool-catalog/markdown', { headers: { Accept: 'text/markdown' } });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `服务器返回了 HTTP ${response.status} 错误。`);
    }
    const file = await response.blob();
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'MCP工具目录.md';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice('已导出工具目录 Markdown 文件。');
  } catch (error) {
    setNotice(error instanceof Error ? error.message : '导出工具目录失败。', true);
  } finally {
    button.textContent = '导出 Markdown';
    button.disabled = tools.length === 0;
  }
}

function renderProfiles() {
  const select = byId('tool-catalog-profile');
  const selected = select.value;
  select.replaceChildren(new Option('选择已保存的配置…', ''));
  for (const profile of profiles) select.append(new Option(profileOptionLabel(profile), profile.id));
  if (profiles.some((profile) => profile.id === selected)) select.value = selected;
  else if (profiles.length === 1) select.value = profiles[0].id;
  const connectButton = byId('tool-catalog-connect-button');
  connectButton.disabled = profiles.length === 0;
  connectButton.title = profiles.length ? '' : '请先在工具浏览中保存服务器配置。';
}

function renderSessionSummary() {
  const connected = new Map(sessions.map((session) => [session.id, session]));
  const count = tools.length;
  byId('tool-catalog-count').textContent = String(count);
  byId('tool-catalog-favorite-count').textContent = String(favoriteEntries.length);
  byId('tool-catalog-export').disabled = false;
  const header = document.querySelector('.tool-catalog-heading p');
  const serverCount = sessions.length;
  const summary = serverCount
    ? `共 ${count} 个工具，分布在 ${serverCount} 个已连接服务器中。可在此搜索、查看并运行工具。`
    : '连接已保存的配置以发现其中的工具。';
  const unconnectedProfiles = profiles.filter((profile) => !connected.has(profile.id));
  header.textContent = unconnectedProfiles.length
    ? `${summary} 未连接服务（${unconnectedProfiles.length} 个）：${unconnectedProfiles.map((profile) => profile.name).join('、')}；这些服务未纳入导出。`
    : summary;
  byId('tool-catalog-profile').querySelectorAll('option').forEach((option) => {
    const profile = profiles.find((entry) => entry.id === option.value);
    if (profile) option.textContent = `${profileOptionLabel(profile)}${connected.has(profile.id) ? ' · 已连接' : ''}`;
  });
}

function connectedSessionName(sessionId) {
  return sessions.find((session) => session.id === sessionId)?.name
    || profiles.find((profile) => profile.id === sessionId)?.name
    || sessionId;
}

function renderSchemaCompareServers() {
  const leftSelect = byId('tool-catalog-schema-left');
  const rightSelect = byId('tool-catalog-schema-right');
  const currentLeft = leftSelect.value;
  const currentRight = rightSelect.value;
  const availableSessions = [...new Map(sessions
    .filter((session) => typeof session.id === 'string' && session.id)
    .map((session) => [session.id, session])).values()];

  for (const [select, placeholder] of [
    [leftSelect, '选择服务器…'],
    [rightSelect, '选择服务器…'],
  ]) {
    select.replaceChildren(new Option(placeholder, ''));
    for (const session of availableSessions) {
      select.append(new Option(connectedSessionName(session.id), session.id));
    }
  }

  if (availableSessions.some((session) => session.id === currentLeft)) leftSelect.value = currentLeft;
  if (availableSessions.some((session) => session.id === currentRight)) rightSelect.value = currentRight;
  if (!leftSelect.value && availableSessions.length) {
    const preferred = availableSessions.find((session) => session.id === selectedTool()?.serverId)
      || availableSessions[0];
    leftSelect.value = preferred.id;
  }
  if (!rightSelect.value) {
    const preferred = availableSessions.find((session) => session.id !== leftSelect.value);
    if (preferred) rightSelect.value = preferred.id;
  }
  renderSchemaCompareTools();
}

function renderSchemaCompareTools() {
  const toolSelect = byId('tool-catalog-schema-tool');
  const leftServerId = byId('tool-catalog-schema-left').value;
  const rightServerId = byId('tool-catalog-schema-right').value;
  const oldToolName = toolSelect.value;
  const names = [...new Set(tools
    .filter((tool) => (tool.serverId === leftServerId || tool.serverId === rightServerId)
      && typeof tool.name === 'string' && tool.name)
    .map((tool) => tool.name))].sort((left, right) => left.localeCompare(right));

  toolSelect.replaceChildren(new Option(names.length ? '选择工具…' : '所选服务器没有可用工具', ''));
  for (const name of names) toolSelect.append(new Option(name, name));
  const preferredName = names.includes(oldToolName)
    ? oldToolName
    : names.includes(selectedTool()?.name) ? selectedTool().name : names[0];
  if (preferredName) toolSelect.value = preferredName;
  toolSelect.disabled = names.length === 0 || !leftServerId || !rightServerId || leftServerId === rightServerId;

  if (!leftServerId || !rightServerId) {
    updateSchemaCompare('请选择两个已连接的服务器。');
  } else if (leftServerId === rightServerId) {
    updateSchemaCompare('请选择两个不同的服务器。');
  } else if (!names.length) {
    updateSchemaCompare('所选服务器当前没有可比较的工具。');
  } else {
    updateSchemaCompare();
  }
}

function setSchemaCompareStatus(message, error = false) {
  const status = byId('tool-catalog-schema-status');
  status.textContent = message;
  status.classList.toggle('error', error);
}

function updateSchemaCompare(message = '') {
  const requestSequence = ++schemaCompareRequestSequence;
  const leftServerId = byId('tool-catalog-schema-left').value;
  const rightServerId = byId('tool-catalog-schema-right').value;
  const toolName = byId('tool-catalog-schema-tool').value;
  const result = byId('tool-catalog-schema-result');
  result.replaceChildren();
  if (message) {
    setSchemaCompareStatus(message);
    return;
  }
  if (!leftServerId || !rightServerId || !toolName) {
    setSchemaCompareStatus('请选择两个服务器和一个工具以查看 Schema。');
    return;
  }
  if (leftServerId === rightServerId) {
    setSchemaCompareStatus('请选择两个不同的服务器。');
    return;
  }

  setSchemaCompareStatus('正在读取两侧服务器的工具 Schema…');
  const query = new URLSearchParams({ leftServerId, rightServerId, toolName });
  catalogApi(`/api/tool-catalog/schema-compare?${query.toString()}`)
    .then((payload) => {
      if (!isCurrentSchemaCompare(requestSequence, leftServerId, rightServerId, toolName)) return;
      renderSchemaCompareResult(payload);
      setSchemaCompareStatus('工具 Schema 已更新。');
    })
    .catch((error) => {
      if (!isCurrentSchemaCompare(requestSequence, leftServerId, rightServerId, toolName)) return;
      setSchemaCompareStatus(`比较失败：${error instanceof Error ? error.message : '未知错误'}`, true);
      const errorMessage = document.createElement('p');
      errorMessage.className = 'tool-catalog-schema-error';
      errorMessage.textContent = error instanceof Error ? error.message : '读取工具 Schema 失败。';
      result.replaceChildren(errorMessage);
    });
}

function isCurrentSchemaCompare(requestSequence, leftServerId, rightServerId, toolName) {
  return requestSequence === schemaCompareRequestSequence
    && byId('tool-catalog-schema-left').value === leftServerId
    && byId('tool-catalog-schema-right').value === rightServerId
    && byId('tool-catalog-schema-tool').value === toolName;
}

function schemaType(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return 'any';
  if (Array.isArray(schema.type)) {
    return [...new Set(schema.type.filter((type) => typeof type === 'string'))]
      .sort().join(' | ') || 'any';
  }
  if (typeof schema.type === 'string') return schema.type;
  if (Array.isArray(schema.enum)) return 'string';
  if (schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)) return 'object';
  if (schema.items && typeof schema.items === 'object') return 'array';
  return 'any';
}

function renderSchemaParameterTable(tool) {
  const table = document.createElement('table');
  table.className = 'tool-catalog-schema-parameters';
  const head = document.createElement('thead');
  const headingRow = document.createElement('tr');
  for (const label of ['参数', '类型', '必填', '说明']) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = label;
    headingRow.append(cell);
  }
  head.append(headingRow);
  const body = document.createElement('tbody');
  const schema = tool?.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : {};
  const properties = schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
    ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required)
    ? schema.required.filter((name) => typeof name === 'string') : []);
  const parameters = Object.entries(properties).sort(([left], [right]) => left.localeCompare(right));

  if (!parameters.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 4;
    cell.className = 'tool-catalog-schema-empty-cell';
    cell.textContent = tool ? '此工具没有声明输入参数。' : '此服务器没有此工具。';
    row.append(cell);
    body.append(row);
  } else {
    for (const [name, value] of parameters) {
      const parameter = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
      const row = document.createElement('tr');
      const nameCell = document.createElement('th');
      nameCell.scope = 'row';
      nameCell.textContent = name;
      row.append(nameCell);
      const typeCell = document.createElement('td');
      typeCell.textContent = schemaType(parameter);
      row.append(typeCell);
      const requiredCell = document.createElement('td');
      const badge = document.createElement('span');
      badge.className = `tool-catalog-schema-required ${required.has(name) ? 'required' : 'optional'}`;
      badge.textContent = required.has(name) ? '必填' : '选填';
      requiredCell.append(badge);
      row.append(requiredCell);
      const descriptionCell = document.createElement('td');
      descriptionCell.textContent = typeof parameter.description === 'string' && parameter.description
        ? parameter.description : '—';
      row.append(descriptionCell);
      body.append(row);
    }
  }
  table.append(head, body);
  return table;
}

function renderSchemaSide(server, tool, fallbackServerId) {
  const card = document.createElement('article');
  card.className = 'tool-catalog-schema-side';
  const header = document.createElement('header');
  const serverName = document.createElement('strong');
  serverName.textContent = server?.name || connectedSessionName(fallbackServerId);
  const presence = document.createElement('span');
  presence.className = `tool-catalog-schema-presence ${tool ? 'present' : 'missing'}`;
  presence.textContent = tool ? '工具存在' : '未找到工具';
  header.append(serverName, presence);
  card.append(header);
  if (tool) {
    const description = document.createElement('p');
    description.className = 'tool-catalog-schema-description';
    description.textContent = tool.description || '此工具未提供说明。';
    card.append(description);
  }
  card.append(renderSchemaParameterTable(tool));
  return card;
}

function schemaDiffValue(value) {
  if (!value) return '不存在';
  const values = [value.type || 'any', value.required ? '必填' : '选填'];
  if (typeof value.description === 'string' && value.description) values.push(value.description);
  return values.join(' · ');
}

function renderSchemaChange(title, before, after, kind = 'changed') {
  const item = document.createElement('article');
  item.className = 'tool-catalog-schema-change';
  const heading = document.createElement('strong');
  heading.textContent = title;
  const badge = document.createElement('span');
  badge.className = `tool-catalog-diff-kind ${kind}`;
  badge.textContent = kind === 'added' ? '新增' : kind === 'removed' ? '移除' : '已变更';
  const values = document.createElement('div');
  values.className = 'tool-catalog-schema-change-values';
  for (const [label, value] of [['左侧', before], ['右侧', after]]) {
    const entry = document.createElement('p');
    const side = document.createElement('span');
    side.textContent = label;
    const details = document.createElement('code');
    details.textContent = value;
    entry.append(side, details);
    values.append(entry);
  }
  item.append(heading, badge, values);
  return item;
}

function renderSchemaCompareResult(payload) {
  const result = byId('tool-catalog-schema-result');
  const leftServerId = byId('tool-catalog-schema-left').value;
  const rightServerId = byId('tool-catalog-schema-right').value;
  const leftTool = payload.leftTool && typeof payload.leftTool === 'object' ? payload.leftTool : null;
  const rightTool = payload.rightTool && typeof payload.rightTool === 'object' ? payload.rightTool : null;
  const stateLabels = {
    matched: '两侧均存在',
    left_only: '仅左侧存在',
    right_only: '仅右侧存在',
    not_found: '两侧均未找到',
  };
  const state = document.createElement('p');
  state.className = `tool-catalog-schema-result-state ${payload.status || ''}`;
  state.textContent = stateLabels[payload.status] || '比较完成';
  const sides = document.createElement('div');
  sides.className = 'tool-catalog-schema-sides';
  sides.append(
    renderSchemaSide(payload.leftServer, leftTool, leftServerId),
    renderSchemaSide(payload.rightServer, rightTool, rightServerId),
  );

  const comparison = document.createElement('section');
  comparison.className = 'tool-catalog-schema-diff';
  const heading = document.createElement('h4');
  heading.textContent = '参数与工具说明差异';
  comparison.append(heading);
  const diff = payload.diff && typeof payload.diff === 'object' ? payload.diff : {};
  const changes = [];
  for (const change of Array.isArray(diff.parameterChanges) ? diff.parameterChanges : []) {
    const kind = change.kind === 'added' ? 'added' : change.kind === 'removed' ? 'removed' : 'changed';
    changes.push(renderSchemaChange(
      `参数 ${change.name || ''}`,
      schemaDiffValue(change.before),
      schemaDiffValue(change.after),
      kind,
    ));
  }
  for (const change of Array.isArray(diff.toolDescriptionChanges) ? diff.toolDescriptionChanges : []) {
    changes.push(renderSchemaChange(
      '工具说明',
      typeof change.before === 'string' && change.before ? change.before : '未提供说明',
      typeof change.after === 'string' && change.after ? change.after : '未提供说明',
    ));
  }
  if (!changes.length) {
    const empty = document.createElement('p');
    empty.className = 'tool-catalog-schema-no-diff';
    empty.textContent = payload.status === 'matched'
      ? '两个服务器的参数和工具说明一致。'
      : payload.status === 'not_found' ? '两个服务器都没有提供此工具。' : '工具只存在于一侧，无法比较参数差异。';
    comparison.append(empty);
  } else {
    const list = document.createElement('div');
    list.className = 'tool-catalog-schema-changes';
    list.append(...changes);
    comparison.append(list);
  }
  result.replaceChildren(state, sides, comparison);
}

function tagsFor(tool) {
  const tags = Array.isArray(tool.tags) ? tool.tags : [];
  return [...new Set([...tags, ...(tool.capability ? [tool.capability] : [])].filter(Boolean).map(String))];
}

function renderTags() {
  const container = byId('tool-catalog-tags');
  container.replaceChildren();
  const available = [...new Set(tools.flatMap(tagsFor))].sort((a, b) => a.localeCompare(b));
  if (!available.length) return;
  const label = document.createElement('span');
  label.className = 'tool-catalog-tag-label';
  label.textContent = '标签';
  container.append(label);
  const all = document.createElement('button');
  all.type = 'button';
  all.className = `catalog-tag${activeTag ? '' : ' active'}`;
  all.textContent = '全部标签';
  all.addEventListener('click', () => { activeTag = ''; render(); });
  container.append(all);
  for (const tag of available) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `catalog-tag${activeTag === tag ? ' active' : ''}`;
    button.textContent = tag;
    button.addEventListener('click', () => { activeTag = activeTag === tag ? '' : tag; render(); });
    container.append(button);
  }
}

function catalogSearchTerms() {
  return byId('tool-catalog-search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function catalogResultConditions() {
  const conditions = [];
  const query = byId('tool-catalog-search').value.trim();
  if (query) conditions.push(`搜索“${query}”`);
  if (activeFilter === 'favorites') conditions.push('收藏');
  if (activeFilter === 'recent') conditions.push('最近');
  if (activeTag) conditions.push(`标签“${activeTag}”`);
  return conditions;
}

function updateCatalogResultStatus(matchCount, totalCount) {
  const status = byId('tool-catalog-result-status');
  const conditions = catalogResultConditions();
  const conditionText = conditions.length ? `（${conditions.join('，')}）` : '';
  if (!totalCount && !conditions.length) {
    status.textContent = '当前没有可显示的工具。连接已保存的配置以发现其中的工具。';
    return;
  }
  if (!matchCount) {
    status.textContent = `没有符合当前条件的工具${conditionText}。`;
    return;
  }
  status.textContent = `显示 ${matchCount} 个工具，共 ${totalCount} 个${conditionText}。`;
}

function visibleTools() {
  const query = catalogSearchTerms();
  return tools.filter((tool) => {
    const id = toolId(tool);
    if (activeFilter === 'favorites' && !favorites.has(id)) return false;
    if (activeFilter === 'recent' && !recents.includes(id)) return false;
    if (activeTag && !tagsFor(tool).includes(activeTag)) return false;
    const fields = (tool.inputFields || []).flatMap((field) => [field.name, field.description || '']);
    const searchable = [tool.name, tool.server, tool.capability, tool.description, ...(tool.tags || []), ...fields].join(' ').toLowerCase();
    return query.every((word) => searchable.includes(word));
  }).sort((a, b) => {
    const aRecent = recents.indexOf(toolId(a));
    const bRecent = recents.indexOf(toolId(b));
    if (activeFilter === 'recent' && aRecent !== bRecent) return aRecent - bRecent;
    return String(a.name).localeCompare(String(b.name));
  });
}

function renderList() {
  const container = byId('tool-catalog-list');
  container.replaceChildren();
  if (activeFilter === 'favorites') {
    const matchCount = renderFavoriteList(container);
    updateCatalogResultStatus(matchCount, favoriteEntries.length);
    return;
  }
  const entries = visibleTools();
  updateCatalogResultStatus(entries.length, tools.length);
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'tool-catalog-empty';
    empty.textContent = tools.length ? '没有符合这些筛选条件的工具。' : '连接已保存的配置以发现其中的工具。';
    container.append(empty);
    return;
  }
  for (const tool of entries) {
    container.append(createToolRow(tool));
  }
}

function createToolRow(tool) {
  const id = toolId(tool);
  const row = document.createElement('div');
  row.className = `tool-catalog-item${id === selectedId ? ' active' : ''}`;
  const select = document.createElement('button');
  select.type = 'button';
  select.className = 'tool-catalog-item-main';
  select.setAttribute('aria-pressed', String(id === selectedId));
  const name = document.createElement('strong');
  name.textContent = tool.name;
  const server = document.createElement('span');
  server.className = 'tool-catalog-item-server';
  server.textContent = tool.server || '已连接的服务器';
  const description = document.createElement('span');
  description.className = 'tool-catalog-item-description';
  description.textContent = tool.description || '暂无说明。';
  const parameterPreview = document.createElement('span');
  parameterPreview.className = 'tool-catalog-item-description tool-catalog-item-parameters';
  const parameters = Array.isArray(tool.inputFields) ? tool.inputFields : [];
  parameterPreview.textContent = parameters.length
    ? `参数：${parameters.map((field) => `${field.name}${field.required ? '（必填）' : '（选填）'}${field.description ? ` — ${field.description}` : ''}`).join('；')}`
    : '参数：无需输入。';
  const meta = document.createElement('span');
  meta.className = 'tool-catalog-item-tags';
  for (const tag of tagsFor(tool).slice(0, 3)) {
    const chip = document.createElement('span');
    chip.textContent = tag;
    meta.append(chip);
  }
  select.append(name, server, description, parameterPreview, meta);
  select.addEventListener('click', () => { selectedId = id; render(); });
  const favorite = document.createElement('button');
  favorite.type = 'button';
  const isFavorite = favorites.has(id);
  favorite.className = `tool-catalog-favorite${isFavorite ? ' is-favorite' : ''}`;
  favorite.setAttribute('aria-label', isFavorite ? `将工具 ${tool.name} 从收藏中移除` : `将工具 ${tool.name} 加入收藏`);
  favorite.setAttribute('aria-pressed', String(isFavorite));
  favorite.title = isFavorite ? '取消收藏' : '收藏工具';
  favorite.textContent = isFavorite ? '★' : '☆';
  favorite.addEventListener('click', () => { void toggleFavorite(tool); });
  row.append(select, favorite);
  return row;
}

function renderFavoriteList(container) {
  const query = catalogSearchTerms();
  const available = new Map(tools.map((tool) => [toolId(tool), tool]));
  const matches = favoriteEntries.filter((favorite) => {
    const id = favoriteId(favorite.serverId, favorite.toolName);
    const tool = available.get(id);
    if (activeTag && (!tool || !tagsFor(tool).includes(activeTag))) return false;
    const fields = [favorite.toolTitle, favorite.toolName, favorite.serverName, favorite.description].filter(Boolean);
    return query.every((word) => fields.join(' ').toLowerCase().includes(word));
  });
  if (!matches.length) {
    const empty = document.createElement('div');
    empty.className = 'tool-catalog-empty';
    empty.textContent = favoriteEntries.length ? '没有符合这些筛选条件的收藏工具。' : '尚未收藏工具。可在工具目录中点击星标收藏。';
    container.append(empty);
    return 0;
  }
  for (const favorite of matches) {
    const tool = available.get(favoriteId(favorite.serverId, favorite.toolName));
    if (tool) {
      container.append(createToolRow(tool));
      continue;
    }
    container.append(createUnavailableFavoriteRow(favorite));
  }
  return matches.length;
}

function createUnavailableFavoriteRow(favorite) {
  const row = document.createElement('div');
  row.className = 'tool-catalog-item tool-catalog-unavailable';
  const copy = document.createElement('div');
  copy.className = 'tool-catalog-item-main';
  const name = document.createElement('strong');
  name.textContent = favorite.toolTitle || favorite.toolName;
  const server = document.createElement('span');
  server.className = 'tool-catalog-item-server';
  server.textContent = favorite.serverName || '已保存的服务器';
  const description = document.createElement('span');
  description.className = 'tool-catalog-item-description';
  description.textContent = favorite.description || '此工具已收藏。';
  const state = document.createElement('span');
  state.className = 'tool-catalog-unavailable-state';
  const connected = sessions.some((session) => session.id === favorite.serverId);
  state.textContent = connected
    ? '服务器已连接，但未发现此工具。'
    : '服务器未连接，连接后可打开调用表单。';
  copy.append(name, server, description, state);
  row.append(copy);
  const profile = profiles.find((entry) => entry.id === favorite.serverId);
  if (profile && !connected) {
    const reconnect = document.createElement('button');
    reconnect.type = 'button';
    reconnect.className = 'workflow-button secondary tool-catalog-unavailable-connect';
    reconnect.textContent = '重新连接';
    reconnect.addEventListener('click', () => { void reconnectFavorite(favorite); });
    row.append(reconnect);
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'tool-catalog-favorite is-favorite';
  remove.setAttribute('aria-label', `将工具 ${favorite.toolName} 从收藏中移除`);
  remove.setAttribute('aria-pressed', 'true');
  remove.title = '取消收藏';
  remove.textContent = '★';
  remove.addEventListener('click', () => { void toggleFavorite(favorite); });
  row.append(remove);
  return row;
}

function humanType(schema = {}) {
  if (Array.isArray(schema.enum)) return 'choice';
  if (schema.$ref || schema.oneOf || schema.anyOf) return 'JSON';
  if (Array.isArray(schema.type)) return schema.type.filter((type) => type !== 'null').join(' or ') || 'value';
  return schema.type || (schema.properties ? 'object' : schema.items ? 'array' : 'value');
}

function fieldPath(path) {
  return path.join('.');
}

function fieldPathKey(path) {
  return JSON.stringify(path);
}

function schemaProperties(schema) {
  return schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
    ? Object.entries(schema.properties) : [];
}

function schemaRequired(schema) {
  return new Set(Array.isArray(schema.required) ? schema.required : []);
}

function humanTypeLabel(type) {
  return ({
    choice: '选项',
    string: '文本',
    number: '数字',
    integer: '整数',
    boolean: '布尔值',
    array: '数组',
    object: '对象',
    value: '值',
  })[type] || type;
}

function valueText(value) {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

function exampleValue(tool, name, schema) {
  const field = tool.inputFields?.find((entry) => entry.name === name);
  if (field && Object.hasOwn(field, 'exampleValue')) return field.exampleValue;
  const toolExamples = Array.isArray(tool.examples) ? tool.examples : [];
  for (const example of toolExamples) {
    if (example?.arguments && Object.hasOwn(example.arguments, name)) return example.arguments[name];
  }
  if (tool.examples && !Array.isArray(tool.examples) && Object.hasOwn(tool.examples, name)) return tool.examples[name];
  if (schema.example !== undefined) return schema.example;
  if (schema.examples?.length) return schema.examples[0];
  if (schema.default !== undefined) return schema.default;
  if (schema.enum?.length) return schema.enum[0];
  const type = humanType(schema);
  if (type === 'string' || type === 'choice') return '示例';
  if (type === 'number' || type === 'integer') return 1;
  if (type === 'boolean') return true;
  if (type === 'array') return [];
  if (type === 'object' || type === 'JSON') return {};
  return '示例';
}

function jsonTemplateValue(schema = {}, fallbackValue) {
  let value = fallbackValue;
  if (Object.hasOwn(schema, 'default')) value = schema.default;
  else if (Object.hasOwn(schema, 'example')) value = schema.example;
  else if (Array.isArray(schema.examples) && schema.examples.length) value = schema.examples[0];
  else if (Array.isArray(schema.enum) && schema.enum.length) value = schema.enum[0];
  const type = humanType(schema);
  if (type === 'object') {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return Object.fromEntries(schemaProperties(schema).map(([name, propertySchema]) => [name, jsonTemplateValue(propertySchema, source[name])]));
  }
  if (value !== undefined) return value;
  if (type === 'string' || type === 'choice') return '示例';
  if (type === 'number' || type === 'integer') return 1;
  if (type === 'boolean') return true;
  if (type === 'null') return null;
  if (type === 'array') return [];
  return {};
}

function jsonInputTemplate(schema = {}) {
  return jsonTemplateValue(schema, {});
}

function createInput(tool, name, schema, required, initialValue, path = [name], includeDefaults = true) {
  const heading = document.createElement('span');
  heading.className = 'tool-catalog-field-heading';
  const title = document.createElement('strong');
  title.textContent = schema.title || name;
  const state = document.createElement('span');
  state.className = required ? 'required' : 'optional';
  state.textContent = required ? '必填' : '选填';
  heading.append(title, state);
  const type = humanType(schema);
  const value = initialValue === undefined && includeDefaults ? schema.default : initialValue;
  if (type === 'object' && schemaProperties(schema).length) {
    const field = document.createElement('fieldset');
    field.className = 'tool-catalog-field tool-catalog-object-field';
    field.dataset.objectContainer = '';
    field.dataset.required = String(required);
    field.dataset.present = String(required || value !== undefined);
    field.append(heading);
    const children = document.createElement('div');
    children.className = 'tool-catalog-object-children';
    const childRequired = schemaRequired(schema);
    for (const [childName, childSchema] of schemaProperties(schema)) {
      const childValue = value && typeof value === 'object' ? value[childName] : undefined;
      children.append(createInput(tool, childName, childSchema || {}, childRequired.has(childName), childValue, [...path, childName], includeDefaults));
    }
    field.append(children);
    field.dataset.path = fieldPathKey(path);
    addFieldHelp(field, schema, tool, name);
    return field;
  }
  if (type === 'array' && schema.items && !schema.items.$ref && !schema.items.oneOf && !schema.items.anyOf) {
    const field = document.createElement('fieldset');
    field.className = 'tool-catalog-field tool-catalog-array-field';
    field.dataset.arrayContainer = '';
    field.dataset.required = String(required);
    field.dataset.present = String(required || value !== undefined);
    field.dataset.path = fieldPathKey(path);
    field.append(heading);
    const rows = document.createElement('div');
    rows.className = 'tool-catalog-array-rows';
    rows.dataset.arrayRows = '';
    rows.dataset.path = fieldPathKey(path);
    const values = Array.isArray(value) ? value : [];
    values.forEach((itemValue, index) => rows.append(createArrayRow(tool, name, schema.items, itemValue, [...path, index], includeDefaults)));
    field.append(rows);
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'tool-catalog-array-add workflow-button secondary';
    add.dataset.arrayAdd = fieldPath(path);
    add.dataset.path = fieldPathKey(path);
    add.textContent = '添加一项';
    add.addEventListener('click', () => {
      const index = rows.children.length;
      const row = createArrayRow(tool, name, schema.items, undefined, [...path, index], includeDefaults);
      markSubtreePresent(row);
      rows.append(row);
      field.dataset.present = 'true';
      updateRequiredControls(field.closest('form'));
    });
    field.append(add);
    addFieldHelp(field, schema, tool, name);
    return field;
  }

  const field = document.createElement('label');
  field.className = 'tool-catalog-field';
  field.dataset.path = fieldPathKey(path);
  let control;
  if (type === 'boolean') {
    const wrap = document.createElement('span');
    wrap.className = 'tool-catalog-checkbox';
    control = document.createElement('input');
    control.type = 'checkbox';
    control.checked = value === true;
    wrap.append(control);
    wrap.append(document.createTextNode('启用'));
    field.append(heading, wrap);
  } else if (Array.isArray(schema.enum)) {
    control = document.createElement('select');
    control.className = 'tool-catalog-control';
    if (!required && value === undefined) control.append(new Option('请选择…', ''));
    for (const value of schema.enum) control.append(new Option(String(value), String(value)));
    if (value !== undefined) control.value = String(value);
    else if (required) control.value = String(schema.enum[0]);
    field.append(heading, control);
  } else if (type === 'object' || type === 'array' || type === 'JSON') {
    control = document.createElement('textarea');
    control.className = 'tool-catalog-control tool-catalog-json-control';
    control.rows = 3;
    control.placeholder = type === 'array' ? '[]' : '{}';
    control.value = value === undefined ? '' : valueText(value);
    field.append(heading, control);
  } else {
    control = document.createElement('input');
    control.className = 'tool-catalog-control';
    control.type = type === 'number' || type === 'integer' ? 'number' : 'text';
    if (type === 'number') control.step = 'any';
    if (type === 'integer') control.step = '1';
    if (schema.minimum !== undefined) control.min = String(schema.minimum);
    if (schema.maximum !== undefined) control.max = String(schema.maximum);
    control.value = value === undefined ? '' : String(value);
    field.append(heading, control);
  }
  if (required && control.type !== 'checkbox') control.required = true;
  control.dataset.kind = type;
  control.dataset.path = fieldPathKey(path);
  control.dataset.field = fieldPath(path);
  control.dataset.required = String(required);
  control.dataset.present = String(required || initialValue !== undefined || (includeDefaults && schema.default !== undefined));
  const markEdited = () => {
    control.dataset.present = 'true';
    markAncestorsPresent(control);
    updateRequiredControls(control.form);
  };
  control.addEventListener('input', markEdited);
  control.addEventListener('change', markEdited);
  if (Array.isArray(schema.enum) && !required && value === undefined) control.value = '';
  if (required && control.type !== 'checkbox' && !control.value) control.required = true;
  addFieldHelp(field, schema, tool, name);
  return field;
}

function createArrayRow(tool, name, itemSchema, initialValue, path, includeDefaults) {
  const row = document.createElement('div');
  row.className = 'tool-catalog-array-row';
  row.dataset.arrayIndex = String(path[path.length - 1]);
  const itemName = `${name}.${path[path.length - 1]}`;
  const field = createInput(tool, itemName, itemSchema || {}, false, initialValue, path, includeDefaults);
  field.dataset.arrayItem = '';
  field.dataset.arrayItemName = name;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'tool-catalog-array-remove text-button';
  remove.dataset.arrayRemove = '';
  remove.textContent = '移除';
  remove.addEventListener('click', () => {
    const rows = row.parentElement;
    const arrayField = rows.closest('[data-array-container]');
    const form = row.closest('form');
    const parentPath = JSON.parse(rows.dataset.path);
    row.remove();
    [...rows.children].forEach((entry, index) => updateFieldPath(entry, [...parentPath, Number(entry.dataset.arrayIndex)], [...parentPath, index]));
    if (arrayField) arrayField.dataset.present = 'true';
    updateRequiredControls(form);
  });
  row.append(field, remove);
  return row;
}

function updateFieldPath(root, oldPrefix, newPrefix) {
  const update = (element, attribute) => {
    const value = element.dataset[attribute];
    if (!value) return;
    const path = attribute === 'path' ? JSON.parse(value) : value.split('.');
    if (path.length < oldPrefix.length || !oldPrefix.every((segment, index) => String(path[index]) === String(segment))) return;
    const next = [...newPrefix, ...path.slice(oldPrefix.length)];
    element.dataset[attribute] = attribute === 'path' ? JSON.stringify(next) : fieldPath(next);
  };
  for (const element of [root, ...root.querySelectorAll('[data-path], [data-field], [data-array-add]')]) {
    update(element, 'path');
    update(element, 'field');
    if (element.dataset.arrayAdd) element.dataset.arrayAdd = fieldPath(JSON.parse(element.dataset.path));
  }
  root.dataset.arrayIndex = String(newPrefix[newPrefix.length - 1]);
  const itemName = root.firstElementChild?.dataset.arrayItemName;
  const heading = root.firstElementChild?.querySelector('.tool-catalog-field-heading strong');
  if (itemName && heading) heading.textContent = `${itemName}.${newPrefix[newPrefix.length - 1]}`;
}

function addFieldHelp(field, schema, tool, name) {
  const help = document.createElement('span');
  help.className = 'tool-catalog-field-help';
  const type = humanType(schema);
  help.textContent = schema.description || `${humanTypeLabel(type)}${schema.format ? ` · ${schema.format}` : ''}`;
  field.append(help);
  const example = exampleValue(tool, name, schema);
  const sample = document.createElement('span');
  sample.className = 'tool-catalog-example-value';
  sample.textContent = `示例：${valueText(example)}`;
  field.append(sample);
  return field;
}

function renderToolCompare(tool, form) {
  const section = document.createElement('section');
  section.className = 'tool-catalog-compare';
  const heading = document.createElement('div');
  heading.className = 'tool-catalog-subheading';
  const title = document.createElement('span');
  title.className = 'section-kicker';
  title.textContent = '跨服务器对比';
  const description = document.createElement('span');
  description.textContent = '使用相同参数，在两个服务器上各执行一次此工具。';
  heading.append(title, description);

  const connectedSessions = sessions.filter((session) => typeof session.id === 'string' && session.id);
  const leftSelect = document.createElement('select');
  leftSelect.className = 'compare-select';
  leftSelect.setAttribute('aria-label', '选择第一个已连接服务器');
  const rightSelect = document.createElement('select');
  rightSelect.className = 'compare-select';
  rightSelect.setAttribute('aria-label', '选择第二个已连接服务器');
  for (const [index, select] of [leftSelect, rightSelect].entries()) {
    select.append(new Option(index === 0 ? '选择第一个服务器…' : '选择第二个服务器…', ''));
    for (const session of connectedSessions) {
      const profile = profiles.find((entry) => entry.id === session.id);
      select.append(new Option(session.name || profile?.name || session.id, session.id));
    }
  }
  const preferredLeft = connectedSessions.find((session) => session.id === tool.serverId) || connectedSessions[0];
  const preferredRight = connectedSessions.find((session) => session.id !== preferredLeft?.id);
  if (preferredLeft) leftSelect.value = preferredLeft.id;
  if (preferredRight) rightSelect.value = preferredRight.id;

  const compareButton = document.createElement('button');
  compareButton.type = 'button';
  compareButton.className = 'workflow-button';
  compareButton.textContent = '对比运行';
  const status = document.createElement('p');
  status.className = 'tool-catalog-compare-status';
  status.setAttribute('aria-live', 'polite');
  const results = document.createElement('div');
  results.className = 'compare-results hidden';
  const leftCard = createToolCompareResultCard('第一个服务器');
  const rightCard = createToolCompareResultCard('第二个服务器');
  results.append(leftCard.card, rightCard.card);

  const updateSelection = () => {
    const enoughSessions = connectedSessions.length >= 2;
    const distinctSelections = leftSelect.value && rightSelect.value && leftSelect.value !== rightSelect.value;
    compareButton.disabled = !enoughSessions || !distinctSelections;
    if (!enoughSessions) status.textContent = '至少需要两个已连接的服务器配置才能进行对比。';
    else if (!distinctSelections) status.textContent = '请选择两个不同的已连接服务器配置。';
    else status.textContent = '工具会在两个服务器上实际执行，请确认操作适合重复运行。';
  };
  leftSelect.addEventListener('change', updateSelection);
  rightSelect.addEventListener('change', updateSelection);
  compareButton.addEventListener('click', () => {
    void runToolComparison(tool, form, leftSelect, rightSelect, compareButton, status, results, leftCard, rightCard);
  });
  updateSelection();
  const controls = document.createElement('div');
  controls.className = 'compare-controls';
  controls.append(leftSelect, rightSelect, compareButton);
  section.append(heading, controls, status, results);
  return section;
}

function createToolCompareResultCard(defaultName) {
  const card = document.createElement('article');
  card.className = 'compare-result';
  const header = document.createElement('div');
  header.className = 'compare-result-header';
  const name = document.createElement('strong');
  name.textContent = defaultName;
  const actions = document.createElement('div');
  actions.className = 'tool-catalog-result-actions';
  const state = document.createElement('span');
  state.className = 'result-state';
  state.textContent = '待运行';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'compare-copy';
  copy.textContent = '复制结果';
  copy.disabled = true;
  copy.addEventListener('click', () => copyText(copy.dataset.copyValue || '', copy));
  actions.append(state, copy);
  header.append(name, actions);
  const body = document.createElement('div');
  body.className = 'compare-result-body';
  card.append(header, body);
  return { card, name, state, copy, body };
}

function renderToolCompareOutcome(card, outcome, fallbackName) {
  const response = outcome && typeof outcome === 'object' ? outcome : {};
  const hasResult = Object.hasOwn(response, 'result') && response.result !== undefined;
  const rawText = hasResult
    ? (typeof response.result === 'string' ? response.result : JSON.stringify(response.result, null, 2))
    : (response.error || '服务器未返回结果。');
  const succeeded = response.ok === true;
  card.name.textContent = response.profileName || fallbackName;
  card.state.textContent = succeeded ? '完成' : '失败';
  card.state.classList.toggle('error', !succeeded);
  card.card.classList.toggle('is-error', !succeeded);
  card.body.replaceChildren();
  if (hasResult) renderCatalogCallResult(response.result, [], card.body);
  if (response.error) {
    const error = document.createElement('p');
    error.className = 'compare-error';
    error.textContent = response.error;
    card.body.append(error);
  }
  if (!hasResult && !response.error) {
    const empty = document.createElement('p');
    empty.textContent = '服务器未返回结果。';
    card.body.append(empty);
  }
  card.copy.dataset.copyValue = rawText;
  card.copy.disabled = false;
}

function normalizeToolCompareValue(value) {
  if (Array.isArray(value)) return value.map(normalizeToolCompareValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalizeToolCompareValue(value[key])]));
  }
  return value;
}

function toolCompareResultsMatch(left, right) {
  if (left?.ok !== true || right?.ok !== true) return false;
  return JSON.stringify(normalizeToolCompareValue(left.result)) === JSON.stringify(normalizeToolCompareValue(right.result));
}

async function runToolComparison(tool, form, leftSelect, rightSelect, button, status, results, leftCard, rightCard) {
  if (!form.reportValidity()) return;
  const leftSessionId = leftSelect.value;
  const rightSessionId = rightSelect.value;
  if (!leftSessionId || !rightSessionId || leftSessionId === rightSessionId) {
    status.textContent = '请选择两个不同的已连接服务器配置。';
    return;
  }
  let args;
  try { args = readArguments(form, tool); }
  catch (error) {
    status.textContent = error instanceof Error ? error.message : '请检查工具输入。';
    return;
  }

  const sessionName = (sessionId) => sessions.find((session) => session.id === sessionId)?.name
    || profiles.find((profile) => profile.id === sessionId)?.name
    || sessionId;
  results.classList.remove('hidden');
  button.disabled = true;
  button.textContent = '正在对比…';
  status.textContent = '正在两个服务器上并行执行工具…';
  for (const [card, sessionId] of [[leftCard, leftSessionId], [rightCard, rightSessionId]]) {
    card.name.textContent = sessionName(sessionId);
    card.state.textContent = '运行中';
    card.state.classList.remove('error');
    card.card.classList.remove('is-error');
    card.copy.disabled = true;
    card.copy.dataset.copyValue = '';
    card.body.textContent = '正在等待工具结果…';
  }
  try {
    const payload = await catalogApi(`/api/playground/tools/${encodeURIComponent(tool.name)}/compare`, {
      method: 'POST',
      body: JSON.stringify({ leftSessionId, rightSessionId, arguments: args }),
    });
    renderToolCompareOutcome(leftCard, payload.left, sessionName(leftSessionId));
    renderToolCompareOutcome(rightCard, payload.right, sessionName(rightSessionId));
    if (payload.left?.ok && payload.right?.ok) {
      status.textContent = toolCompareResultsMatch(payload.left, payload.right)
        ? '对比执行完成：两侧返回结果一致。'
        : '对比执行完成：检测到两侧返回结果差异。';
    } else if (payload.left?.ok || payload.right?.ok) {
      status.textContent = '对比执行完成：一侧调用失败，另一侧已返回结果。';
    } else {
      status.textContent = '对比执行完成：两侧调用均失败。';
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : '工具对比失败。';
    const failedOutcome = (profileName) => ({ ok: false, profileName, error: `对比请求失败：${message}` });
    renderToolCompareOutcome(leftCard, failedOutcome(sessionName(leftSessionId)), sessionName(leftSessionId));
    renderToolCompareOutcome(rightCard, failedOutcome(sessionName(rightSessionId)), sessionName(rightSessionId));
    status.textContent = `对比失败：${message}`;
  } finally {
    button.textContent = '对比运行';
    button.disabled = !(leftSelect.value && rightSelect.value && leftSelect.value !== rightSelect.value && sessions.length >= 2);
  }
}

function markSubtreePresent(root) {
  for (const element of [root, ...root.querySelectorAll('[data-kind], [data-object-container], [data-array-container]')]) {
    element.dataset.present = 'true';
  }
}

function markAncestorsPresent(element) {
  let parent = element.parentElement;
  while (parent && !parent.matches('form')) {
    if (parent.matches('[data-object-container], [data-array-container]')) parent.dataset.present = 'true';
    parent = parent.parentElement;
  }
}

function updateRequiredControls(form) {
  if (!form) return;
  for (const control of form.querySelectorAll('[data-kind]')) {
    let parent = control.parentElement;
    let active = true;
    while (parent && parent !== form) {
      if (parent.matches('[data-object-container], [data-array-container]') && parent.dataset.present !== 'true') {
        active = false;
        break;
      }
      parent = parent.parentElement;
    }
    control.required = control.dataset.required === 'true' && active && control.type !== 'checkbox';
  }
}

function valueAtPath(root, path) {
  let value = root;
  for (const segment of path) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, segment)) return undefined;
    value = value[segment];
  }
  return value;
}

function schemaAtPath(rootSchema, path) {
  let schema = rootSchema || {};
  for (const segment of path) {
    schema = humanType(schema) === 'array' ? schema.items || {} : schema.properties?.[segment] || {};
  }
  return schema;
}

function setValueAtPath(root, rootSchema, path, value) {
  let current = root;
  let schema = rootSchema || {};
  for (let index = 0; index < path.length; index += 1) {
    const segment = path[index];
    const key = humanType(schema) === 'array' ? Number(segment) : segment;
    if (index === path.length - 1) {
      current[key] = value;
      return;
    }
    schema = humanType(schema) === 'array' ? schema.items || {} : schema.properties?.[segment] || {};
    if (current[key] === undefined || current[key] === null || typeof current[key] !== 'object') {
      current[key] = humanType(schema) === 'array' ? [] : {};
    }
    current = current[key];
  }
}

function readArguments(form, tool) {
  const args = {};
  const rootSchema = tool.inputSchema || {};
  for (const container of form.querySelectorAll('[data-object-container], [data-array-container]')) {
    if (container.dataset.present !== 'true' && container.dataset.required !== 'true') continue;
    const path = JSON.parse(container.dataset.path);
    setValueAtPath(args, rootSchema, path, container.matches('[data-array-container]') ? [] : {});
  }
  for (const control of form.querySelectorAll('[data-kind][data-path]')) {
    if (control.dataset.present !== 'true' && control.dataset.required !== 'true') continue;
    const path = JSON.parse(control.dataset.path);
    const name = control.dataset.field || fieldPath(path);
    const schema = schemaAtPath(rootSchema, path);
    const kind = control.dataset.kind;
    let value;
    if (control.type === 'checkbox') {
      value = control.checked;
    } else if (control.value === '' && control.dataset.required !== 'true') {
      continue;
    } else if (kind === 'number' || kind === 'integer') {
      const number = Number(control.value);
      if (!Number.isFinite(number)) throw new Error(`${name} 必须是数字。`);
      if (kind === 'integer' && !Number.isInteger(number)) throw new Error(`${name} 必须是整数。`);
      value = number;
    } else if (kind === 'object' || kind === 'array' || kind === 'JSON') {
      let parsed;
      try { parsed = JSON.parse(control.value); } catch { throw new Error(`${name} 必须包含有效的 JSON。`); }
      if (kind === 'object' && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error(`${name} 必须是 JSON 对象。`);
      if (kind === 'array' && !Array.isArray(parsed)) throw new Error(`${name} 必须是 JSON 数组。`);
      value = parsed;
    } else {
      value = Array.isArray(schema.enum) ? schema.enum.find((entry) => String(entry) === control.value) : control.value;
    }
    if (schema.enum && !schema.enum.map(String).includes(String(value))) throw new Error(`${name} 必须是以下选项之一：${schema.enum.join('、')}。`);
    setValueAtPath(args, rootSchema, path, value);
  }
  return args;
}

function setInputValues(form, args, tool) {
  const rootSchema = tool.inputSchema || {};
  const arrayContainers = [...form.querySelectorAll('[data-array-container]')];
  for (const container of arrayContainers) {
    if (!container.isConnected) continue;
    const path = JSON.parse(container.dataset.path);
    const values = valueAtPath(args, path);
    const rows = container.querySelector('[data-array-rows]');
    const add = container.querySelector('[data-array-add]');
    if (!rows || !add) continue;
    rows.replaceChildren();
    if (Array.isArray(values)) {
      const schema = schemaAtPath(rootSchema, path);
      const name = path[path.length - 1];
      values.forEach((item, index) => rows.append(createArrayRow(tool, name, schema.items || {}, item, [...path, index], false)));
    }
    container.dataset.present = String(container.dataset.required === 'true' || values !== undefined);
  }

  for (const container of form.querySelectorAll('[data-object-container]')) {
    const value = valueAtPath(args, JSON.parse(container.dataset.path));
    container.dataset.present = String(container.dataset.required === 'true' || value !== undefined);
  }
  for (const control of form.querySelectorAll('[data-kind][data-path]')) {
    const value = valueAtPath(args, JSON.parse(control.dataset.path));
    control.dataset.present = String(control.dataset.required === 'true' || value !== undefined);
    if (control.type === 'checkbox') control.checked = value === true;
    else control.value = value === undefined || value === null ? '' : value !== null && typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
  }
  updateRequiredControls(form);
}

async function createToolFormPreset(serverId, toolName, args, name) {
  const payload = await catalogApi('/api/tool-form-presets', {
    method: 'POST',
    body: JSON.stringify({ serverId, toolName, name, arguments: args }),
  });
  return payload.preset;
}

function presetNameFromPrompt(message, currentName = '') {
  const value = window.prompt(message, currentName);
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function renderToolFormPresets(tool, form, initialPresetId = '') {
  const section = document.createElement('section');
  section.className = 'tool-form-presets';
  section.dataset.toolPresets = '';

  const heading = document.createElement('div');
  heading.className = 'tool-catalog-subheading';
  const title = document.createElement('span');
  title.className = 'section-kicker';
  title.textContent = '常用参数预设';
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'workflow-button secondary small';
  save.dataset.saveToolPreset = '';
  save.textContent = '保存当前参数';
  heading.append(title, save);

  const controls = document.createElement('div');
  controls.className = 'tool-form-preset-controls';
  const select = document.createElement('select');
  select.className = 'tool-catalog-control';
  select.dataset.toolPresetSelect = '';
  select.setAttribute('aria-label', '选择工具参数预设');
  select.append(new Option('选择预设…', ''));
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.className = 'workflow-button secondary small';
  apply.dataset.applyToolPreset = '';
  apply.textContent = '填入参数';
  const update = document.createElement('button');
  update.type = 'button';
  update.className = 'workflow-button secondary small';
  update.dataset.updateToolPreset = '';
  update.textContent = '更新所选预设';
  const rename = document.createElement('button');
  rename.type = 'button';
  rename.className = 'workflow-button secondary small';
  rename.dataset.renameToolPreset = '';
  rename.textContent = '重命名';
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'workflow-button secondary small';
  remove.dataset.deleteToolPreset = '';
  remove.textContent = '删除';
  controls.append(select, apply, update, rename, remove);

  const status = document.createElement('span');
  status.className = 'tool-form-preset-status';
  status.dataset.toolPresetStatus = '';
  status.setAttribute('role', 'status');
  const storageHint = document.createElement('span');
  storageHint.className = 'tool-form-preset-status';
  storageHint.textContent = '预设文件位于应用启动时的工作目录下：.tmp/tool-form-presets.json。';
  section.append(heading, controls, storageHint, status);

  let presets = [];
  const selectedPreset = () => presets.find((preset) => preset.id === select.value);
  const applyPreset = (preset) => {
    if (!preset) return;
    setInputValues(form, preset.arguments, tool);
    updateRequiredControls(form);
    renderSnippets(tool, form);
    status.textContent = `已填入预设“${preset.name}”，可继续调整后运行。`;
  };
  const updateSelectionActions = () => {
    const enabled = Boolean(selectedPreset());
    apply.disabled = !enabled;
    update.disabled = !enabled;
    rename.disabled = !enabled;
    remove.disabled = !enabled;
  };
  const refresh = async (selectedId = '', applySelected = false) => {
    status.textContent = '';
    try {
      const query = new URLSearchParams({ serverId: tool.serverId, toolName: tool.name });
      const payload = await catalogApi(`/api/tool-form-presets?${query}`);
      if (!section.isConnected) return;
      presets = payload.presets || [];
      select.replaceChildren(new Option('选择预设…', ''));
      for (const preset of presets) select.append(new Option(preset.name, preset.id));
      if (presets.some((preset) => preset.id === selectedId)) select.value = selectedId;
      updateSelectionActions();
      if (applySelected) {
        const preset = selectedPreset();
        if (preset) applyPreset(preset);
        else status.textContent = '收藏入口指定的参数预设已不存在，请重新选择。';
      }
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : '无法读取参数预设。';
    }
  };

  save.addEventListener('click', async () => {
    if (!form.reportValidity()) return;
    let args;
    try {
      args = readArguments(form, tool);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : '请检查工具参数。';
      return;
    }
    const name = presetNameFromPrompt('为这组参数输入预设名称');
    if (!name) return;
    save.disabled = true;
    try {
      const preset = await createToolFormPreset(tool.serverId, tool.name, args, name);
      await refresh(preset.id);
      window.dispatchEvent(new Event('tool-form-presets:updated'));
      status.textContent = `已保存预设“${preset.name}”。`;
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : '无法保存参数预设。';
    } finally {
      save.disabled = false;
    }
  });
  select.addEventListener('change', () => {
    updateSelectionActions();
    applyPreset(selectedPreset());
  });
  apply.addEventListener('click', () => {
    applyPreset(selectedPreset());
  });
  update.addEventListener('click', async () => {
    const preset = selectedPreset();
    if (!preset || !form.reportValidity()) return;
    let args;
    try {
      args = readArguments(form, tool);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : '请检查工具参数。';
      return;
    }
    update.disabled = true;
    try {
      const payload = await catalogApi(`/api/tool-form-presets/${encodeURIComponent(preset.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ serverId: tool.serverId, toolName: tool.name, arguments: args }),
      });
      await refresh(payload.preset.id);
      window.dispatchEvent(new Event('tool-form-presets:updated'));
      status.textContent = `已更新预设“${payload.preset.name}”。`;
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : '无法更新参数预设。';
      updateSelectionActions();
    }
  });
  rename.addEventListener('click', async () => {
    const preset = selectedPreset();
    if (!preset) return;
    const name = presetNameFromPrompt('输入新的预设名称', preset.name);
    if (!name || name === preset.name) return;
    rename.disabled = true;
    try {
      const payload = await catalogApi(`/api/tool-form-presets/${encodeURIComponent(preset.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ serverId: tool.serverId, toolName: tool.name, name }),
      });
      await refresh(payload.preset.id);
      window.dispatchEvent(new Event('tool-form-presets:updated'));
      status.textContent = `已重命名为“${payload.preset.name}”。`;
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : '无法重命名参数预设。';
      updateSelectionActions();
    }
  });
  remove.addEventListener('click', async () => {
    const preset = selectedPreset();
    if (!preset || !window.confirm(`删除预设“${preset.name}”？`)) return;
    remove.disabled = true;
    try {
      await catalogApi(`/api/tool-form-presets/${encodeURIComponent(preset.id)}`, {
        method: 'DELETE',
        body: JSON.stringify({ serverId: tool.serverId, toolName: tool.name }),
      });
      await refresh();
      window.dispatchEvent(new Event('tool-form-presets:updated'));
      status.textContent = `已删除预设“${preset.name}”。`;
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : '无法删除参数预设。';
      updateSelectionActions();
    }
  });
  void refresh(initialPresetId, Boolean(initialPresetId));
  return section;
}

function buildSnippet(tool, args, typescript = false) {
  const endpoint = `/api/tool-catalog/${encodeURIComponent(tool.serverId)}/${encodeURIComponent(tool.name)}/call`;
  if (!typescript) return JSON.stringify({ method: 'POST', path: endpoint, body: { arguments: args } }, null, 2);
  return `const response = await fetch(${JSON.stringify(endpoint)}, {\n  method: "POST",\n  headers: { "Content-Type": "application/json" },\n  body: JSON.stringify({ arguments: ${JSON.stringify(args, null, 2).replace(/\n/g, '\n  ')} }),\n});\nconst result = await response.json();`;
}

function renderSnippets(tool, form) {
  let args = {};
  try { args = readArguments(form, tool); } catch { /* Keep previews visible while inputs are incomplete. */ }
  const json = byId('tool-catalog-json-snippet');
  const typescript = byId('tool-catalog-ts-snippet');
  if (json) json.textContent = buildSnippet(tool, args);
  if (typescript) typescript.textContent = buildSnippet(tool, args, true);
  toolSdkSnippetUpdates.get(form)?.();
}

function sdkExampleValue(tool, name, schema, existingValue) {
  const type = humanType(schema);
  let value = existingValue;
  if (value === undefined) value = exampleValue(tool, name, schema);
  if (type !== 'object' || !value || typeof value !== 'object' || Array.isArray(value)) return value;

  const completed = { ...value };
  const required = schemaRequired(schema);
  for (const [childName, childSchema] of schemaProperties(schema)) {
    if (Object.hasOwn(completed, childName)) {
      completed[childName] = sdkExampleValue(tool, childName, childSchema || {}, completed[childName]);
    } else if (required.has(childName) || childSchema?.default !== undefined) {
      completed[childName] = sdkExampleValue(tool, childName, childSchema || {});
    }
  }
  return completed;
}

function sdkExampleArguments(tool) {
  const schema = tool.inputSchema || {};
  const firstExample = Array.isArray(tool.examples) ? tool.examples[0]?.arguments : undefined;
  const args = firstExample && typeof firstExample === 'object' && !Array.isArray(firstExample) ? { ...firstExample } : {};
  const required = schemaRequired(schema);
  for (const [name, propertySchema] of schemaProperties(schema)) {
    if (Object.hasOwn(args, name)) {
      args[name] = sdkExampleValue(tool, name, propertySchema || {}, args[name]);
    } else if (required.has(name) || propertySchema?.default !== undefined) {
      args[name] = sdkExampleValue(tool, name, propertySchema || {});
    }
  }
  return args;
}

function renderSdkSnippetPreview(tool, form) {
  const section = document.createElement('section');
  section.className = 'tool-catalog-sdk-preview';
  section.setAttribute('aria-label', 'Python 和 TypeScript SDK 调用示例');

  const heading = document.createElement('div');
  heading.className = 'tool-catalog-subheading';
  const title = document.createElement('span');
  title.className = 'section-kicker';
  title.textContent = 'SDK 调用示例';
  const description = document.createElement('span');
  description.textContent = '可直接调用服务器工具；与下方 HTTP 请求预览不同';
  heading.append(title, description);

  const connection = document.createElement('p');
  connection.className = 'tool-catalog-sdk-connection tool-snippet-connection';
  connection.textContent = '正在生成连接说明…';

  const controls = document.createElement('div');
  controls.className = 'tool-catalog-sdk-controls';
  const languageLabel = document.createElement('label');
  languageLabel.textContent = '语言';
  const language = document.createElement('select');
  language.className = 'tool-catalog-control';
  language.dataset.sdkSnippetLanguage = '';
  language.setAttribute('aria-label', 'SDK 示例语言');
  language.append(new Option('Python', 'python'), new Option('TypeScript', 'typescript'));
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'workflow-button secondary';
  copy.textContent = '复制示例';
  copy.disabled = true;
  controls.append(languageLabel, language, copy);

  const code = document.createElement('pre');
  code.className = 'tool-catalog-sdk-code';
  code.setAttribute('aria-live', 'polite');
  const status = document.createElement('p');
  status.className = 'tool-catalog-sdk-status';
  status.setAttribute('aria-live', 'polite');
  section.append(heading, connection, controls, code, status);

  let requestSequence = 0;
  let snippets = null;
  let initialPreview = true;
  const showSelectedSnippet = () => {
    const snippet = snippets?.[language.value];
    code.textContent = typeof snippet === 'string' ? snippet : '';
    copy.disabled = typeof snippet !== 'string' || !snippet;
  };
  language.addEventListener('change', showSelectedSnippet);
  copy.addEventListener('click', () => copyText(code.textContent, copy));

  const update = async () => {
    if (!form.isConnected || !section.isConnected) return;
    const sequence = ++requestSequence;
    let args;
    let note = '';
    if (initialPreview) {
      args = sdkExampleArguments(tool);
      note = '当前表单尚未开始编辑；使用工具示例和必填参数默认值生成此代码。';
      initialPreview = false;
    } else {
      try {
        if (!form.checkValidity()) throw new Error('请先填写所有必填参数并修正无效输入。');
        args = readArguments(form, tool);
      } catch (error) {
        snippets = null;
        code.textContent = '';
        copy.disabled = true;
        status.textContent = error instanceof Error ? error.message : '请先修正表单参数。';
        connection.textContent = '填写有效参数后，将生成对应的服务器 SDK 调用示例。';
        return;
      }
    }

    snippets = null;
    code.textContent = '';
    copy.disabled = true;
    status.textContent = note || '正在更新 SDK 示例…';
    try {
      const payload = await catalogApi(`/api/tool-catalog/${encodeURIComponent(tool.serverId)}/${encodeURIComponent(tool.name)}/snippets`, {
        method: 'POST',
        body: JSON.stringify({ arguments: args }),
      });
      if (sequence !== requestSequence || !form.isConnected || !section.isConnected) return;
      if (typeof payload.snippets?.python !== 'string' || typeof payload.snippets?.typescript !== 'string') {
        throw new Error('服务器未返回 Python 和 TypeScript 示例。');
      }
      snippets = payload.snippets;
      connection.textContent = typeof snippets.connection === 'string' ? snippets.connection : '';
      showSelectedSnippet();
      status.textContent = note || '已根据当前有效表单参数更新。';
    } catch (error) {
      if (sequence !== requestSequence || !form.isConnected || !section.isConnected) return;
      status.textContent = `无法生成 SDK 示例：${error instanceof Error ? error.message : '请求失败。'}`;
    }
  };

  toolSdkSnippetUpdates.set(form, update);
  return section;
}

function renderExamples(tool, form) {
  const container = document.createElement('section');
  container.className = 'tool-catalog-examples';
  const heading = document.createElement('div');
  heading.className = 'tool-catalog-subheading';
  heading.innerHTML = '<span class="section-kicker">实用输入</span><span>示例</span>';
  container.append(heading);
  const examples = Array.isArray(tool.examples) ? tool.examples : [];
  if (examples.length) {
    for (const [index, example] of examples.entries()) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'tool-catalog-example';
      const label = document.createElement('strong');
      label.textContent = example.label || `示例 ${index + 1}`;
      const json = document.createElement('code');
      json.textContent = JSON.stringify(example.arguments || {}, null, 2);
      item.append(label, json);
      item.addEventListener('click', () => { setInputValues(form, example.arguments || {}, tool); renderSnippets(tool, form); });
      container.append(item);
    }
    return container;
  }
  const args = {};
  for (const [name, schema] of Object.entries(tool.inputSchema?.properties || {})) {
    if ((tool.inputSchema?.required || []).includes(name) || schema.default !== undefined) args[name] = exampleValue(tool, name, schema);
  }
  const fallback = document.createElement('pre');
  fallback.textContent = JSON.stringify(args, null, 2);
  container.append(fallback);
  return container;
}

function renderDetail() {
  const detail = byId('tool-catalog-detail');
  detail.replaceChildren();
  const tool = selectedTool();
  if (!tool) {
    const empty = document.createElement('div');
    empty.className = 'tool-catalog-detail-empty';
    empty.innerHTML = '<span class="tool-catalog-empty-mark">⌘</span><h3>选择一个工具</h3><p>此处将显示工具所属服务器、输入参数、实用示例和调用代码。</p>';
    detail.append(empty);
    return;
  }
  if (historyOwnerId !== selectedId) {
    historyOwnerId = selectedId;
    historyToolId = selectedId;
  }
  const intro = document.createElement('header');
  intro.className = 'tool-catalog-detail-heading';
  const introCopy = document.createElement('div');
  introCopy.className = 'tool-catalog-detail-copy';
  const server = document.createElement('div');
  server.className = 'tool-catalog-detail-server';
  server.textContent = `${tool.server || '已连接的服务器'}${tool.capability ? ` · ${tool.capability}` : ''}`;
  const title = document.createElement('h3');
  title.textContent = tool.name;
  const description = document.createElement('p');
  description.textContent = tool.description || '此工具暂无说明。';
  introCopy.append(server, title, description);
  const favorite = document.createElement('button');
  favorite.type = 'button';
  const isFavorite = favorites.has(toolId(tool));
  favorite.className = `tool-catalog-detail-favorite${isFavorite ? ' is-favorite' : ''}`;
  favorite.setAttribute('aria-label', isFavorite ? `将工具 ${tool.name} 从收藏中移除` : `将工具 ${tool.name} 加入收藏`);
  favorite.setAttribute('aria-pressed', String(isFavorite));
  favorite.textContent = isFavorite ? '★ 已收藏' : '☆ 收藏';
  favorite.addEventListener('click', () => toggleFavorite(tool));
  intro.append(introCopy, favorite);

  const schema = tool.inputSchema || {};
  const properties = Array.isArray(tool.inputFields)
    ? tool.inputFields.map((field) => [field.name, field.schema])
    : schema.properties && typeof schema.properties === 'object' ? Object.entries(schema.properties) : [];
  const required = new Set(Array.isArray(tool.inputFields) ? tool.inputFields.filter((field) => field.required).map((field) => field.name) : schema.required || []);
  const fields = document.createElement('form');
  fields.className = 'tool-catalog-input-form';
  fields.dataset.toolForm = '';
  const argsHeader = document.createElement('div');
  argsHeader.className = 'tool-catalog-subheading';
  const label = document.createElement('span');
  label.className = 'section-kicker';
  label.textContent = '输入结构';
  const summary = document.createElement('span');
  summary.textContent = properties.length ? `${properties.length} 个输入` : '无需输入';
  const copyTemplate = document.createElement('button');
  copyTemplate.type = 'button';
  copyTemplate.className = 'text-button';
  copyTemplate.dataset.copyJsonTemplate = '';
  copyTemplate.textContent = '复制 JSON 模板';
  copyTemplate.addEventListener('click', () => copyText(JSON.stringify(jsonInputTemplate(schema), null, 2), copyTemplate));
  argsHeader.append(label, summary, copyTemplate);
  fields.append(argsHeader);
  if (!properties.length) {
    const note = document.createElement('p');
    note.className = 'tool-catalog-no-inputs';
    note.textContent = '此工具无需参数。';
    fields.append(note);
  } else {
    for (const [name, fieldSchema] of properties) fields.append(createInput(tool, name, fieldSchema || {}, required.has(name), undefined));
  }
  fields.append(renderToolFormPresets(tool, fields, queuedToolPresetId));
  queuedToolPresetId = '';
  const actions = document.createElement('div');
  actions.className = 'tool-catalog-run-actions';
  const hint = document.createElement('span');
  hint.textContent = `${required.size} 个必填 · ${Math.max(0, properties.length - required.size)} 个选填`;
  const loadLastArguments = document.createElement('button');
  loadLastArguments.type = 'button';
  loadLastArguments.className = 'workflow-button secondary';
  loadLastArguments.dataset.loadLastArguments = '';
  loadLastArguments.textContent = '载入上次参数';
  loadLastArguments.addEventListener('click', () => { void loadLastToolArguments(tool, fields); });
  const clearArguments = document.createElement('button');
  clearArguments.type = 'button';
  clearArguments.className = 'workflow-button secondary';
  clearArguments.dataset.clearArguments = '';
  clearArguments.textContent = '清空参数';
  clearArguments.addEventListener('click', () => {
    setInputValues(fields, {}, tool);
    updateRequiredControls(fields);
    renderSnippets(tool, fields);
    setNotice('已清空工具参数。');
  });
  const run = document.createElement('button');
  run.type = 'submit';
  run.className = 'workflow-button';
  run.innerHTML = '<span aria-hidden="true">▶</span> 运行工具';
  actions.append(hint, loadLastArguments, clearArguments);
  if (sessions.some((session) => session.id === tool.serverId)) {
    const openInExplorer = document.createElement('button');
    openInExplorer.type = 'button';
    openInExplorer.className = 'workflow-button secondary';
    openInExplorer.textContent = '在工具浏览器中打开';
    openInExplorer.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('tool-catalog:open-in-explorer', {
        detail: { serverId: tool.serverId, toolName: tool.name },
      }));
    });
    actions.append(openInExplorer);
  }
  actions.append(run);
  fields.append(actions);
  const comparison = renderToolCompare(tool, fields);
  const result = document.createElement('section');
  result.className = 'tool-catalog-run-result hidden';
  result.setAttribute('aria-live', 'polite');
  result.innerHTML = '<div class="tool-catalog-subheading"><span class="section-kicker">调用结果</span><div class="tool-catalog-result-actions"><button type="button" class="workflow-button secondary" data-copy-result>复制原始结果</button><button type="button" class="workflow-button secondary hidden" data-pin-result>固定到工作台</button></div></div><div class="tool-catalog-run-content" data-call-content></div><details class="tool-catalog-raw-result"><summary>查看原始结果</summary><pre data-raw-result></pre></details>';
  const snippets = document.createElement('section');
  snippets.className = 'tool-catalog-snippets hidden';
  snippets.dataset.callSnippets = '';
  snippets.setAttribute('aria-label', '可复用工具调用示例');
  const snippetsHeading = document.createElement('div');
  snippetsHeading.className = 'tool-catalog-subheading';
  snippetsHeading.innerHTML = '<span class="section-kicker">可复用代码</span>';
  const connectionNote = document.createElement('p');
  connectionNote.className = 'tool-snippet-connection';
  connectionNote.dataset.snippetConnection = '';
  snippets.append(snippetsHeading, connectionNote);
  for (const [kind, labelText] of [['python', 'Python'], ['typescript', 'TypeScript']]) {
    const card = document.createElement('div');
    card.className = 'tool-catalog-snippet-card tool-catalog-generated-snippet-card';
    const top = document.createElement('div');
    top.className = 'tool-catalog-snippet-heading';
    const caption = document.createElement('strong');
    caption.textContent = labelText;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'text-button';
    copy.textContent = '复制';
    const pre = document.createElement('pre');
    pre.id = `tool-catalog-${kind}-snippet`;
    pre.dataset.snippetLanguage = kind;
    copy.addEventListener('click', () => copyText(pre.textContent, copy));
    top.append(caption, copy);
    card.append(top, pre);
    snippets.append(card);
  }
  result.append(snippets);
  fields.append(result);
  const previews = document.createElement('section');
  previews.className = 'tool-catalog-snippets';
  const previewsHeading = document.createElement('div');
  previewsHeading.className = 'tool-catalog-subheading';
  previewsHeading.innerHTML = '<span class="section-kicker">请求预览</span><span>通过当前应用调用</span>';
  previews.append(previewsHeading);
  for (const [kind, labelText] of [['json', 'JSON'], ['ts', 'TypeScript']]) {
    const card = document.createElement('div');
    card.className = 'tool-catalog-snippet-card';
    const top = document.createElement('div');
    top.className = 'tool-catalog-snippet-heading';
    const caption = document.createElement('strong');
    caption.textContent = labelText;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'text-button';
    copy.textContent = '复制';
    const pre = document.createElement('pre');
    pre.id = `tool-catalog-${kind}-snippet`;
    copy.addEventListener('click', () => copyText(pre.textContent, copy));
    top.append(caption, copy);
    card.append(top, pre);
    previews.append(card);
  }
  fields.addEventListener('input', () => renderSnippets(tool, fields));
  fields.addEventListener('change', () => renderSnippets(tool, fields));
  const history = renderCallHistory(tool, fields);
  fields.addEventListener('submit', (event) => {
    event.preventDefault();
    const pendingRun = runCatalogTool(tool, fields, result, run, history);
    toolCallRuns.set(fields, pendingRun);
    void pendingRun;
  });
  result.querySelector('[data-copy-result]').addEventListener('click', (event) => copyText(result.querySelector('[data-raw-result]').textContent, event.currentTarget));
  result.querySelector('[data-pin-result]').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const callId = button.dataset.callId;
    if (!callId || button.disabled) return;
    const isPinned = button.dataset.pinned === 'true';
    button.disabled = true;
    try {
      await catalogApi(`/api/result-pinboard/${encodeURIComponent(callId)}`, { method: isPinned ? 'DELETE' : 'POST' });
      button.dataset.pinned = String(!isPinned);
      button.textContent = isPinned ? '固定到工作台' : '取消固定';
      setNotice(isPinned ? '已从结果工作台取消固定。' : '已将调用结果固定到工作台。');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '无法更新结果工作台。', true);
    } finally {
      button.disabled = false;
    }
  });
  detail.append(intro, renderExamples(tool, fields), fields);
  if (tool.serverId !== 'openapi') detail.append(renderSdkSnippetPreview(tool, fields));
  detail.append(comparison, previews, history);
  renderToolBatch(detail, tool);
  renderSnippets(tool, fields);
}

function renderCallHistory(tool, form) {
  const section = document.createElement('section');
  section.className = 'tool-call-history';
  section.dataset.callHistory = '';
  const heading = document.createElement('div');
  heading.className = 'tool-catalog-subheading';
  const title = document.createElement('span');
  title.className = 'section-kicker';
  title.textContent = '调用记录';
  const refresh = document.createElement('button');
  refresh.type = 'button';
  refresh.className = 'text-button';
  refresh.dataset.historyRefresh = '';
  refresh.textContent = '刷新';
  heading.append(title, refresh);

  const filters = document.createElement('div');
  filters.className = 'tool-call-history-filters';
  const toolLabel = document.createElement('label');
  toolLabel.textContent = '工具';
  const toolSelect = document.createElement('select');
  toolSelect.className = 'tool-catalog-control';
  toolSelect.dataset.historyTool = '';
  toolSelect.append(new Option('全部工具', ''));
  for (const entry of tools) {
    const option = new Option(`${entry.name} · ${entry.server || entry.serverId}`, toolId(entry));
    toolSelect.append(option);
  }
  if (historyToolId && !tools.some((entry) => toolId(entry) === historyToolId)) historyToolId = '';
  toolSelect.value = historyToolId;
  toolLabel.append(toolSelect);

  const fromLabel = document.createElement('label');
  fromLabel.textContent = '开始日期';
  const from = document.createElement('input');
  from.type = 'date';
  from.className = 'tool-catalog-control';
  from.dataset.historyFrom = '';
  from.value = historyFrom;
  fromLabel.append(from);

  const toLabel = document.createElement('label');
  toLabel.textContent = '结束日期';
  const to = document.createElement('input');
  to.type = 'date';
  to.className = 'tool-catalog-control';
  to.dataset.historyTo = '';
  to.value = historyTo;
  toLabel.append(to);

  const searchLabel = document.createElement('label');
  searchLabel.className = 'tool-call-history-search';
  searchLabel.textContent = '搜索记录';
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'tool-catalog-control';
  search.placeholder = '搜索参数或返回结果…';
  search.dataset.historyQuery = '';
  search.value = historyQuery;
  searchLabel.append(search);
  filters.append(toolLabel, fromLabel, toLabel, searchLabel);

  const status = document.createElement('p');
  status.className = 'tool-call-history-status';
  status.dataset.historyStatus = '';
  status.setAttribute('role', 'status');
  const list = document.createElement('div');
  list.className = 'tool-call-history-list';
  list.dataset.historyList = '';
  section.append(heading, filters, status, list);

  const applyFilters = () => {
    historyToolId = toolSelect.value;
    historyFrom = from.value;
    historyTo = to.value;
    historyQuery = search.value.trim();
    void loadToolHistory(section, tool, form);
  };
  toolSelect.addEventListener('change', applyFilters);
  from.addEventListener('change', applyFilters);
  to.addEventListener('change', applyFilters);
  search.addEventListener('input', () => {
    historyQuery = search.value.trim();
    clearTimeout(historyTimer);
    historyTimer = setTimeout(applyFilters, 220);
  });
  refresh.addEventListener('click', applyFilters);
  void loadToolHistory(section, tool, form);
  return section;
}

async function loadToolHistory(section, currentTool, form) {
  const list = section.querySelector('[data-history-list]');
  const status = section.querySelector('[data-history-status]');
  if (!list || !status) return;
  status.textContent = '正在读取调用记录…';
  list.replaceChildren();
  const params = new URLSearchParams();
  if (historyToolId) {
    const filterTool = tools.find((entry) => toolId(entry) === historyToolId);
    if (filterTool) {
      params.set('serverId', filterTool.serverId);
      params.set('toolName', filterTool.name);
    }
  }
  if (historyFrom) params.set('from', new Date(`${historyFrom}T00:00:00`).toISOString());
  if (historyTo) params.set('to', new Date(`${historyTo}T23:59:59.999`).toISOString());
  if (historyQuery) params.set('q', historyQuery);
  try {
    const queryString = params.toString();
    const payload = await catalogApi(`/api/tool-call-history${queryString ? `?${queryString}` : ''}`);
    if (!section.isConnected) return;
    const calls = Array.isArray(payload.calls) ? payload.calls : [];
    status.textContent = calls.length ? `找到 ${calls.length} 条调用记录` : '没有符合条件的调用记录。';
    for (const call of calls) list.append(renderHistoryEntry(call));
  } catch (error) {
    if (!section.isConnected) return;
    status.textContent = error instanceof Error ? `读取调用记录失败：${error.message}` : '读取调用记录失败。';
  }
}

function ensureGlobalHistoryView() {
  const content = byId('tool-catalog-history-content');
  if (content.dataset.ready === 'true') return content;

  const filters = document.createElement('div');
  filters.className = 'tool-call-history-filters';
  const serverLabel = document.createElement('label');
  serverLabel.textContent = '服务器';
  const serverSelect = document.createElement('select');
  serverSelect.className = 'tool-catalog-control';
  serverSelect.dataset.globalHistoryServer = '';
  serverLabel.append(serverSelect);

  const toolLabel = document.createElement('label');
  toolLabel.textContent = '工具名';
  const toolSelect = document.createElement('select');
  toolSelect.className = 'tool-catalog-control';
  toolSelect.dataset.globalHistoryToolName = '';
  toolLabel.append(toolSelect);

  const fromLabel = document.createElement('label');
  fromLabel.textContent = '开始日期';
  const from = document.createElement('input');
  from.type = 'date';
  from.className = 'tool-catalog-control';
  from.dataset.globalHistoryFrom = '';
  from.value = globalHistoryFrom;
  fromLabel.append(from);

  const toLabel = document.createElement('label');
  toLabel.textContent = '结束日期';
  const to = document.createElement('input');
  to.type = 'date';
  to.className = 'tool-catalog-control';
  to.dataset.globalHistoryTo = '';
  to.value = globalHistoryTo;
  toLabel.append(to);

  const searchLabel = document.createElement('label');
  searchLabel.className = 'tool-call-history-search';
  searchLabel.textContent = '关键词';
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'tool-catalog-control';
  search.placeholder = '搜索参数、结果或错误信息…';
  search.dataset.globalHistoryKeyword = '';
  search.value = globalHistoryQuery;
  searchLabel.append(search);
  filters.append(serverLabel, toolLabel, fromLabel, toLabel, searchLabel);

  const controls = document.createElement('div');
  controls.className = 'tool-call-history-global-controls';
  const refresh = document.createElement('button');
  refresh.type = 'button';
  refresh.className = 'text-button';
  refresh.textContent = '刷新';
  controls.append(refresh);
  const status = document.createElement('p');
  status.className = 'tool-call-history-status';
  status.dataset.globalHistoryStatus = '';
  status.setAttribute('role', 'status');
  const list = document.createElement('div');
  list.className = 'tool-call-history-list';
  list.dataset.globalHistoryList = '';
  content.append(filters, controls, status, list);

  const applyFilters = () => {
    globalHistoryServerId = serverSelect.value;
    globalHistoryToolName = toolSelect.value;
    globalHistoryFrom = from.value;
    globalHistoryTo = to.value;
    globalHistoryQuery = search.value.trim();
    void loadGlobalCallHistory();
  };
  serverSelect.addEventListener('change', () => {
    globalHistoryServerId = serverSelect.value;
    updateGlobalHistoryOptions();
    applyFilters();
  });
  toolSelect.addEventListener('change', applyFilters);
  from.addEventListener('change', applyFilters);
  to.addEventListener('change', applyFilters);
  search.addEventListener('input', () => {
    globalHistoryQuery = search.value.trim();
    clearTimeout(globalHistoryTimer);
    globalHistoryTimer = setTimeout(applyFilters, 220);
  });
  refresh.addEventListener('click', applyFilters);
  content.dataset.ready = 'true';
  return content;
}

function rememberGlobalHistoryCalls(calls) {
  for (const call of calls) {
    if (!call.serverId || !call.toolName) continue;
    globalHistoryServers.set(call.serverId, call.serverName || call.serverId);
    globalHistoryTools.set(`${call.serverId}\u0000${call.toolName}`, {
      serverId: call.serverId,
      toolName: call.toolName,
    });
  }
}

function updateGlobalHistoryOptions() {
  const content = byId('tool-catalog-history-content');
  const serverSelect = content.querySelector('[data-global-history-server]');
  const toolSelect = content.querySelector('[data-global-history-tool-name]');
  if (!serverSelect || !toolSelect) return;

  for (const profile of profiles) globalHistoryServers.set(profile.id, profile.name || profile.id);
  for (const tool of tools) {
    globalHistoryServers.set(tool.serverId, tool.server || tool.serverId);
    globalHistoryTools.set(`${tool.serverId}\u0000${tool.name}`, { serverId: tool.serverId, toolName: tool.name });
  }

  const selectedServer = globalHistoryServerId;
  serverSelect.replaceChildren(new Option('全部服务器', ''));
  for (const [serverId, serverName] of [...globalHistoryServers].sort((left, right) => left[1].localeCompare(right[1], 'zh-CN'))) {
    serverSelect.append(new Option(`${serverName} · ${serverId}`, serverId));
  }
  serverSelect.value = globalHistoryServers.has(selectedServer) ? selectedServer : '';
  if (!serverSelect.value) globalHistoryServerId = '';

  const availableTools = [...globalHistoryTools.values()]
    .filter((entry) => !globalHistoryServerId || entry.serverId === globalHistoryServerId)
    .sort((left, right) => left.toolName.localeCompare(right.toolName, 'zh-CN'));
  const toolNames = [...new Set(availableTools.map((entry) => entry.toolName))];
  toolSelect.replaceChildren(new Option('全部工具', ''));
  for (const toolName of toolNames) toolSelect.append(new Option(toolName, toolName));
  if (toolNames.includes(globalHistoryToolName)) toolSelect.value = globalHistoryToolName;
  else {
    globalHistoryToolName = '';
    toolSelect.value = '';
  }
}

async function loadGlobalCallHistory() {
  const content = ensureGlobalHistoryView();
  updateGlobalHistoryOptions();
  const list = content.querySelector('[data-global-history-list]');
  const status = content.querySelector('[data-global-history-status]');
  status.textContent = '正在读取调用记录…';
  list.replaceChildren();
  const params = new URLSearchParams();
  if (globalHistoryServerId) params.set('server', globalHistoryServerId);
  if (globalHistoryToolName) params.set('tool', globalHistoryToolName);
  if (globalHistoryFrom) params.set('from', new Date(`${globalHistoryFrom}T00:00:00`).toISOString());
  if (globalHistoryTo) params.set('to', new Date(`${globalHistoryTo}T23:59:59.999`).toISOString());
  if (globalHistoryQuery) params.set('q', globalHistoryQuery);
  try {
    const queryString = params.toString();
    const payload = await catalogApi(`/api/call-history-search${queryString ? `?${queryString}` : ''}`);
    if (!content.isConnected) return;
    const calls = Array.isArray(payload.calls) ? payload.calls : [];
    rememberGlobalHistoryCalls(calls);
    updateGlobalHistoryOptions();
    status.textContent = calls.length ? `找到 ${calls.length} 条调用记录` : '还没有符合条件的调用记录。';
    for (const call of calls) list.append(renderHistoryEntry(call));
  } catch (error) {
    if (!content.isConnected) return;
    status.textContent = error instanceof Error ? `读取调用记录失败：${error.message}` : '读取调用记录失败。';
  }
}

function setPinboardNotice(message, error = false) {
  const notice = byId('result-pinboard-notice');
  notice.textContent = message;
  notice.classList.toggle('error', error);
  notice.classList.toggle('hidden', !message);
}

function renderPinnedCall(pin) {
  const call = pin.call || {};
  const card = document.createElement('article');
  card.className = 'result-pinboard-entry';
  card.dataset.pinEntry = '';
  card.dataset.pinId = pin.id;

  const heading = document.createElement('header');
  heading.className = 'result-pinboard-entry-heading';
  const identity = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = call.toolName || '未知工具';
  const server = document.createElement('span');
  server.textContent = call.serverName || call.serverId || '';
  const time = document.createElement('time');
  time.dataset.pinTime = '';
  time.dateTime = call.executedAt || '';
  time.textContent = call.executedAt ? new Date(call.executedAt).toLocaleString('zh-CN') : '时间未知';
  identity.append(name, server);
  heading.append(identity, time);
  card.append(heading);

  const summary = document.createElement('p');
  summary.className = 'result-pinboard-summary';
  summary.dataset.pinSummary = '';
  summary.textContent = pin.summary || '这条调用没有摘要。';
  card.append(summary);

  const fullResult = document.createElement('details');
  fullResult.className = 'result-pinboard-full-result';
  const fullSummary = document.createElement('summary');
  fullSummary.textContent = '查看完整结果';
  const result = document.createElement('pre');
  result.dataset.pinFullResult = '';
  const fullValue = call.error ? { error: call.error, ...(call.result !== undefined ? { result: call.result } : {}) } : call.result;
  result.textContent = fullValue === undefined
    ? '工具调用没有返回结果。'
    : typeof fullValue === 'string' ? fullValue : JSON.stringify(fullValue, null, 2);
  fullResult.append(fullSummary, result);
  card.append(fullResult);

  const actions = document.createElement('div');
  actions.className = 'result-pinboard-actions';
  const status = document.createElement('span');
  status.className = 'tool-call-history-action-status';
  status.setAttribute('role', 'status');
  const replay = document.createElement('button');
  replay.type = 'button';
  replay.className = 'workflow-button';
  replay.textContent = '重新运行';
  replay.addEventListener('click', async () => {
    replay.disabled = true;
    status.textContent = '正在通过原工具表单重新运行…';
    try {
      await openHistoryCall(call, true, status);
    } catch (error) {
      status.textContent = error instanceof Error ? `重跑失败：${error.message}` : '重跑调用失败。';
    } finally {
      replay.disabled = false;
    }
  });
  const unpin = document.createElement('button');
  unpin.type = 'button';
  unpin.className = 'workflow-button secondary';
  unpin.textContent = '取消固定';
  unpin.addEventListener('click', async () => {
    unpin.disabled = true;
    try {
      await catalogApi(`/api/result-pinboard/${encodeURIComponent(pin.id)}`, { method: 'DELETE' });
      card.remove();
      if (!byId('result-pinboard-list').children.length) renderEmptyPinboard();
      setPinboardNotice('已从结果工作台取消固定。');
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : '无法取消固定结果。';
      unpin.disabled = false;
    }
  });
  actions.append(replay, unpin);
  card.append(actions, status);
  return card;
}

function renderEmptyPinboard() {
  const empty = document.createElement('p');
  empty.className = 'result-pinboard-empty';
  empty.textContent = '还没有固定的调用结果。运行工具后，可在结果页将重要结果固定到这里。';
  byId('result-pinboard-list').replaceChildren(empty);
}

async function loadResultPinboard() {
  const list = byId('result-pinboard-list');
  list.replaceChildren();
  setPinboardNotice('正在读取固定结果…');
  try {
    const payload = await catalogApi('/api/result-pinboard');
    const pins = Array.isArray(payload.pins) ? payload.pins : [];
    if (pins.length) list.replaceChildren(...pins.map(renderPinnedCall));
    else renderEmptyPinboard();
    setPinboardNotice('');
  } catch (error) {
    setPinboardNotice(error instanceof Error ? `读取结果工作台失败：${error.message}` : '读取结果工作台失败。', true);
  }
}

function loadHistoryArguments(call, tool, form) {
  if (!form) return;
  const args = call.arguments && typeof call.arguments === 'object' ? call.arguments : {};
  for (const control of form.querySelectorAll('[data-field]')) {
    if (Object.prototype.hasOwnProperty.call(args, control.dataset.field)) continue;
    if (control.type === 'checkbox') control.checked = false;
    else control.value = '';
  }
  setInputValues(form, args, tool);
  renderSnippets(tool, form);
  form.querySelector('[data-field]')?.focus({ preventScroll: true });
  form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  form.querySelector('[data-field]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  setNotice(`参数来源：调用记录。${call.toolName} 的原参数已载入调试表单，尚未执行；可编辑后手动运行。`);
}

async function loadLastToolArguments(tool, form) {
  try {
    const payload = await catalogApi(`/api/tool-forms/${encodeURIComponent(tool.serverId)}/${encodeURIComponent(tool.name)}/last-arguments`);
    if (!form.isConnected) return;
    const args = payload.arguments && typeof payload.arguments === 'object' && !Array.isArray(payload.arguments)
      ? payload.arguments
      : {};
    setInputValues(form, args, tool);
    updateRequiredControls(form);
    renderSnippets(tool, form);
    setNotice(payload.executedAt ? '已载入上次调用参数，可编辑后重新运行。' : '此工具还没有调用记录，表单已清空。');
  } catch (error) {
    if (!form.isConnected) return;
    setNotice(error instanceof Error ? `载入上次参数失败：${error.message}` : '载入上次参数失败。', true);
  }
}

async function openHistoryCall(call, shouldRun, status) {
  let tool = tools.find((entry) => entry.serverId === call.serverId && entry.name === call.toolName);
  if (!tool) {
    const profile = profiles.find((entry) => entry.id === call.serverId);
    if (!profile) {
      status.textContent = '对应服务器未连接，也没有已保存的连接配置。';
      return;
    }
    status.textContent = `正在连接「${profile.name}」…`;
    await catalogApi('/api/playground/connect/add', { method: 'POST', body: JSON.stringify({ profile }) });
    await refreshCatalog();
    tool = tools.find((entry) => entry.serverId === call.serverId && entry.name === call.toolName);
  }
  if (!tool) {
    status.textContent = '服务器已连接，但当前目录中找不到这项工具。';
    return;
  }

  selectedId = toolId(tool);
  setActiveTab();
  render();
  const form = byId('tool-catalog-detail').querySelector('.tool-catalog-input-form');
  if (!form) {
    status.textContent = '无法打开工具表单。';
    return;
  }
  loadHistoryArguments(call, tool, form);
  if (shouldRun) {
    if (!form.reportValidity()) {
      status.textContent = '历史参数未通过当前表单校验，请修正参数后重试。';
      return;
    }
    status.textContent = '已载入原参数，正在通过工具表单重新运行…';
    form.requestSubmit();
    await toolCallRuns.get(form);
  } else {
    status.textContent = '历史参数已载入调试表单，尚未执行。';
  }
}

function renderHistoryEntry(call) {
  const card = document.createElement('article');
  card.className = 'tool-call-history-entry';
  card.dataset.historyEntry = '';
  card.dataset.toolName = call.toolName || '';
  const top = document.createElement('div');
  top.className = 'tool-call-history-entry-heading';
  const meta = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = call.toolName || '未知工具';
  const time = document.createElement('time');
  time.dateTime = call.executedAt || '';
  time.textContent = call.executedAt ? new Date(call.executedAt).toLocaleString('zh-CN') : '时间未知';
  meta.append(name, time);
  const duration = document.createElement('span');
  const callFailed = call.status === 'failed'
    || (call.status !== 'success' && Boolean(call.error || call.result?.isError === true));
  duration.className = `tool-call-history-duration${callFailed ? ' error' : ''}`;
  duration.textContent = callFailed ? '调用失败' : `调用成功 · ${call.durationMs} 毫秒`;
  top.append(meta, duration);
  card.append(top);

  const server = document.createElement('div');
  server.className = 'tool-call-history-server';
  server.textContent = call.serverName || call.serverId || '';
  card.append(server);
  card.append(historyValue('输入参数', call.arguments, call.argumentsSummary || compactHistoryValue(call.arguments)));
  if (call.error) {
    card.append(historyValue('错误信息', call.error, call.resultSummary || compactHistoryValue(call.error)));
    if (call.result !== undefined) card.append(historyValue('原始返回结果', call.result));
  } else {
    card.append(historyValue('返回结果', call.result, call.resultSummary || compactHistoryValue(call.result)));
  }

  const actions = document.createElement('div');
  actions.className = 'tool-call-history-actions';
  const status = document.createElement('span');
  status.className = 'tool-call-history-action-status';
  status.setAttribute('role', 'status');
  const savePreset = document.createElement('button');
  savePreset.type = 'button';
  savePreset.className = 'workflow-button secondary';
  savePreset.dataset.saveHistoryPreset = '';
  savePreset.textContent = '另存为预设';
  savePreset.addEventListener('click', async () => {
    const name = presetNameFromPrompt('为历史调用参数输入预设名称');
    if (!name) return;
    savePreset.disabled = true;
    try {
      await createToolFormPreset(call.serverId, call.toolName, call.arguments || {}, name);
      window.dispatchEvent(new Event('tool-form-presets:updated'));
      status.textContent = `已保存预设“${name}”。`;
      setNotice(`已从调用记录保存“${name}”预设。`);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : '无法保存参数预设。';
    } finally {
      savePreset.disabled = false;
    }
  });
  actions.append(savePreset);
  const load = document.createElement('button');
  load.type = 'button';
  load.className = 'workflow-button secondary';
  load.dataset.loadHistoryArguments = '';
  load.textContent = '载入参数到调试表单';
  load.addEventListener('click', async () => {
    load.disabled = true;
    try {
      await openHistoryCall(call, false, status);
    } catch (error) {
      status.textContent = error instanceof Error ? `载入失败：${error.message}` : '无法载入历史参数。';
    } finally {
      load.disabled = false;
    }
  });
  actions.append(load);
  card.append(actions, status);
  return card;
}

function compactHistoryValue(value) {
  const serialized = JSON.stringify(value);
  if (!serialized) return '';
  return serialized.length > 120 ? `${serialized.slice(0, 117)}…` : serialized;
}

function historyValue(label, value, summaryText = '') {
  const block = document.createElement('details');
  block.className = 'tool-call-history-value';
  const summary = document.createElement('summary');
  summary.textContent = summaryText ? `${label} · ${summaryText}` : label;
  const pre = document.createElement('pre');
  pre.textContent = value === undefined ? '（无数据）' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  block.append(summary, pre);
  return block;
}

const pendingFavoriteChanges = new Set();

async function toggleFavorite(tool) {
  const id = toolId(tool);
  if (pendingFavoriteChanges.has(id)) return;
  pendingFavoriteChanges.add(id);
  try {
    if (favorites.has(id)) {
      await catalogApi('/api/tool-favorites', {
        method: 'DELETE',
        body: JSON.stringify({ serverId: tool.serverId, toolName: tool.name || tool.toolName }),
      });
      favoriteEntries = favoriteEntries.filter((favorite) => favoriteId(favorite.serverId, favorite.toolName) !== id);
    } else {
      const payload = await catalogApi('/api/tool-favorites', {
        method: 'POST',
        body: JSON.stringify({ favorite: {
          serverId: tool.serverId,
          serverName: tool.server || tool.serverName || tool.serverId,
          toolName: tool.name || tool.toolName,
          ...(tool.title ? { toolTitle: tool.title } : {}),
          ...(tool.description ? { description: tool.description } : {}),
        } }),
      });
      const favorite = payload.favorite;
      favoriteEntries = [favorite, ...favoriteEntries.filter((entry) => favoriteId(entry.serverId, entry.toolName) !== id)];
    }
    favorites = new Set(favoriteEntries.map((favorite) => favoriteId(favorite.serverId, favorite.toolName)));
    window.dispatchEvent(new CustomEvent('tool-favorites:updated', { detail: { source: 'tool-catalog' } }));
    setNotice('');
    render();
  } catch (error) {
    setNotice(error instanceof Error ? error.message : '无法更新工具收藏。', true);
  } finally {
    pendingFavoriteChanges.delete(id);
  }
}

function migrateLegacyFavorites() {
  if (legacyFavoriteMigration) return legacyFavoriteMigration;
  legacyFavoriteMigration = migrateLegacyFavoritesOnce().finally(() => {
    legacyFavoriteMigration = undefined;
  });
  return legacyFavoriteMigration;
}

async function migrateLegacyFavoritesOnce() {
  const legacyIds = readArray(LEGACY_FAVORITES_KEY);
  if (!legacyIds.length) return;
  const savedProfiles = [...profiles]
    .filter((profile) => typeof profile.id === 'string' && typeof profile.name === 'string')
    .sort((a, b) => b.id.length - a.id.length);
  const remainingIds = [];
  for (const id of legacyIds) {
    const profile = savedProfiles.find((entry) => id.startsWith(`${entry.id}:`));
    if (!profile) {
      remainingIds.push(id);
      continue;
    }
    const toolName = id.slice(profile.id.length + 1);
    if (!toolName) {
      remainingIds.push(id);
      continue;
    }
    const tool = tools.find((entry) => entry.serverId === profile.id && entry.name === toolName);
    try {
      await catalogApi('/api/tool-favorites', {
        method: 'POST',
        body: JSON.stringify({ favorite: {
          serverId: profile.id,
          serverName: profile.name,
          toolName,
          ...(tool?.title ? { toolTitle: tool.title } : {}),
          ...(tool?.description ? { description: tool.description } : {}),
        } }),
      });
    } catch {
      remainingIds.push(id);
    }
  }
  if (remainingIds.length) localStorage.setItem(LEGACY_FAVORITES_KEY, JSON.stringify(remainingIds));
  else localStorage.removeItem(LEGACY_FAVORITES_KEY);
}

async function runCatalogTool(tool, form, result, button, history) {
  if (!form.reportValidity()) return;
  let args;
  try { args = readArguments(form, tool); }
  catch (error) { setNotice(error instanceof Error ? error.message : '请检查工具输入。', true); return; }
  setNotice('');
  button.disabled = true;
  button.textContent = '正在调用…';
  result.classList.remove('hidden');
  result.classList.remove('is-error');
  const callContent = result.querySelector('[data-call-content]');
  const pinButton = result.querySelector('[data-pin-result]');
  pinButton.classList.add('hidden');
  pinButton.dataset.callId = '';
  pinButton.dataset.pinned = 'false';
  pinButton.textContent = '固定到工作台';
  callContent.removeAttribute('data-call-error');
  callContent.textContent = '正在调用已连接的服务器…';
  result.querySelector('[data-raw-result]').textContent = '';
  result.querySelector('.tool-catalog-raw-result').open = false;
  const snippets = result.querySelector('[data-call-snippets]');
  snippets.classList.add('hidden');
  snippets.querySelectorAll('pre').forEach((pre) => { pre.textContent = ''; });
  try {
    const payload = await catalogApi(`/api/tool-catalog/${encodeURIComponent(tool.serverId)}/${encodeURIComponent(tool.name)}/call`, {
      method: 'POST', body: JSON.stringify({ arguments: args }),
    });
    if (typeof payload.historyCallId === 'string' && payload.historyCallId) {
      pinButton.dataset.callId = payload.historyCallId;
      pinButton.classList.remove('hidden');
    }
    const output = payload.result ?? payload;
    const toolReturnedError = output?.isError === true;
    result.classList.toggle('is-error', toolReturnedError);
    if (toolReturnedError) callContent.dataset.callError = '';
    result.querySelector('[data-raw-result]').textContent = typeof output === 'string' ? output : JSON.stringify(output, null, 2);
    renderCatalogCallResult(output, payload.media, result.querySelector('[data-call-content]'));
    if (output?.isError !== true && typeof payload.snippets?.python === 'string' && typeof payload.snippets?.typescript === 'string') {
      snippets.querySelector('[data-snippet-connection]').textContent = typeof payload.snippets.connection === 'string' ? payload.snippets.connection : '';
      snippets.querySelector('[data-snippet-language="python"]').textContent = payload.snippets.python;
      snippets.querySelector('[data-snippet-language="typescript"]').textContent = payload.snippets.typescript;
      snippets.classList.remove('hidden');
    }
    const id = toolId(tool);
    recents = [id, ...recents.filter((entry) => entry !== id)].slice(0, 12);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(recents));
    renderList();
    setNotice(toolReturnedError
      ? `工具 ${tool.name} 已返回错误，请查看调用结果。`
      : `已在 ${tool.server || '已连接的服务器'} 上完成工具 ${tool.name}。`, toolReturnedError);
  } catch (error) {
    result.classList.add('is-error');
    const message = error instanceof Error ? error.message : '工具调用失败。';
    callContent.dataset.callError = '';
    const detail = `工具调用失败：${message}`;
    callContent.textContent = detail;
    result.querySelector('[data-raw-result]').textContent = detail;
    setNotice('工具调用失败，请检查参数和服务器状态后重试。', true);
  } finally {
    button.disabled = false;
    button.innerHTML = '<span aria-hidden="true">▶</span> 运行工具';
    await loadToolHistory(history, tool, form);
  }
}

function renderCatalogCallResult(result, mediaResults, target) {
  target.replaceChildren();
  const items = Array.isArray(result?.content) ? result.content : [];
  const media = Array.isArray(mediaResults) ? mediaResults : [];
  if (!items.length) {
    const output = document.createElement('pre');
    output.className = typeof result === 'string' ? 'output-text' : 'output-json';
    output.textContent = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
    target.append(output);
    return;
  }

  for (const [contentIndex, item] of items.entries()) {
    const block = document.createElement('div');
    block.className = 'output-block';
    block.dataset.contentIndex = String(contentIndex);
    const label = document.createElement('div');
    label.className = 'output-label';
    label.textContent = item?.type === 'text' ? (result.isError ? '工具返回错误' : '文本')
      : item?.type === 'image' ? '图片'
        : item?.type === 'audio' ? '音频'
          : item?.type ? `${item.type} 内容` : '内容';
    block.append(label);

    const descriptor = media.find((candidate) => candidate.contentIndex === contentIndex);
    if ((item?.type === 'image' || item?.type === 'audio') && descriptor?.previewUrl && descriptor?.downloadUrl) {
      const mimeType = descriptor.mimeType || item.mimeType || `${item.type}/*`;
      if (item.type === 'image') {
        const image = document.createElement('img');
        image.className = 'tool-media-image';
        image.src = descriptor.previewUrl;
        image.alt = descriptor.name || '工具返回的图片';
        const imageButton = document.createElement('button');
        imageButton.type = 'button';
        imageButton.className = 'result-image-button';
        imageButton.setAttribute('aria-label', `放大查看${descriptor.name || '工具返回的图片'}`);
        imageButton.append(image);
        imageButton.addEventListener('click', () => {
          window.dispatchEvent(new CustomEvent('tool-media-results:open-image', { detail: { media: descriptor } }));
        });
        block.append(imageButton);
      } else {
        const audio = document.createElement('audio');
        audio.className = 'tool-media-audio';
        audio.controls = true;
        audio.preload = 'metadata';
        const source = document.createElement('source');
        source.src = descriptor.previewUrl;
        source.type = mimeType;
        const note = document.createElement('p');
        note.className = 'tool-media-note hidden';
        note.setAttribute('role', 'status');
        note.textContent = '当前浏览器无法播放此音频，请下载原始文件。';
        const showPlaybackNote = () => note.classList.remove('hidden');
        audio.addEventListener('error', showPlaybackNote);
        source.addEventListener('error', showPlaybackNote);
        if (!audio.canPlayType(mimeType)) showPlaybackNote();
        audio.append(source);
        block.append(audio, note);
      }
      const info = document.createElement('div');
      info.className = 'tool-media-info';
      const size = formatCatalogMediaSize(descriptor.sizeBytes);
      info.textContent = [descriptor.name || '媒体文件', mimeType, size].filter(Boolean).join(' · ');
      const download = document.createElement('a');
      download.className = 'tool-media-download';
      download.href = descriptor.downloadUrl;
      download.download = descriptor.name || '';
      download.textContent = '下载原始文件';
      block.append(info, download);
    } else if (item?.type === 'image' || item?.type === 'audio') {
      const note = document.createElement('p');
      note.className = 'tool-media-note';
      note.setAttribute('role', 'status');
      note.textContent = item.type === 'image'
        ? '图片数据无法预览，请展开原始结果查看。'
        : '音频数据无法读取，请展开原始结果查看。';
      block.append(note);
      if (typeof item.mimeType === 'string') {
        const info = document.createElement('div');
        info.className = 'tool-media-info';
        info.textContent = item.mimeType;
        block.append(info);
      }
    } else if (item?.type === 'text') {
      const output = document.createElement('pre');
      output.className = 'output-text';
      output.textContent = typeof item.text === 'string' ? item.text : '';
      block.append(output);
    } else {
      const output = document.createElement('pre');
      output.className = 'output-json';
      output.textContent = JSON.stringify(item, null, 2);
      block.append(output);
    }
    target.append(block);
  }
}

function formatCatalogMediaSize(sizeBytes) {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) return '';
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let size = sizeBytes / 1024;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(size < 10 ? 1 : 0)} ${units[unitIndex]}`;
}

function render() {
  renderSessionSummary();
  renderTags();
  renderList();
  renderDetail();
}

async function refreshCatalog() {
  const refresh = byId('tool-catalog-refresh');
  refresh.disabled = true;
  try {
    recents = readArray(RECENTS_KEY);
    const [profilePayload, sessionPayload, catalogPayload] = await Promise.all([
      catalogApi('/api/playground/profiles'),
      catalogApi('/api/playground/sessions').catch(() => ({ sessions: [] })),
      catalogApi('/api/tool-catalog'),
    ]);
    profiles = Array.isArray(profilePayload.profiles) ? profilePayload.profiles : [];
    sessions = Array.isArray(sessionPayload) ? sessionPayload : Array.isArray(sessionPayload.sessions) ? sessionPayload.sessions : [];
    tools = Array.isArray(catalogPayload.tools) ? catalogPayload.tools : [];
    await migrateLegacyFavorites();
    const favoritePayload = await catalogApi('/api/tool-favorites');
    favoriteEntries = Array.isArray(favoritePayload.favorites) ? favoritePayload.favorites : [];
    favorites = new Set(favoriteEntries.map((favorite) => favoriteId(favorite.serverId, favorite.toolName)));
    if (!tools.some((tool) => toolId(tool) === selectedId)) selectedId = tools[0] ? toolId(tools[0]) : '';
    renderProfiles();
    renderSnapshotActions();
    render();
    renderSchemaCompareServers();
    await loadCatalogSnapshots(byId('tool-catalog-snapshot').value);
    if (!byId('tool-catalog-view').classList.contains('hidden')) await loadClientConfig();
    setNotice('');
  } catch (error) {
    setNotice(error instanceof Error ? error.message : '无法加载已连接的工具目录。', true);
    if (!tools.length) {
      byId('tool-catalog-list').replaceChildren(Object.assign(document.createElement('div'), {
        className: 'tool-catalog-empty', textContent: '工具目录不可用，请连接服务器或刷新后重试。',
      }));
    }
  } finally {
    refresh.disabled = false;
  }
}

async function connectProfile() {
  const profile = profiles.find((entry) => entry.id === byId('tool-catalog-profile').value);
  if (!profile) { setNotice('请先选择已保存的配置。', true); return; }
  const button = byId('tool-catalog-connect-button');
  button.disabled = true;
  button.textContent = '正在连接…';
  try {
    await catalogApi('/api/playground/connect/add', { method: 'POST', body: JSON.stringify({ profile }) });
    setNotice(`已连接 ${profile.name}。`);
    await refreshCatalog();
  } catch (error) {
    setNotice(error instanceof Error ? error.message : `无法连接 ${profile.name}。`, true);
  } finally {
    button.disabled = false;
    button.textContent = '连接服务器';
  }
}

async function reconnectFavorite(favorite) {
  const profile = profiles.find((entry) => entry.id === favorite.serverId);
  if (!profile) return;
  byId('tool-catalog-profile').value = profile.id;
  await connectProfile();
}

async function copyText(value, button) {
  try {
    await navigator.clipboard.writeText(value);
    const original = button.textContent;
    button.textContent = '已复制';
    setTimeout(() => { button.textContent = original; }, 900);
  } catch {
    setNotice('当前浏览器无法访问剪贴板。', true);
  }
}

byId('tool-catalog-tab').addEventListener('click', () => {
  setCatalogFilter('all');
  setActiveTab();
  void refreshCatalog();
});
byId('favorites-tab').addEventListener('click', () => {
  setCatalogFilter('favorites');
  setActiveTab(false, 'favorites-tab');
  void refreshCatalog();
});
window.addEventListener('tool-catalog:open-tool', async (event) => {
  const { serverId, toolName, presetId } = event.detail || {};
  if (typeof serverId !== 'string' || !serverId || typeof toolName !== 'string' || !toolName) return;

  byId('tool-catalog-search').value = '';
  activeTag = '';
  setCatalogFilter('all');
  setActiveTab(false, 'tool-catalog-tab');
  await refreshCatalog();

  const tool = tools.find((entry) => entry.serverId === serverId && entry.name === toolName);
  if (!tool) {
    const connected = sessions.some((session) => session.id === serverId);
    setNotice(connected
      ? '当前服务器未发现此工具，请刷新工具目录。'
      : '服务器未连接，无法打开此工具调用表单。', true);
    return;
  }

  selectedId = toolId(tool);
  queuedToolPresetId = typeof presetId === 'string' ? presetId : '';
  render();
  byId('tool-catalog-detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
byId('call-history-tab').addEventListener('click', async () => {
  setActiveTab(true);
  await refreshCatalog();
  await loadGlobalCallHistory();
});
byId('result-pinboard-tab').addEventListener('click', () => {
  setActiveTab(false, 'result-pinboard-tab');
  void loadResultPinboard();
});
byId('result-pinboard-refresh').addEventListener('click', loadResultPinboard);
window.addEventListener('tool-catalog:recents-updated', () => {
  recents = readArray(RECENTS_KEY);
  renderList();
});
window.addEventListener('tool-favorites:updated', async (event) => {
  if (event.detail?.source === 'tool-catalog') return;
  try {
    const payload = await catalogApi('/api/tool-favorites');
    favoriteEntries = Array.isArray(payload.favorites) ? payload.favorites : [];
    favorites = new Set(favoriteEntries.map((favorite) => favoriteId(favorite.serverId, favorite.toolName)));
    renderSessionSummary();
    renderList();
    renderDetail();
  } catch (error) {
    setNotice(error instanceof Error ? error.message : '无法同步收藏工具。', true);
  }
});
for (const id of ['explorer-tab', 'recipes-tab', 'tool-recipes-tab', 'workflows-tab', 'gallery-tab', 'openapi-tab']) {
  byId(id).addEventListener('click', () => {
    byId('tool-catalog-view').classList.add('hidden');
    for (const tabId of ['tool-catalog-tab', 'favorites-tab', 'call-history-tab', 'result-pinboard-tab']) {
      byId(tabId).classList.remove('active');
      byId(tabId).setAttribute('aria-selected', 'false');
    }
  });
}
byId('tool-catalog-refresh').addEventListener('click', refreshCatalog);
byId('tool-catalog-connect-button').addEventListener('click', connectProfile);
byId('tool-catalog-export').addEventListener('click', exportToolCatalog);
byId('tool-catalog-profile').addEventListener('change', () => {
  void loadCatalogSnapshots();
  void loadClientConfig();
});
byId('tool-catalog-client-config-format').addEventListener('change', loadClientConfig);
byId('tool-catalog-client-config-refresh').addEventListener('click', loadClientConfig);
byId('tool-catalog-client-config-copy').addEventListener('click', (event) => {
  void copyText(clientConfigPreview, event.currentTarget);
});
byId('tool-catalog-client-config-download').addEventListener('click', downloadClientConfig);
byId('tool-catalog-snapshot').addEventListener('change', renderSnapshotActions);
byId('tool-catalog-schema-left').addEventListener('change', renderSchemaCompareTools);
byId('tool-catalog-schema-right').addEventListener('change', renderSchemaCompareTools);
byId('tool-catalog-schema-tool').addEventListener('change', () => updateSchemaCompare());
byId('tool-catalog-save-snapshot').addEventListener('click', saveCatalogSnapshot);
byId('tool-catalog-compare-snapshot').addEventListener('click', compareCatalogSnapshot);
byId('tool-catalog-search').addEventListener('input', renderList);
byId('tool-catalog-filters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  setCatalogFilter(button.dataset.filter);
});

