const byId = (id) => document.getElementById(id);
const STORAGE_KEY = 'relay.workflows.v1';

const state = {
  tools: [],
  workflow: blankWorkflow(),
  saved: [],
  results: {},
  running: false,
  noticeTimer: 0,
};

function makeId(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`}`;
}

function blankWorkflow() {
  return { id: makeId('workflow'), name: '新建工作流', description: '', inputs: [], steps: [] };
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function loadSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    state.saved = Array.isArray(saved) ? saved.filter(validWorkflow) : [];
  } catch {
    state.saved = [];
  }
  renderSavedWorkflows();
}

function validWorkflow(value) {
  return isObject(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && Array.isArray(value.inputs) && Array.isArray(value.steps);
}

function renderSavedWorkflows(selectedId = state.workflow.id) {
  const select = byId('saved-workflows');
  select.replaceChildren(new Option('未保存的工作流', ''));
  for (const workflow of state.saved) {
    select.append(new Option(workflow.name, workflow.id));
  }
  select.value = state.saved.some(({ id }) => id === selectedId) ? selectedId : '';
}

function setNotice(message, isError = false) {
  const notice = byId('workflow-notice');
  clearTimeout(state.noticeTimer);
  notice.textContent = message;
  notice.classList.toggle('error', isError);
  notice.classList.remove('hidden');
  state.noticeTimer = setTimeout(() => notice.classList.add('hidden'), 4200);
}

async function refreshTools() {
  try {
    const response = await fetch('/api/tools', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`服务器请求失败（HTTP 状态码 ${response.status}）。`);
    const payload = await response.json();
    state.tools = (Array.isArray(payload) ? payload : payload.tools ?? []).filter((tool) => tool && typeof tool.name === 'string');
    renderToolPicker();
    renderSteps();
  } catch (error) {
    setNotice(`无法加载工具：${error.message}`, true);
  }
}

function renderToolPicker() {
  const picker = byId('tool-to-add');
  picker.replaceChildren(new Option(state.tools.length ? '选择工具…' : '暂无可用工具', ''));
  for (const tool of state.tools) picker.append(new Option(tool.name, tool.name));
  byId('add-step').disabled = state.tools.length === 0;
}

function normalizeWorkflow(workflow) {
  return {
    id: workflow.id || makeId('workflow'),
    name: String(workflow.name || '未命名工作流'),
    description: String(workflow.description || ''),
    inputs: (Array.isArray(workflow.inputs) ? workflow.inputs : []).map((input) => ({
      name: String(input.name || ''), label: String(input.label || ''), type: input.type || 'string',
      required: Boolean(input.required), ...(Object.hasOwn(input, 'default') ? { default: input.default } : {}),
      description: String(input.description || ''),
    })),
    steps: (Array.isArray(workflow.steps) ? workflow.steps : []).map((step, index) => ({
      id: String(step.id || makeId(`step${index + 1}`)), tool: String(step.tool || ''),
      arguments: isObject(step.arguments) ? step.arguments : {},
    })),
  };
}

function readDetails() {
  state.workflow.name = byId('workflow-name').value.trim() || '未命名工作流';
  state.workflow.description = byId('workflow-description').value.trim();
}

function writeDetails() {
  byId('workflow-name').value = state.workflow.name;
  byId('workflow-description').value = state.workflow.description || '';
}

function createField(label, input) {
  const wrapper = element('label', 'workflow-field');
  wrapper.append(element('span', '', label));
  wrapper.append(input);
  return wrapper;
}

function renderInputs() {
  const editor = byId('workflow-input-editor');
  const runner = byId('workflow-run-inputs');
  editor.replaceChildren();
  runner.replaceChildren();
  if (!state.workflow.inputs.length) {
    editor.append(element('p', 'workflow-muted', '尚未添加工作流输入项。添加输入项后，可在运行时提供对应值。'));
    runner.append(element('p', 'workflow-muted', '请添加工作流输入项，或在编辑器中设置默认值。'));
    return;
  }
  for (const [index, input] of state.workflow.inputs.entries()) {
    const row = element('div', 'workflow-input-row');
    const name = document.createElement('input');
    name.type = 'text'; name.value = input.name; name.placeholder = 'field_name'; name.maxLength = 50;
    name.setAttribute('aria-label', '输入项名称');
    name.addEventListener('input', () => {
      input.name = name.value.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      name.value = input.name;
      renderSteps(); renderRunInputs(); updateSummary();
    });
    const label = document.createElement('input');
    label.type = 'text'; label.value = input.label || ''; label.placeholder = '标签';
    label.setAttribute('aria-label', '输入项标签');
    label.addEventListener('input', () => { input.label = label.value; renderRunInputs(); });
    const type = document.createElement('select'); type.className = 'workflow-select'; type.setAttribute('aria-label', '输入项类型');
    for (const value of ['string', 'number', 'boolean', 'json']) type.append(new Option(value, value));
    type.value = input.type; type.addEventListener('change', () => { input.type = type.value; renderRunInputs(); });
    const required = document.createElement('input'); required.type = 'checkbox'; required.checked = input.required; required.setAttribute('aria-label', '必填');
    required.addEventListener('change', () => { input.required = required.checked; renderRunInputs(); });
    const requiredLabel = element('label', 'workflow-required'); requiredLabel.append(required, element('span', '', '必填'));
    const remove = element('button', 'workflow-icon-button', '×'); remove.type = 'button'; remove.title = '删除输入项';
    remove.addEventListener('click', () => { state.workflow.inputs.splice(index, 1); renderInputs(); renderSteps(); updateSummary(); });
    row.append(name, label, type, requiredLabel, remove);
    editor.append(row);
  }
  renderRunInputs();
}

function renderRunInputs() {
  const runner = byId('workflow-run-inputs');
  runner.replaceChildren();
  if (!state.workflow.inputs.length) {
    runner.append(element('p', 'workflow-muted', '请添加工作流输入项，或在编辑器中设置默认值。'));
    return;
  }
  for (const input of state.workflow.inputs) {
    const control = inputControl(input, `run-input-${input.name}`);
    runner.append(createField(`${input.label || input.name || '输入项'}${input.required ? ' *' : ''}`, control));
  }
}

function inputControl(input, id) {
  let control;
  if (input.type === 'boolean') {
    control = document.createElement('input'); control.type = 'checkbox'; control.checked = input.default === true;
  } else if (input.type === 'json') {
    control = document.createElement('textarea'); control.rows = 3;
    control.placeholder = 'JSON 值';
    if (input.default !== undefined) control.value = JSON.stringify(input.default, null, 2);
  } else {
    control = document.createElement('input'); control.type = input.type === 'number' ? 'number' : 'text';
    control.placeholder = input.default === undefined ? '' : String(input.default);
    if (input.default !== undefined) control.value = String(input.default);
  }
  control.id = id; control.dataset.workflowInput = input.name;
  return control;
}

function renderSteps() {
  const host = byId('workflow-steps');
  host.replaceChildren();
  byId('workflow-step-count').textContent = `${state.workflow.steps.length} 个步骤`;
  if (!state.workflow.steps.length) {
    host.append(element('div', 'workflow-empty-steps', '请从上方已发现的 MCP 工具中选择一个，添加第一个步骤。'));
    updateSummary();
    return;
  }
  for (const [index, step] of state.workflow.steps.entries()) {
    const card = element('article', 'workflow-step-card');
    const head = element('div', 'workflow-step-head');
    const stepTitle = element('div', 'workflow-step-title');
    stepTitle.append(element('span', 'workflow-step-number', String(index + 1).padStart(2, '0')));
    const titleCopy = element('div', '');
    titleCopy.append(element('strong', '', step.tool || '选择工具'), element('span', 'workflow-step-id', step.id));
    stepTitle.append(titleCopy);
    const controls = element('div', 'workflow-step-controls');
    for (const [label, action, disabled] of [
      ['↑', () => moveStep(index, -1), index === 0], ['↓', () => moveStep(index, 1), index === state.workflow.steps.length - 1],
      ['×', () => removeStep(index), false],
    ]) {
      const button = element('button', 'workflow-icon-button', label); button.type = 'button'; button.disabled = disabled;
      button.title = label === '×' ? '删除步骤' : label === '↑' ? '上移步骤' : '下移步骤'; button.addEventListener('click', action); controls.append(button);
    }
    head.append(stepTitle, controls);
    const tool = document.createElement('select'); tool.className = 'workflow-select workflow-step-tool'; tool.setAttribute('aria-label', `第 ${index + 1} 步的工具`);
    tool.append(new Option('选择工具…', ''));
    for (const available of state.tools) tool.append(new Option(available.name, available.name));
    if (!state.tools.some(({ name }) => name === step.tool) && step.tool) tool.append(new Option(`${step.tool}（不可用）`, step.tool));
    tool.value = step.tool; tool.addEventListener('change', () => { step.tool = tool.value; clearStepResultsFrom(index); renderSteps(); });
    const mappingLabel = element('div', 'workflow-mapping-label'); mappingLabel.append(element('span', '', '参数映射（JSON）'));
    const refs = document.createElement('select'); refs.className = 'workflow-select workflow-reference-picker'; refs.setAttribute('aria-label', '插入值引用');
    refs.append(new Option('插入值引用…', ''));
    for (const input of state.workflow.inputs.filter((item) => item.name)) refs.append(new Option(`输入项：${input.label || input.name}`, JSON.stringify({ '$input': input.name })));
    for (const prior of state.workflow.steps.slice(0, index)) refs.append(new Option(`步骤 ${state.workflow.steps.indexOf(prior) + 1}：${prior.tool} 的结果`, JSON.stringify({ '$step': prior.id })));
    refs.addEventListener('change', () => {
      if (!refs.value) return;
      const reference = JSON.parse(refs.value);
      try {
        const object = JSON.parse(toolArguments.value || '{}');
        if (!isObject(object)) throw new Error('参数必须是 JSON 对象。');
        const target = Object.keys(object)[0] || 'value';
        if (reference.$step) reference.path = 'structuredContent.foo';
        object[target] = reference;
        toolArguments.value = JSON.stringify(object, null, 2);
        step.argumentsText = toolArguments.value;
        toolArguments.classList.remove('invalid');
      } catch { setNotice('当前参数映射不是有效的 JSON。请修正后再插入值引用。', true); }
      refs.value = '';
    });
    const toolArguments = document.createElement('textarea'); toolArguments.className = 'workflow-arguments'; toolArguments.rows = 5; toolArguments.spellcheck = false;
    toolArguments.setAttribute('aria-label', `第 ${index + 1} 步的参数映射`);
    toolArguments.value = step.argumentsText ?? JSON.stringify(step.arguments || {}, null, 2);
    toolArguments.addEventListener('change', () => {
      try {
        const parsed = JSON.parse(toolArguments.value || '{}');
        if (!isObject(parsed)) throw new Error('参数必须是 JSON 对象。');
        step.arguments = parsed; toolArguments.classList.remove('invalid');
      } catch { toolArguments.classList.add('invalid'); }
      updateSummary();
    });
    toolArguments.addEventListener('input', () => { step.argumentsText = toolArguments.value; });
    const refTip = element('p', 'workflow-help', '使用 {"$input":"name"} 引用输入项，或使用 {"$step":"step-id","path":"structuredContent.foo"} 引用之前步骤的结果。普通 JSON 值会按原值传递。');
    const stepResult = state.results[step.id];
    const rerun = element('button', 'workflow-button small secondary', stepResult ? '重新运行步骤' : '运行步骤'); rerun.type = 'button';
    rerun.disabled = state.running || !step.tool || state.workflow.steps.slice(0, index).some((previous) => !state.results[previous.id]);
    rerun.addEventListener('click', () => runStepAt(index));
    if (index > 0 && !state.results[step.id] && state.workflow.steps.slice(0, index).some((previous) => !state.results[previous.id])) rerun.title = '请先运行前面的步骤。';
    card.append(head, tool, mappingLabel, refs, toolArguments, refTip, rerun);
    if (stepResult) card.append(renderResult(stepResult, true));
    host.append(card);
  }
  updateSummary();
}

function moveStep(index, direction) {
  const target = index + direction;
  [state.workflow.steps[index], state.workflow.steps[target]] = [state.workflow.steps[target], state.workflow.steps[index]];
  state.results = {};
  renderSteps(); renderResults();
}

function removeStep(index) {
  const [removed] = state.workflow.steps.splice(index, 1);
  delete state.results[removed.id];
  for (const step of state.workflow.steps) {
    if (JSON.stringify(step.arguments).includes(removed.id)) delete state.results[step.id];
  }
  renderSteps(); renderResults();
}

function clearStepResultsFrom(index) {
  for (const step of state.workflow.steps.slice(index)) delete state.results[step.id];
  renderResults();
}

function updateSummary() {
  readDetails();
  const steps = state.workflow.steps.map(({ tool }) => tool || '未选择工具');
  const lead = state.workflow.description ? `${state.workflow.description} ` : '';
  const sequence = steps.length ? steps.join(' → ') : '';
  const inputs = state.workflow.inputs.map((input) => input.label || input.name).filter(Boolean);
  byId('workflow-summary').textContent = steps.length
    ? `${lead}${state.workflow.name}：${sequence}。${inputs.length ? `运行时可提供以下输入项：${inputs.join('、')}。` : ''}`
    : '添加工具步骤以查看工作流说明。';
}

function readRunInputs() {
  const values = {};
  for (const input of state.workflow.inputs) {
    if (!input.name) throw new Error('请为每个工作流输入项填写名称。');
    const control = document.querySelector(`[data-workflow-input="${CSS.escape(input.name)}"]`);
    if (!control) continue;
    if (input.type === 'boolean') values[input.name] = control.checked;
    else if (input.type === 'number') {
      if (!control.value && input.required && input.default === undefined) throw new Error(`请输入${input.label || input.name}。`);
      if (!control.value && !input.required && input.default === undefined) continue;
      const number = Number(control.value);
      if (!Number.isFinite(number)) throw new Error(`${input.label || input.name}必须是数字。`);
      values[input.name] = control.value === '' && input.default !== undefined ? input.default : number;
    } else if (input.type === 'json') {
      if (!control.value && input.required && input.default === undefined) throw new Error(`请输入${input.label || input.name}。`);
      if (!control.value && !input.required && input.default === undefined) continue;
      try { values[input.name] = control.value ? JSON.parse(control.value) : input.default; }
      catch { throw new Error(`${input.label || input.name}必须是有效的 JSON。`); }
    } else if (control.value !== '') values[input.name] = control.value;
    else if (input.default !== undefined) values[input.name] = input.default;
    else if (input.required) throw new Error(`请输入${input.label || input.name}。`);
  }
  return values;
}

function parseMappings() {
  for (const step of state.workflow.steps) {
    const raw = step.argumentsText ?? JSON.stringify(step.arguments || {});
    let parsed;
    try { parsed = JSON.parse(raw || '{}'); }
    catch { throw new Error(`步骤“${step.tool}”的参数映射包含无效 JSON。`); }
    if (!isObject(parsed)) throw new Error(`步骤“${step.tool}”的参数必须是 JSON 对象。`);
    step.arguments = parsed;
    delete step.argumentsText;
  }
}

async function runAll() {
  if (!state.workflow.steps.length) { setNotice('请先添加至少一个工具步骤。', true); return; }
  try {
    readDetails(); parseMappings();
    const inputs = readRunInputs();
    state.results = {}; renderSteps(); renderResults();
    setRunning(true, '正在运行');
    for (let i = 0; i < state.workflow.steps.length; i += 1) {
      await executeStep(i, inputs);
    }
    setRunning(false, '已完成');
  } catch (error) {
    setRunning(false, '出错'); setNotice(error.message, true);
  }
}

async function runStepAt(index) {
  try {
    readDetails(); parseMappings();
    const inputs = readRunInputs();
    const prior = state.workflow.steps.slice(0, index);
    const missing = prior.find((step) => !state.results[step.id]);
    if (missing) throw new Error(`请先运行步骤“${missing.tool}”，再重新运行当前步骤。`);
    for (const later of state.workflow.steps.slice(index)) delete state.results[later.id];
    renderSteps(); renderResults(); setRunning(true, `正在运行第 ${index + 1} 步`);
    await executeStep(index, inputs);
    setRunning(false, `第 ${index + 1} 步已完成`);
  } catch (error) { setRunning(false, '出错'); setNotice(error.message, true); }
}

async function executeStep(index, inputs) {
  const step = state.workflow.steps[index];
  if (!step.tool) throw new Error(`请选择第 ${index + 1} 步要使用的工具。`);
  const priorResults = Object.fromEntries(state.workflow.steps.slice(0, index).map((prior) => [prior.id, state.results[prior.id].result]));
  setRunning(true, `正在运行第 ${index + 1} 步，共 ${state.workflow.steps.length} 步`);
  const response = await fetch('/api/workflows/run-step', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ workflow: state.workflow, stepId: step.id, inputs, priorResults }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `第 ${index + 1} 步请求失败（HTTP ${response.status}）。`);
  state.results[step.id] = { arguments: payload.arguments ?? step.arguments, result: payload.result, completedAt: new Date().toISOString() };
  renderSteps(); renderResults();
  if (payload.result?.isError) throw new Error(`步骤“${step.tool}”返回了工具错误。`);
}

