const byId = (id) => document.getElementById(id);
const tabIds = [
  'explorer-tab', 'tool-catalog-tab', 'call-history-tab', 'recipes-tab', 'tool-recipes-tab',
  'workflows-tab', 'tool-chains-tab', 'gallery-tab', 'openapi-tab',
];
const viewIds = [
  'empty-state', 'tool-view', 'catalog-view', 'tool-catalog-view', 'tool-catalog-history-view',
  'workflow-view', 'recipe-view', 'tool-recipe-view', 'tool-chains-view', 'artifact-gallery-view', 'openapi-view',
];
const state = {
  chains: [],
  sessions: [],
  tools: [],
  chain: blankChain(),
  selectedId: '',
  activeStepId: '',
  running: false,
  noticeTimer: 0,
};

function makeId(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`}`;
}

function blankChain() {
  return { name: '新建工具流程', serverId: '', steps: [] };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function api(url, { method = 'GET', body } = {}) {
  const response = await fetch(url, {
    method,
    headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `服务器返回 HTTP ${response.status}。`);
  return payload;
}

function setNotice(message, isError = false) {
  const notice = byId('tool-chains-notice');
  clearTimeout(state.noticeTimer);
  notice.textContent = message;
  notice.classList.toggle('error', isError);
  notice.classList.remove('hidden');
  state.noticeTimer = setTimeout(() => notice.classList.add('hidden'), 4500);
}

function setView() {
  for (const id of viewIds) byId(id)?.classList.toggle('hidden', id !== 'tool-chains-view');
  for (const id of tabIds) {
    const tab = byId(id);
    tab?.classList.toggle('active', id === 'tool-chains-tab');
    tab?.setAttribute('aria-selected', String(id === 'tool-chains-tab'));
  }
  document.querySelector('.connect-panel')?.classList.add('hidden');
  byId('discovery-summary')?.classList.add('hidden');
  document.querySelector('.rail')?.classList.add('workflows-mode');
  document.querySelector('.rail')?.classList.remove('gallery-mode', 'recipes-mode');
  byId('crumb-tool').textContent = '工具流程';
}

function hideView() {
  byId('tool-chains-view').classList.add('hidden');
  document.querySelector('.rail')?.classList.remove('workflows-mode');
}

function toolListFor(serverId = byId('tool-chains-server').value) {
  return state.tools.filter((tool) => tool.serverId === serverId);
}

function renderServers() {
  const select = byId('tool-chains-server');
  const selected = state.chain.serverId || select.value;
  select.replaceChildren(new Option(state.sessions.length ? '选择已连接的服务器…' : '请先连接 MCP 服务器', ''));
  for (const session of state.sessions) {
    select.append(new Option(session.name || session.id, session.id));
  }
  if (selected && !state.sessions.some(({ id }) => id === selected)) {
    select.append(new Option(`${selected}（未连接）`, selected));
  }
  select.value = selected && [...select.options].some((option) => option.value === selected) ? selected : '';
  if (select.value) state.chain.serverId = select.value;
  renderSteps();
}

function renderSaved(selectedId = state.selectedId) {
  const select = byId('tool-chains-saved');
  select.replaceChildren(new Option('新建工具流程', ''));
  for (const chain of state.chains) select.append(new Option(chain.name, chain.id));
  select.value = state.chains.some(({ id }) => id === selectedId) ? selectedId : '';
  state.selectedId = select.value;
  byId('tool-chains-rename').disabled = !state.selectedId || state.running;
  byId('tool-chains-delete').disabled = !state.selectedId || state.running;
}

function refreshReferenceSteps() {
  const select = byId('tool-chains-reference-step');
  const targetIndex = state.chain.steps.findIndex((step) => step.id === state.activeStepId);
  const previous = targetIndex < 0 ? [] : state.chain.steps.slice(0, targetIndex);
  const selected = select.value;
  select.replaceChildren(new Option(previous.length ? '选择前一步骤…' : '先选择后续步骤', ''));
  for (const [index, step] of previous.entries()) {
    select.append(new Option(`${index + 1}. ${step.tool}`, step.id));
  }
  if (previous.some(({ id }) => id === selected)) select.value = selected;
  else if (previous.length) select.value = previous[0].id;
  byId('tool-chains-insert-reference').disabled = !previous.length;
}

function updateStepCount() {
  const count = state.chain.steps.length;
  byId('tool-chains-step-count').textContent = `${count} 步`;
  byId('tool-chains-add-step').disabled = state.running || !toolListFor().length;
}

function renderSteps() {
  const host = byId('tool-chains-steps');
  host.replaceChildren();
  const tools = toolListFor();
  if (!state.chain.steps.length) {
    host.append(element('p', 'workflow-empty-steps', tools.length ? '添加一个工具调用以开始流程。' : '先连接 MCP 服务器并选择流程使用的服务器。'));
  }

  state.chain.steps.forEach((step, index) => {
    const row = element('article', 'workflow-step-card tool-chain-step');
    row.dataset.stepId = step.id;
    row.tabIndex = 0;
    row.setAttribute('aria-label', `第 ${index + 1} 步 ${step.tool || '未选择工具'}`);
    if (step.id === state.activeStepId) row.classList.add('active');
    row.addEventListener('click', () => {
      state.activeStepId = step.id;
      for (const other of host.querySelectorAll('.tool-chain-step')) other.classList.toggle('active', other === row);
      refreshReferenceSteps();
    });
    row.addEventListener('keydown', (event) => {
      if (event.target === row && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        row.click();
      }
    });

    const head = element('div', 'workflow-step-head');
    const title = element('div', 'workflow-step-title');
    title.append(element('span', 'workflow-step-number', String(index + 1).padStart(2, '0')));
    const titleText = element('div');
    titleText.append(element('strong', '', step.tool || '选择工具'), element('span', 'workflow-step-id', step.id));
    title.append(titleText);
    const controls = element('div', 'workflow-step-controls');
    const remove = element('button', 'workflow-icon-button', '×');
    remove.type = 'button';
    remove.title = '删除步骤';
    remove.setAttribute('aria-label', `删除第 ${index + 1} 步`);
    remove.disabled = state.running;
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      state.chain.steps.splice(index, 1);
      if (state.activeStepId === step.id) state.activeStepId = state.chain.steps[Math.max(0, index - 1)]?.id || '';
      renderSteps();
    });
    controls.append(remove);
    head.append(title, controls);

    const picker = document.createElement('select');
    picker.className = 'workflow-select workflow-step-tool';
    picker.dataset.stepTool = '';
    picker.setAttribute('aria-label', `第 ${index + 1} 步工具`);
    picker.disabled = state.running;
    picker.append(new Option(tools.length ? '选择工具…' : '该服务器没有可用工具', ''));
    for (const tool of tools) picker.append(new Option(tool.name, tool.name));
    if (step.tool && !tools.some(({ name }) => name === step.tool)) picker.append(new Option(`${step.tool}（当前服务器不可用）`, step.tool));
    picker.value = step.tool;
    picker.addEventListener('change', () => {
      step.tool = picker.value;
      const selectedTool = tools.find(({ name }) => name === step.tool);
      if (selectedTool && !Object.keys(step.arguments).length) step.arguments = defaultArguments(selectedTool);
      titleText.querySelector('strong').textContent = step.tool || '选择工具';
    });

    const label = element('div', 'workflow-mapping-label', 'JSON 参数');
    const args = document.createElement('textarea');
    args.className = 'workflow-arguments';
    args.dataset.stepArguments = '';
    args.setAttribute('aria-label', `第 ${index + 1} 步 JSON 参数`);
    args.spellcheck = false;
    args.rows = 5;
    args.disabled = state.running;
    args.value = JSON.stringify(step.arguments ?? {}, null, 2);
    row.append(head, picker, label, args);
    host.append(row);
  });
  refreshReferenceSteps();
  updateStepCount();
}

