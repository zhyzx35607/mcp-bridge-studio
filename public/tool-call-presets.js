const byId = (id) => document.getElementById(id);
const form = byId('tool-call-preset-form');
const serverSelect = form.elements.namedItem('serverId');
const toolSelect = form.elements.namedItem('toolName');
const state = { presets: [], sessions: [], tools: [] };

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
  const notice = byId('tool-call-presets-notice');
  notice.textContent = message;
  notice.classList.toggle('error', isError);
  notice.classList.toggle('hidden', !message);
}

function renderTools() {
  const tools = state.tools.filter((tool) => tool.serverId === serverSelect.value);
  toolSelect.replaceChildren(new Option('选择工具…', ''));
  for (const tool of tools) toolSelect.add(new Option(tool.name, tool.name));
}

function renderPresetResult(preset, card, status) {
  const existing = card.querySelector('.tool-call-preset-result');
  if (!preset.lastRun?.historyCallId) {
    existing?.remove();
    return;
  }
  if (existing) {
    existing.open = false;
    existing.querySelector('[data-preset-result-detail]').textContent = '选择后从调用历史读取结果。';
    return;
  }

  const resultDetails = document.createElement('details');
  resultDetails.className = 'tool-call-preset-result';
  const resultSummary = document.createElement('summary');
  resultSummary.textContent = '查看最近一次执行结果';
  resultSummary.dataset.presetResult = '';
  const resultView = document.createElement('pre');
  resultView.dataset.presetResultDetail = '';
  resultView.textContent = '选择后从调用历史读取结果。';
  resultDetails.append(resultSummary, resultView);
  resultSummary.addEventListener('click', (event) => {
    if (!resultDetails.open) {
      event.preventDefault();
      resultDetails.open = true;
      void loadHistoryResult(preset, resultView, status);
    }
  });
  card.append(resultDetails);
}

function renderPresets() {
  const connectionNames = new Map(state.sessions.map(({ id, name }) => [id, name]));
  const list = byId('tool-call-presets-list');
  if (!state.presets.length) {
    list.replaceChildren(Object.assign(document.createElement('div'), {
      className: 'tool-catalog-empty', textContent: '保存第一个工具调用模板后，它会显示在这里。',
    }));
    return;
  }

  list.replaceChildren(...state.presets.map((preset) => {
    const card = document.createElement('article');
    card.className = 'tool-call-preset-card';
    card.dataset.presetId = preset.id;

    const heading = document.createElement('div');
    heading.className = 'tool-call-preset-heading';
    const name = document.createElement('h3');
    name.textContent = preset.name;
    const tool = document.createElement('code');
    tool.textContent = preset.toolName;
    heading.append(name, tool);

    const connection = document.createElement('p');
    connection.className = 'tool-call-preset-connection';
    connection.dataset.status = connectionNames.has(preset.serverId) ? 'connected' : 'disconnected';
    connection.textContent = connectionNames.get(preset.serverId) || `服务器 ${preset.serverId} 未连接`;

    const argumentsDetails = document.createElement('details');
    argumentsDetails.className = 'tool-call-preset-arguments';
    const argumentsSummary = document.createElement('summary');
    argumentsSummary.textContent = '查看已保存参数';
    const argumentsView = document.createElement('pre');
    argumentsView.textContent = JSON.stringify(preset.arguments, null, 2);
    argumentsDetails.append(argumentsSummary, argumentsView);

    const variables = document.createElement('div');
    variables.className = 'tool-call-preset-variables';
    if (preset.variables.length) {
      const variableGrid = document.createElement('div');
      variableGrid.className = 'tool-call-preset-variable-grid';
      for (const variable of preset.variables) {
        const label = document.createElement('label');
        label.className = 'tool-call-preset-variable';
        label.textContent = variable.label + (variable.required ? ' *' : '');
        const input = document.createElement('input');
        input.type = 'text';
        input.autocomplete = 'off';
        input.dataset.presetVariable = variable.name;
        input.value = typeof variable.defaultValue === 'string' ? variable.defaultValue : '';
        input.required = variable.required;
        input.setAttribute('aria-label', variable.label);
        label.append(input);
        variableGrid.append(label);
      }
      variables.append(variableGrid);
    } else {
      variables.textContent = '此模板不需要填写变量。';
    }

    const status = document.createElement('div');
    status.className = 'tool-call-preset-status';
    status.setAttribute('role', 'status');
    const actions = document.createElement('div');
    actions.className = 'tool-call-preset-actions';
    const run = document.createElement('button');
    run.type = 'button';
    run.className = 'workflow-button';
    run.dataset.presetRun = '';
    run.textContent = '执行模板';
    run.addEventListener('click', () => void runPreset(preset, card, run, status));
    actions.append(run);
    card.append(heading, connection, argumentsDetails, variables, status, actions);
    renderPresetResult(preset, card, status);
    return card;
  }));
}