function setRunning(running, label) {
  state.running = running;
  byId('workflow-run-state').textContent = label;
  byId('run-workflow').disabled = running;
  byId('save-workflow').disabled = running;
  renderSteps();
}

function renderResult(entry, compact = false) {
  const result = element('div', `workflow-step-result${compact ? ' compact' : ''}`);
  const heading = element('div', 'workflow-result-caption', `完成时间：${new Date(entry.completedAt).toLocaleTimeString()}`);
  const args = element('details', 'workflow-result-details');
  const summary = element('summary', '', '已发送的参数');
  args.append(summary, element('pre', '', JSON.stringify(entry.arguments, null, 2)));
  const output = element('pre', 'workflow-output', JSON.stringify(entry.result, null, 2));
  result.append(heading, args, output);
  return result;
}

function renderResults() {
  const host = byId('workflow-results'); host.replaceChildren();
  const results = state.workflow.steps.filter((step) => state.results[step.id]);
  if (!results.length) {
    host.append(element('div', 'workflow-result-placeholder', '运行工作流后即可查看各工具的结果。'));
    return;
  }
  for (const [index, step] of state.workflow.steps.entries()) {
    const entry = state.results[step.id];
    if (!entry) continue;
    const card = element('article', 'workflow-output-card');
    card.append(element('div', 'workflow-output-title', `${String(index + 1).padStart(2, '0')} · ${step.tool}`));
    card.append(renderResult(entry)); host.append(card);
  }
}