function defaultArguments(tool) {
  const properties = tool.inputSchema?.properties;
  if (!isRecord(properties)) return {};
  return Object.fromEntries(Object.keys(properties).map((key) => [key, '']));
}

function readSteps() {
  return [...byId('tool-chains-steps').querySelectorAll('.tool-chain-step')].map((row, index) => {
    const tool = row.querySelector('[data-step-tool]').value;
    if (!tool) throw new Error(`请选择第 ${index + 1} 步的工具。`);
    let args;
    try {
      args = JSON.parse(row.querySelector('[data-step-arguments]').value || '{}');
    } catch (error) {
      throw new Error(`第 ${index + 1} 步的参数不是有效 JSON：${error.message}`);
    }
    if (!isRecord(args)) throw new Error(`第 ${index + 1} 步的参数必须是 JSON 对象。`);
    return { id: row.dataset.stepId, tool, arguments: args };
  });
}

function readForm() {
  const name = byId('tool-chains-name').value.trim();
  if (!name) throw new Error('请填写流程名称。');
  const serverId = byId('tool-chains-server').value;
  if (!serverId) throw new Error('请选择一个已连接的 MCP 服务器。');
  const steps = readSteps();
  if (!steps.length) throw new Error('请至少添加一个工具步骤后再保存。');
  state.chain = { ...state.chain, name, serverId, steps };
  return state.chain;
}

function writeDetails() {
  byId('tool-chains-name').value = state.chain.name;
  byId('tool-chains-server').value = state.chain.serverId;
  renderSteps();
}