async function loadData() {
  setNotice('');
  try {
    const [presetPayload, sessionPayload, catalogPayload] = await Promise.all([
      api('/api/tool-call-presets'),
      api('/api/playground/sessions'),
      api('/api/tool-catalog'),
    ]);
    state.presets = Array.isArray(presetPayload.presets) ? presetPayload.presets : [];
    state.sessions = Array.isArray(sessionPayload.sessions) ? sessionPayload.sessions : [];
    state.tools = Array.isArray(catalogPayload.tools) ? catalogPayload.tools : [];
    const selected = serverSelect.value;
    serverSelect.replaceChildren(new Option('选择服务器…', ''));
    for (const session of state.sessions) serverSelect.add(new Option(session.name, session.id));
    if (state.sessions.some(({ id }) => id === selected)) serverSelect.value = selected;
    renderTools();
    renderPresets();
    if (!state.sessions.length) setNotice('请先连接 MCP 服务器，再保存或执行工具调用模板。');
  } catch (error) {
    setNotice(error instanceof Error ? error.message : '无法读取工具调用模板。', true);
  }
}

async function runPreset(preset, card, button, status) {
  const variables = Object.fromEntries([...card.querySelectorAll('[data-preset-variable]')]
    .map((input) => [input.dataset.presetVariable, input.value]));
  button.disabled = true;
  status.classList.remove('error');
  status.textContent = '正在调用 MCP 工具…';
  try {
    const payload = await api(`/api/tool-call-presets/${encodeURIComponent(preset.id)}/run`, {
      method: 'POST', body: JSON.stringify({ variables }),
    });
    preset.lastRun = {
      historyCallId: payload.historyCallId,
      status: payload.status,
      executedAt: payload.executedAt,
    };
    status.textContent = payload.status === 'success' ? '执行成功。' : '工具返回了错误结果。';
    renderPresetResult(preset, card, status);
  } catch (error) {
    status.classList.add('error');
    status.textContent = error instanceof Error ? error.message : '工具调用失败。';
  } finally {
    button.disabled = false;
  }
}

async function loadHistoryResult(preset, resultView, status) {
  const historyCallId = preset.lastRun?.historyCallId;
  if (!historyCallId) return;
  resultView.textContent = '正在读取调用历史…';
  try {
    const payload = await api(`/api/tool-call-history/${encodeURIComponent(historyCallId)}`);
    if (preset.lastRun?.historyCallId !== historyCallId) return;
    resultView.textContent = JSON.stringify(payload.call, null, 2);
  } catch (error) {
    if (preset.lastRun?.historyCallId !== historyCallId) return;
    resultView.textContent = error instanceof Error ? error.message : '无法读取调用结果。';
    status.classList.add('error');
    status.textContent = resultView.textContent;
  }
}

function showView() {
  for (const id of [
    'empty-state', 'catalog-view', 'tool-view', 'openapi-view', 'tool-catalog-view', 'recipe-view',
    'workflow-view', 'tool-recipe-view', 'tool-chains-view', 'artifact-gallery-view',
    'parameter-presets-view',
  ]) byId(id)?.classList.add('hidden');
  document.querySelector('.connect-panel')?.classList.add('hidden');
  byId('discovery-summary')?.classList.add('hidden');
  document.querySelector('.rail')?.classList.remove('recipes-mode', 'gallery-mode', 'workflows-mode');
  const tab = byId('tool-call-presets-tab');
  document.querySelectorAll('.workspace-tab[role="tab"]').forEach((workspaceTab) => {
    workspaceTab.classList.toggle('active', workspaceTab === tab);
    workspaceTab.setAttribute('aria-selected', String(workspaceTab === tab));
  });
  byId('tool-call-presets-view').classList.remove('hidden');
  byId('crumb-tool').textContent = '工具调用模板';
  void loadData();
}

byId('tool-call-presets-tab').addEventListener('click', showView);
document.querySelectorAll('.workspace-tab[role="tab"]').forEach((workspaceTab) => {
  if (workspaceTab.id === 'tool-call-presets-tab') return;
  workspaceTab.addEventListener('click', () => byId('tool-call-presets-view').classList.add('hidden'));
});
serverSelect.addEventListener('change', renderTools);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  setNotice('');
  const submit = byId('tool-call-preset-save');
  submit.disabled = true;
  try {
    const argumentsValue = JSON.parse(form.elements.namedItem('arguments').value);
    if (!argumentsValue || typeof argumentsValue !== 'object' || Array.isArray(argumentsValue)) {
      throw new Error('工具参数必须是 JSON 对象。');
    }
    await api('/api/tool-call-presets', {
      method: 'POST',
      body: JSON.stringify({
        serverId: serverSelect.value,
        toolName: toolSelect.value,
        name: form.elements.namedItem('name').value,
        arguments: argumentsValue,
      }),
    });
    form.elements.namedItem('name').value = '';
    setNotice('模板已保存。');
    await loadData();
  } catch (error) {
    setNotice(error instanceof Error ? error.message : '无法保存工具调用模板。', true);
  } finally {
    submit.disabled = false;
  }
});