function addInput() {
  state.workflow.inputs.push({ name: `input_${state.workflow.inputs.length + 1}`, label: '', type: 'string', required: false });
  renderInputs(); renderSteps(); updateSummary();
}

function addStep() {
  const tool = byId('tool-to-add').value;
  if (!tool) { setNotice('请先选择一个已发现的工具。', true); return; }
  const metadata = state.tools.find(({ name }) => name === tool);
  const args = {};
  for (const key of Object.keys(metadata?.inputSchema?.properties ?? {})) args[key] = '';
  state.workflow.steps.push({ id: makeId('step'), tool, arguments: args });
  byId('tool-to-add').value = '';
  renderSteps(); updateSummary();
}

function saveWorkflow() {
  try {
    readDetails(); parseMappings();
    if (!state.workflow.steps.length) throw new Error('请至少添加一个工具步骤后再保存。');
    if (state.workflow.inputs.some((input) => !input.name)) throw new Error('请为每个工作流输入项填写名称后再保存。');
    const saved = { ...state.workflow, updatedAt: new Date().toISOString() };
    const index = state.saved.findIndex(({ id }) => id === saved.id);
    if (index < 0) state.saved.push(saved); else state.saved[index] = saved;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.saved));
    renderSavedWorkflows(saved.id); setNotice('工作流已保存在此浏览器中。');
  } catch (error) { setNotice(error.message, true); }
}