function addStep() {
  const tools = toolListFor();
  if (!byId('tool-chains-server').value) {
    setNotice('请先选择一个已连接的 MCP 服务器。', true);
    return;
  }
  if (!tools.length) {
    setNotice('当前服务器没有可用工具。', true);
    return;
  }
  if (state.chain.steps.length) {
    try {
      state.chain.steps = readSteps();
    } catch (error) {
      setNotice(error.message, true);
      return;
    }
  }
  const tool = tools[0];
  const step = { id: makeId('step'), tool: tool.name, arguments: defaultArguments(tool) };
  state.chain.steps.push(step);
  state.activeStepId = step.id;
  renderSteps();
}

function insertReference() {
  try {
    const target = byId('tool-chains-reference-target').value.trim();
    const sourceId = byId('tool-chains-reference-step').value;
    const path = byId('tool-chains-reference-path').value.trim();
    if (!target) throw new Error('请填写目标参数名。');
    const activeIndex = state.chain.steps.findIndex((step) => step.id === state.activeStepId);
    if (activeIndex < 0) throw new Error('请先点击目标参数所在的步骤。');
    const sourceIndex = state.chain.steps.findIndex((step) => step.id === sourceId);
    if (sourceIndex < 0 || sourceIndex >= activeIndex) throw new Error('请选择目标步骤之前的步骤。');
    const row = byId('tool-chains-steps').querySelector(`[data-step-id="${CSS.escape(state.activeStepId)}"]`);
    const textarea = row?.querySelector('[data-step-arguments]');
    const args = JSON.parse(textarea?.value || '{}');
    if (!isRecord(args)) throw new Error('目标步骤参数必须是 JSON 对象。');
    args[target] = { $step: sourceId, ...(path ? { path } : {}) };
    textarea.value = JSON.stringify(args, null, 2);
    setNotice(`已将前一步骤的结果引用插入参数“${target}”。`);
  } catch (error) {
    setNotice(error.message, true);
  }
}

async function refreshChains(selectedId = state.selectedId) {
  const payload = await api('/api/tool-chains');
  state.chains = Array.isArray(payload.chains) ? payload.chains : [];
  renderSaved(selectedId);
}

async function refreshContext() {
  const [sessionPayload, catalogPayload] = await Promise.all([
    api('/api/playground/sessions'),
    api('/api/tool-catalog'),
  ]);
  state.sessions = Array.isArray(sessionPayload.sessions) ? sessionPayload.sessions : [];
  state.tools = Array.isArray(catalogPayload.tools) ? catalogPayload.tools : [];
  if (!state.chain.serverId && sessionPayload.activeId) state.chain.serverId = sessionPayload.activeId;
  renderServers();
}

function runStatusLabel(status) {
  return ({ running: '运行中', success: '成功', failed: '失败', pending: '等待中', skipped: '已跳过' })[status] || status;
}

function renderResults(run) {
  const host = byId('tool-chains-results');
  host.replaceChildren();
  if (!run) {
    byId('tool-chains-run-state').textContent = '等待运行';
    host.append(element('div', 'workflow-result-placeholder', '运行流程后可查看每一步发送的参数、调用结果和失败原因。'));
    return;
  }
  byId('tool-chains-run-state').textContent = runStatusLabel(run.status);
  const stepsById = new Map(state.chain.steps.map((step, index) => [step.id, { step, index }]));
  for (const entry of run.steps || []) {
    const metadata = stepsById.get(entry.stepId);
    const card = element('article', 'workflow-output-card tool-chain-result');
    const index = metadata?.index ?? 0;
    card.append(element('div', 'workflow-output-title', `${String(index + 1).padStart(2, '0')} · ${entry.tool} · ${runStatusLabel(entry.status)} (${entry.status})`));
    if (entry.error) card.append(element('p', 'tool-chain-error', entry.error));
    const details = element('details', 'workflow-result-details');
    const summary = element('summary', '', '已发送的参数');
    details.append(summary, element('pre', '', JSON.stringify(entry.arguments ?? {}, null, 2)));
    card.append(details);
    if (entry.result !== undefined) card.append(element('pre', 'workflow-output', JSON.stringify(entry.result, null, 2)));
    host.append(card);
  }
  if (!run.steps?.length) host.append(element('div', 'workflow-result-placeholder', '流程没有返回步骤结果。'));
}

function renderRunState() {
  byId('tool-chains-run').disabled = state.running || !state.selectedId;
  byId('tool-chains-save').disabled = state.running;
  byId('tool-chains-rename').disabled = state.running || !state.selectedId;
  byId('tool-chains-delete').disabled = state.running || !state.selectedId;
  byId('tool-chains-add-step').disabled = state.running || !toolListFor().length;
}

