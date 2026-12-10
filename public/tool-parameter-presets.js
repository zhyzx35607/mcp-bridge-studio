const byId = (id) => document.getElementById(id);
const state = { presets: [], connections: [] };

async function api(url, options = {}) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `服务器返回 HTTP ${response.status}。`);
  return payload;
}

function setNotice(message, isError = false) {
  const notice = byId('parameter-presets-notice');
  notice.textContent = message;
  notice.classList.toggle('error', isError);
  notice.classList.toggle('hidden', !message);
}

function render() {
  const query = byId('parameter-presets-search').value.trim().toLocaleLowerCase();
  const connections = new Map(state.connections.map((connection) => [connection.id, connection.name]));
  const visible = state.presets.filter((preset) => [
    preset.name,
    preset.toolName,
    connections.get(preset.serverId),
    preset.serverId,
  ].some((value) => String(value || '').toLocaleLowerCase().includes(query)));
  byId('parameter-presets-count').textContent = String(state.presets.length);

  const list = byId('parameter-presets-list');
  if (!visible.length) {
    list.replaceChildren(Object.assign(document.createElement('div'), {
      className: 'tool-catalog-empty',
      textContent: state.presets.length ? '没有符合搜索条件的参数预设。' : '还没有保存参数预设。打开工具调用表单，填写参数后选择“保存为预设”即可。',
    }));
    return;
  }

  list.replaceChildren(...visible.map((preset) => {
    const card = document.createElement('article');
    card.className = 'parameter-preset-card';

    const heading = document.createElement('div');
    heading.className = 'parameter-preset-card-heading';
    const name = document.createElement('h3');
    name.textContent = preset.name;
    const tool = document.createElement('code');
    tool.textContent = preset.toolName;
    heading.append(name, tool);

    const server = document.createElement('p');
    server.className = 'parameter-preset-server';
    server.textContent = connections.get(preset.serverId) || `服务器 ${preset.serverId}`;

    const details = document.createElement('details');
    details.className = 'parameter-preset-arguments';
    const summary = document.createElement('summary');
    summary.textContent = `查看参数（${Object.keys(preset.arguments || {}).length} 项）`;
    const argumentsView = document.createElement('pre');
    argumentsView.textContent = JSON.stringify(preset.arguments, null, 2);
    details.append(summary, argumentsView);

    const actions = document.createElement('div');
    actions.className = 'parameter-preset-actions';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'workflow-button';
    open.textContent = '载入工具表单';
    open.addEventListener('click', () => void openPreset(preset, open));
    actions.append(open);

    card.append(heading, server, details, actions);
    return card;
  }));
}

async function loadPresets() {
  setNotice('');
  byId('parameter-presets-list').replaceChildren(Object.assign(document.createElement('div'), {
    className: 'tool-catalog-empty', textContent: '正在读取参数预设…',
  }));
  try {
    const [presetPayload, connectionPayload] = await Promise.all([
      api('/api/tool-form-presets'),
      api('/api/connections'),
    ]);
    state.presets = Array.isArray(presetPayload.presets) ? presetPayload.presets : [];
    state.connections = Array.isArray(connectionPayload.connections) ? connectionPayload.connections : [];
    render();
  } catch (error) {
    state.presets = [];
    state.connections = [];
    byId('parameter-presets-count').textContent = '0';
    byId('parameter-presets-list').replaceChildren(Object.assign(document.createElement('div'), {
      className: 'tool-catalog-empty', textContent: '无法读取参数预设，请稍后刷新。',
    }));
    setNotice(error instanceof Error ? error.message : '无法读取参数预设。', true);
  }
}

async function openPreset(preset, button) {
  button.disabled = true;
  setNotice('');
  try {
    const connection = state.connections.find(({ id }) => id === preset.serverId);
    if (!connection) throw new Error('未找到此预设对应的已保存服务器连接。');
    if (connection.status !== 'connected') {
      setNotice(`正在连接「${connection.name}」…`);
      await api(`/api/connections/${encodeURIComponent(connection.id)}/connect`, { method: 'POST', body: '{}' });
    }
    window.dispatchEvent(new CustomEvent('tool-catalog:open-tool', {
      detail: { serverId: preset.serverId, toolName: preset.toolName, presetId: preset.id },
    }));
  } catch (error) {
    setNotice(error instanceof Error ? error.message : '无法打开此参数预设。', true);
  } finally {
    button.disabled = false;
  }
}

function showView() {
  const viewIds = [
    'empty-state', 'catalog-view', 'tool-view', 'openapi-view', 'tool-catalog-view', 'recipe-view',
    'workflow-view', 'tool-recipe-view', 'tool-chains-view', 'artifact-gallery-view',
  ];
  for (const id of viewIds) byId(id)?.classList.add('hidden');
  document.querySelector('.connect-panel')?.classList.add('hidden');
  byId('discovery-summary')?.classList.add('hidden');
  document.querySelector('.rail')?.classList.remove('recipes-mode', 'gallery-mode', 'workflows-mode');
  document.querySelectorAll('.workspace-tab[role="tab"]').forEach((tab) => {
    tab.classList.toggle('active', tab === byId('parameter-presets-tab'));
    tab.setAttribute('aria-selected', String(tab === byId('parameter-presets-tab')));
  });
  byId('parameter-presets-view').classList.remove('hidden');
  byId('crumb-tool').textContent = '参数预设';
  void loadPresets();
}

const tab = byId('parameter-presets-tab');
tab.addEventListener('click', showView);
document.querySelectorAll('.workspace-tab[role="tab"]').forEach((workspaceTab) => {
  if (workspaceTab === tab) return;
  workspaceTab.addEventListener('click', () => {
    byId('parameter-presets-view').classList.add('hidden');
    tab.classList.remove('active');
    tab.setAttribute('aria-selected', 'false');
  });
});
window.addEventListener('tool-catalog:open-tool', () => {
  byId('parameter-presets-view').classList.add('hidden');
  tab.classList.remove('active');
  tab.setAttribute('aria-selected', 'false');
});
byId('parameter-presets-search').addEventListener('input', render);
byId('parameter-presets-refresh').addEventListener('click', () => void loadPresets());