function chooseWorkflow(id) {
  if (!id) return;
  const saved = state.saved.find((workflow) => workflow.id === id);
  if (!saved) return;
  state.workflow = normalizeWorkflow(saved); state.results = {};
  writeDetails(); renderInputs(); renderSteps(); renderResults(); updateSummary();
  setNotice(`已加载“${state.workflow.name}”。`);
}

function exportWorkflow() {
  try {
    readDetails(); parseMappings();
    const exported = { ...state.workflow, summary: byId('workflow-summary').textContent };
    const blob = new Blob([`${JSON.stringify(exported, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a');
    link.href = url; link.download = `${state.workflow.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'workflow'}.json`;
    link.click(); URL.revokeObjectURL(url); setNotice('工作流 JSON 已导出。');
  } catch (error) { setNotice(error.message, true); }
}

async function importWorkflow(file) {
  try {
    const imported = JSON.parse(await file.text());
    if (!validWorkflow(imported)) throw new Error('文件中必须包含带有名称、输入项和步骤的工作流。');
    state.workflow = normalizeWorkflow(imported); state.results = {};
    writeDetails(); renderInputs(); renderSteps(); renderResults(); updateSummary();
    renderSavedWorkflows(''); setNotice(`已导入“${state.workflow.name}”。保存后可将其保留在此浏览器中。`);
  } catch (error) { setNotice(`无法导入工作流：${error.message}`, true); }
  finally { byId('workflow-file').value = ''; }
}

function startNewWorkflow() {
  state.workflow = blankWorkflow(); state.results = {};
  writeDetails(); renderInputs(); renderSteps(); renderResults(); renderSavedWorkflows(''); updateSummary();
}

function activateTabs() {
  const explorerTab = byId('explorer-tab'); const workflowsTab = byId('workflows-tab'); const recipesTab = byId('tool-recipes-tab');
  const galleryTab = byId('gallery-tab'); const galleryView = byId('artifact-gallery-view');
  const workflowView = byId('workflow-view'); const toolView = byId('tool-view'); const empty = byId('empty-state');
  const connectionPanel = document.querySelector('.connect-panel'); const discoverySummary = byId('discovery-summary');
  const catalogView = byId('catalog-view');
  const rail = document.querySelector('.rail');
  explorerTab.addEventListener('click', () => {
    explorerTab.classList.add('active'); workflowsTab.classList.remove('active'); recipesTab.classList.remove('active'); galleryTab.classList.remove('active');
    explorerTab.setAttribute('aria-selected', 'true'); workflowsTab.setAttribute('aria-selected', 'false'); recipesTab.setAttribute('aria-selected', 'false'); galleryTab.setAttribute('aria-selected', 'false');
    workflowView.classList.add('hidden'); byId('tool-recipe-view').classList.add('hidden'); galleryView.classList.add('hidden'); rail.classList.remove('workflows-mode', 'gallery-mode');
    connectionPanel.classList.remove('hidden'); discoverySummary.classList.remove('hidden');
    const activeCatalog = document.querySelector('.rail-tab.active')?.dataset.catalog;
    if (activeCatalog && activeCatalog !== 'tools') {
      empty.classList.add('hidden'); toolView.classList.add('hidden'); catalogView.classList.remove('hidden');
    } else if (document.querySelector('.tool-item.active')) { empty.classList.add('hidden'); toolView.classList.remove('hidden'); }
    else { toolView.classList.add('hidden'); catalogView.classList.add('hidden'); empty.classList.remove('hidden'); }
  });
  workflowsTab.addEventListener('click', () => {
    workflowsTab.classList.add('active'); explorerTab.classList.remove('active'); recipesTab.classList.remove('active'); galleryTab.classList.remove('active');
    workflowsTab.setAttribute('aria-selected', 'true'); explorerTab.setAttribute('aria-selected', 'false'); recipesTab.setAttribute('aria-selected', 'false'); galleryTab.setAttribute('aria-selected', 'false');
    empty.classList.add('hidden'); toolView.classList.add('hidden'); catalogView.classList.add('hidden'); galleryView.classList.add('hidden'); byId('tool-recipe-view').classList.add('hidden');
    connectionPanel.classList.add('hidden'); discoverySummary.classList.add('hidden');
    workflowView.classList.remove('hidden'); rail.classList.remove('gallery-mode'); rail.classList.add('workflows-mode');
    byId('crumb-tool').textContent = '工作流';
    void refreshTools();
  });
}

function bind() {
  activateTabs();
  byId('workflow-name').addEventListener('input', updateSummary);
  byId('workflow-description').addEventListener('input', updateSummary);
  byId('add-input').addEventListener('click', addInput);
  byId('add-step').addEventListener('click', addStep);
  byId('save-workflow').addEventListener('click', saveWorkflow);
  byId('new-workflow').addEventListener('click', startNewWorkflow);
  byId('export-workflow').addEventListener('click', exportWorkflow);
  byId('import-workflow').addEventListener('click', () => byId('workflow-file').click());
  byId('workflow-file').addEventListener('change', (event) => { const file = event.target.files?.[0]; if (file) void importWorkflow(file); });
  byId('saved-workflows').addEventListener('change', (event) => chooseWorkflow(event.target.value));
  byId('run-workflow').addEventListener('click', runAll);
  document.addEventListener('click', (event) => {
    if (event.target.closest('#refresh-button')) void refreshTools();
    if (event.target.closest('.tool-item') && (byId('workflows-tab').classList.contains('active') || byId('tool-recipes-tab').classList.contains('active'))) byId('explorer-tab').click();
  });
}

loadSaved();
state.workflow = blankWorkflow();
writeDetails();
renderInputs();
renderSteps();
renderResults();
bind();
void refreshTools();