async function saveChain() {
  try {
    const chain = readForm();
    const isUpdate = Boolean(state.selectedId);
    const payload = await api(isUpdate ? `/api/tool-chains/${encodeURIComponent(state.selectedId)}` : '/api/tool-chains', {
      method: isUpdate ? 'PUT' : 'POST', body: chain,
    });
    state.chain = payload.chain;
    state.selectedId = payload.chain.id;
    state.activeStepId = state.chain.steps.at(-1)?.id || '';
    await refreshChains(state.selectedId);
    writeDetails();
    renderRunState();
    setNotice(isUpdate ? '工具流程已保存。' : '工具流程已创建并保存。');
  } catch (error) {
    setNotice(error.message, true);
  }
}

async function renameChain() {
  try {
    if (!state.selectedId) throw new Error('请先选择已保存的工具流程。');
    const name = byId('tool-chains-name').value.trim();
    if (!name) throw new Error('请填写流程名称。');
    const payload = await api(`/api/tool-chains/${encodeURIComponent(state.selectedId)}`, { method: 'PATCH', body: { name } });
    state.chain = payload.chain;
    await refreshChains(state.selectedId);
    setNotice('工具流程已重命名。');
  } catch (error) {
    setNotice(error.message, true);
  }
}

async function deleteChain() {
  try {
    if (!state.selectedId) return;
    await api(`/api/tool-chains/${encodeURIComponent(state.selectedId)}`, { method: 'DELETE' });
    state.selectedId = '';
    startNewChain();
    await refreshChains('');
    setNotice('工具流程已删除。');
  } catch (error) {
    setNotice(error.message, true);
  }
}

async function selectChain(id) {
  if (!id) {
    startNewChain();
    return;
  }
  try {
    const payload = await api(`/api/tool-chains/${encodeURIComponent(id)}`);
    state.chain = payload.chain;
    state.selectedId = payload.chain.id;
    state.activeStepId = state.chain.steps[0]?.id || '';
    writeDetails();
    await refreshContext();
    writeDetails();
    renderResults(state.chain.lastRun);
    renderRunState();
  } catch (error) {
    setNotice(`无法打开工具流程：${error.message}`, true);
  }
}

function startNewChain() {
  state.chain = blankChain();
  state.selectedId = '';
  state.activeStepId = '';
  state.chain.serverId = state.sessions.find(({ id }) => id === byId('tool-chains-server').value)?.id
    || state.sessions[0]?.id || '';
  byId('tool-chains-name').value = state.chain.name;
  renderSaved('');
  renderServers();
  renderResults(undefined);
  renderRunState();
}

async function runChain() {
  try {
    if (!state.selectedId) throw new Error('请先保存工具流程，再运行。');
    state.running = true;
    renderRunState();
    const payload = await api(`/api/tool-chains/${encodeURIComponent(state.selectedId)}/run`, { method: 'POST' });
    state.chain = payload.chain;
    renderResults(payload.chain.lastRun);
    if (payload.chain.lastRun?.status === 'failed') setNotice('流程已运行，但有步骤失败。', true);
    else setNotice('工具流程运行完成。');
    await refreshChains(state.selectedId);
  } catch (error) {
    setNotice(`无法运行工具流程：${error.message}`, true);
  } finally {
    state.running = false;
    renderRunState();
  }
}

async function activate() {
  setView();
  try {
    await Promise.all([refreshContext(), refreshChains(state.selectedId)]);
    renderRunState();
  } catch (error) {
    setNotice(`无法读取工具流程或已连接服务器：${error.message}`, true);
  }
}

function bind() {
  byId('tool-chains-tab').addEventListener('click', () => void activate());
  for (const id of tabIds.filter((id) => id !== 'tool-chains-tab')) byId(id)?.addEventListener('click', hideView);
  byId('tool-chains-server').addEventListener('change', () => {
    state.chain.serverId = byId('tool-chains-server').value;
    renderSteps();
  });
  byId('tool-chains-saved').addEventListener('change', (event) => void selectChain(event.target.value));
  byId('tool-chains-new').addEventListener('click', startNewChain);
  byId('tool-chains-save').addEventListener('click', () => void saveChain());
  byId('tool-chains-rename').addEventListener('click', () => void renameChain());
  byId('tool-chains-delete').addEventListener('click', () => void deleteChain());
  byId('tool-chains-add-step').addEventListener('click', addStep);
  byId('tool-chains-insert-reference').addEventListener('click', insertReference);
  byId('tool-chains-run').addEventListener('click', () => void runChain());
}

bind();
renderSaved('');
renderServers();
renderSteps();
renderResults(undefined);
renderRunState();
void Promise.all([refreshContext(), refreshChains('')]).catch(() => {
  // The connection flow or local storage may still be initializing; opening the tab retries both requests.
});
