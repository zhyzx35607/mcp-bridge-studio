const byId = (id) => document.getElementById(id);
const LEGACY_STORAGE_KEY = 'relay.tool-recipes.v1';
const state = {
  tools: [],
  recipe: blankRecipe(),
  saved: [],
  results: {},
  running: false,
  resolveConfirmation: null,
  noticeTimer: 0,
};

function makeId(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`}`;
}

function blankRecipe() {
  return { id: makeId('recipe'), name: '新建配方', description: '', inputs: [], steps: [] };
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

async function api(url, body, method = 'POST') {
  const response = await fetch(url, {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `服务器返回 HTTP ${response.status}。`);
  return payload;
}

function setNotice(message, isError = false) {
  const notice = byId('tool-recipe-notice');
  clearTimeout(state.noticeTimer);
  notice.textContent = message;
  notice.classList.toggle('error', isError);
  notice.classList.remove('hidden');
  state.noticeTimer = setTimeout(() => notice.classList.add('hidden'), 4200);
}

function readDetails() {
  state.recipe.name = byId('recipe-name').value.trim() || '未命名配方';
  state.recipe.description = byId('recipe-description').value.trim();
}

function writeDetails() {
  byId('recipe-name').value = state.recipe.name;
  byId('recipe-description').value = state.recipe.description || '';
}

function validRecipe(value) {
  return isObject(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && Array.isArray(value.inputs) && Array.isArray(value.steps);
}

function normalizeRecipe(recipe) {
  return {
    id: recipe.id || makeId('recipe'),
    name: String(recipe.name || '未命名配方'),
    description: String(recipe.description || ''),
    inputs: (Array.isArray(recipe.inputs) ? recipe.inputs : []).map((input) => ({
      name: String(input.name || ''),
      label: String(input.label || ''),
      type: ['string', 'number', 'boolean', 'json'].includes(input.type) ? input.type : 'string',
      required: Boolean(input.required),
      ...(Object.hasOwn(input, 'default') ? { default: input.default } : {}),
    })),
    steps: (Array.isArray(recipe.steps) ? recipe.steps : []).map((step, index) => ({
      id: String(step.id || makeId(`step${index + 1}`)),
      tool: String(step.tool || ''),
      arguments: isObject(step.arguments) ? step.arguments : {},
    })),
  };
}

function renderSavedRecipes(selectedId = state.recipe.id) {
  const select = byId('saved-recipes');
  select.replaceChildren(new Option('打开已保存的配方…', ''));
  for (const recipe of state.saved) select.append(new Option(recipe.name, recipe.id));
  select.value = state.saved.some(({ id }) => id === selectedId) ? selectedId : '';
}

async function refreshSavedRecipes(selectedId = state.recipe.id) {
  try {
    const response = await fetch('/api/tool-recipes', { headers: { Accept: 'application/json' } });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `服务器返回 HTTP ${response.status}。`);
    state.saved = Array.isArray(payload.recipes) ? payload.recipes.filter(validRecipe).map(normalizeRecipe) : [];
    await migrateLegacyRecipes();
    renderSavedRecipes(selectedId);
  } catch (error) {
    setNotice(`无法读取已保存的配方。${error.message}`, true);
  }
}

async function migrateLegacyRecipes() {
  let legacyRecipes;
  try {
    legacyRecipes = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY) || '[]');
  } catch {
    return;
  }
  if (!Array.isArray(legacyRecipes)) return;

  const storedIds = new Set(state.saved.map((recipe) => recipe.id));
  const remaining = [];
  for (const recipe of legacyRecipes) {
    if (!validRecipe(recipe) || recipe.steps.length === 0) {
      remaining.push(recipe);
      continue;
    }
    if (storedIds.has(recipe.id)) continue;
    try {
      const payload = await api('/api/tool-recipes', { recipe });
      state.saved.push(normalizeRecipe(payload.recipe));
      storedIds.add(recipe.id);
    } catch {
      remaining.push(recipe);
    }
  }
  try {
    if (remaining.length) localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(remaining));
    else localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // The server copy is authoritative once migration succeeds.
  }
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
    setNotice(`请先连接 MCP 服务器以选择工具。${error.message}`, true);
  }
}

function renderToolPicker() {
  const picker = byId('recipe-tool-picker');
  picker.replaceChildren(new Option(state.tools.length ? '选择工具…' : '暂无可用工具', ''));
  for (const tool of state.tools) picker.append(new Option(tool.name, tool.name));
  byId('recipe-add-step').disabled = state.tools.length === 0 || state.running;
}

function createField(label, input) {
  const wrapper = element('label', 'workflow-field');
  wrapper.append(element('span', '', label), input);
  return wrapper;
}

function renderInputs() {
  const editor = byId('recipe-input-editor');
  editor.replaceChildren();
  if (!state.recipe.inputs.length) editor.append(element('p', 'workflow-muted', '尚未添加输入。可添加运行时填写的值。'));

  state.recipe.inputs.forEach((input, index) => {
    const row = element('div', 'workflow-input-row recipe-input-row');
    const name = document.createElement('input');
    name.type = 'text'; name.value = input.name; name.placeholder = '输入名称'; name.maxLength = 50;
    name.setAttribute('aria-label', '配方输入名称');
    name.addEventListener('change', () => {
      invalidateResultsFrom(0, false);
      const previousName = input.name;
      input.name = name.value.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      name.value = input.name;
      renameInputReferences(previousName, input.name);
      renderInputs(); renderSteps();
    });
    const label = document.createElement('input');
    label.type = 'text'; label.value = input.label; label.placeholder = '显示名称';
    label.setAttribute('aria-label', '配方输入显示名称');
    label.addEventListener('input', () => { input.label = label.value; renderRunInputs(); renderSteps(); });
    const type = document.createElement('select');
    type.className = 'workflow-select'; type.setAttribute('aria-label', '配方输入类型');
    for (const [value, label] of [['string', '文本'], ['number', '数字'], ['boolean', '布尔值'], ['json', 'JSON']]) type.append(new Option(label, value));
    type.value = input.type;
    type.addEventListener('change', () => {
      invalidateResultsFrom(0, false);
      input.type = type.value;
      renderRunInputs();
    });
    const required = document.createElement('input');
    required.type = 'checkbox'; required.checked = input.required; required.setAttribute('aria-label', '必填输入');
    required.addEventListener('change', () => {
      invalidateResultsFrom(0, false);
      input.required = required.checked;
      renderRunInputs();
    });
    const requiredLabel = element('label', 'workflow-required'); requiredLabel.append(required, element('span', '', '必填'));
    const remove = element('button', 'workflow-icon-button', '×');
    remove.type = 'button'; remove.title = '删除配方输入';
    remove.addEventListener('click', () => {
      invalidateResultsFrom(0, false);
      removeInputReferences(input.name);
      state.recipe.inputs.splice(index, 1);
      renderInputs(); renderSteps();
    });
    row.append(name, label, type, requiredLabel, remove);
    editor.append(row);
  });
  renderRunInputs();
}

function inputControl(input, id) {
  let control;
  if (input.type === 'boolean') {
    control = document.createElement('input'); control.type = 'checkbox'; control.checked = input.default === true;
  } else if (input.type === 'json') {
    control = document.createElement('textarea'); control.rows = 3; control.placeholder = 'JSON 值';
    if (input.default !== undefined) control.value = JSON.stringify(input.default, null, 2);
  } else {
    control = document.createElement('input'); control.type = input.type === 'number' ? 'number' : 'text';
    control.placeholder = input.default === undefined ? '' : String(input.default);
    if (input.default !== undefined) control.value = String(input.default);
  }
  control.id = id; control.dataset.recipeInput = input.name;
  return control;
}

function renderRunInputs() {
  const runner = byId('recipe-run-inputs');
  runner.replaceChildren();
  if (!state.recipe.inputs.length) {
    runner.append(element('p', 'workflow-muted', '可添加命名输入，在运行配方时填写。'));
    return;
  }
  for (const input of state.recipe.inputs) {
    const control = inputControl(input, `recipe-input-${input.name}`);
    control.addEventListener('input', () => invalidateResultsFrom(0, false));
    control.addEventListener('change', () => invalidateResultsFrom(0, false));
    runner.append(createField(`${input.label || input.name}${input.required ? ' *' : ''}`, control));
  }
}

function getSchemaProperties(tool) {
  const properties = tool?.inputSchema?.properties;
  return isObject(properties) ? properties : {};
}

function isReference(value) {
  return isObject(value) && (Object.hasOwn(value, '$input') || Object.hasOwn(value, '$step'));
}

function renameInputReferences(previousName, nextName) {
  if (!previousName || !nextName || previousName === nextName) return;
  for (const step of state.recipe.steps) {
    for (const value of Object.values(step.arguments)) {
      if (isObject(value) && value.$input === previousName) value.$input = nextName;
    }
  }
}

function removeInputReferences(inputName) {
  for (const step of state.recipe.steps) {
    for (const [name, value] of Object.entries(step.arguments)) {
      if (isObject(value) && value.$input === inputName) delete step.arguments[name];
    }
  }
}

function setLiteralControl(control, schema, value) {
  if (schema.type === 'boolean') control.checked = value === true;
  else if (schema.type === 'object' || schema.type === 'array') control.value = value === undefined ? '' : JSON.stringify(value, null, 2);
  else control.value = value === undefined || value === null ? '' : String(value);
}

function readLiteralControl(control, schema, tool, argumentName) {
  if (schema.type === 'boolean') return control.checked;
  if (schema.type === 'number' || schema.type === 'integer') {
    if (control.value === '') return '';
    const value = Number(control.value);
    if (!Number.isFinite(value)) throw new Error(`${tool} 的参数 ${argumentName} 必须是数字。`);
    return value;
  }
  if (schema.type === 'object' || schema.type === 'array') {
    if (!control.value.trim()) return schema.type === 'array' ? [] : {};
    let value;
    try { value = JSON.parse(control.value); } catch { throw new Error(`${tool} 的参数 ${argumentName} 必须是有效的 JSON。`); }
    if (schema.type === 'array' ? !Array.isArray(value) : !isObject(value)) {
      const expectedType = schema.type === 'array' ? '数组' : '对象';
      throw new Error(`${tool} 的参数 ${argumentName} 必须是 JSON ${expectedType}。`);
    }
    return value;
  }
  return control.value;
}

function schemaOutputPaths(schema, prefix = 'structuredContent') {
  const properties = isObject(schema?.properties) ? schema.properties : {};
  const paths = [];
  for (const [name, property] of Object.entries(properties)) {
    const fieldPath = `${prefix}.${name}`;
    paths.push(fieldPath);
    if (isObject(property) && isObject(property.properties)) paths.push(...schemaOutputPaths(property, fieldPath));
    else if (isObject(property?.items) && isObject(property.items.properties)) paths.push(...schemaOutputPaths(property.items, `${fieldPath}.0`));
  }
  return paths;
}

function observedOutputPaths(value, prefix = '', depth = 0, paths = []) {
  if (depth > 4 || paths.length >= 40) return paths;
  if (Array.isArray(value)) {
    value.slice(0, 5).forEach((child, index) => {
      const fieldPath = prefix ? `${prefix}.${index}` : String(index);
      paths.push(fieldPath);
      if (isObject(child) || Array.isArray(child)) observedOutputPaths(child, fieldPath, depth + 1, paths);
    });
    return paths;
  }
  if (!isObject(value)) return paths;
  for (const [name, child] of Object.entries(value)) {
    if (name === 'data' || name === '__proto__') continue;
    const fieldPath = prefix ? `${prefix}.${name}` : name;
    paths.push(fieldPath);
    if (isObject(child) || Array.isArray(child)) observedOutputPaths(child, fieldPath, depth + 1, paths);
  }
  return paths;
}

function outputPaths(priorStep) {
  const tool = state.tools.find((candidate) => candidate.name === priorStep.tool);
  const paths = schemaOutputPaths(tool?.outputSchema);
  const result = state.results[priorStep.id]?.result;
  if (result) paths.push(...observedOutputPaths(result));
  return [...new Set(paths)];
}

function invalidateResultsFrom(index, redrawSteps = true) {
  let invalidated = false;
  for (const step of state.recipe.steps.slice(index)) {
    if (state.results[step.id]) invalidated = true;
    delete state.results[step.id];
  }
  if (!invalidated) return;

  if (redrawSteps) {
    renderSteps();
  } else {
    byId('recipe-steps').querySelectorAll('.recipe-step-card').forEach((card, cardIndex) => {
      if (cardIndex < index) return;
      card.querySelector('.recipe-call-result')?.remove();
      const runButton = card.querySelector('.recipe-run-step');
      if (runButton) runButton.textContent = '运行此步骤';
    });
  }
  byId('recipe-run-state').textContent = '参数已更改，请重新运行';
  renderResults();
}

function createArgumentControl(schema, value) {
  let control;
  if (schema.type === 'boolean') {
    control = document.createElement('input'); control.type = 'checkbox';
  } else if (schema.type === 'object' || schema.type === 'array') {
    control = document.createElement('textarea'); control.rows = 2; control.spellcheck = false;
  } else {
    control = document.createElement('input');
    control.type = schema.type === 'number' || schema.type === 'integer' ? 'number' : 'text';
  }
  control.className = 'recipe-argument-value';
  control.setAttribute('aria-label', '参数值');
  setLiteralControl(control, schema, value);
  return control;
}

function renderSteps() {
  const host = byId('recipe-steps');
  host.replaceChildren();
  byId('recipe-step-count').textContent = `${state.recipe.steps.length} 步`;
  if (!state.recipe.steps.length) {
    host.append(element('div', 'workflow-empty-steps', '从上方已连接的工具中添加第一步。'));
    return;
  }

  state.recipe.steps.forEach((step, index) => {
    const entry = state.results[step.id];
    const card = element('article', `workflow-step-card recipe-step-card${entry?.status === 'failed' ? ' failed' : ''}`);
    const head = element('div', 'workflow-step-head');
    const title = element('div', 'workflow-step-title');
    title.append(element('span', 'workflow-step-number', String(index + 1).padStart(2, '0')));
    title.append(element('strong', '', step.tool || '选择工具'));
    if (entry) title.append(element('span', `recipe-step-status ${entry.status || 'success'}`, statusLabel(entry.status)));
    const remove = element('button', 'workflow-icon-button', '×');
    remove.type = 'button'; remove.title = '删除配方步骤'; remove.disabled = state.running;
    remove.addEventListener('click', () => { state.recipe.steps.splice(index, 1); state.results = {}; renderSteps(); renderToolPicker(); renderResults(); });
    head.append(title, remove);
    const toolPicker = document.createElement('select');
    toolPicker.className = 'workflow-select workflow-step-tool';
    toolPicker.setAttribute('aria-label', `第 ${index + 1} 步的工具`);
    toolPicker.append(new Option('选择工具…', ''));
    for (const tool of state.tools) toolPicker.append(new Option(tool.name, tool.name));
    if (step.tool && !state.tools.some((tool) => tool.name === step.tool)) toolPicker.append(new Option(`${step.tool}（当前不可用）`, step.tool));
    toolPicker.value = step.tool;
    toolPicker.disabled = state.running;
    toolPicker.addEventListener('change', () => {
      step.tool = toolPicker.value;
      step.arguments = {};
      state.results = {};
      renderSteps(); renderResults();
    });
    card.append(head, toolPicker);

    const tool = state.tools.find((candidate) => candidate.name === step.tool);
    const properties = getSchemaProperties(tool);
    const required = new Set(Array.isArray(tool?.inputSchema?.required) ? tool.inputSchema.required : []);
    const argumentsHost = element('div', 'recipe-argument-list');
    for (const [name, schemaValue] of Object.entries(properties)) {
      const schema = isObject(schemaValue) ? schemaValue : {};
      const row = element('div', 'recipe-argument-row');
      const label = element('label', 'recipe-argument-label', `${name}${required.has(name) ? ' *' : ''}`);
      const storedValue = Object.hasOwn(step.arguments, name) ? step.arguments[name] : '';
      const source = document.createElement('select');
      source.className = 'workflow-select recipe-source-picker';
      source.setAttribute('aria-label', `参数 ${name} 的取值方式`);
      source.append(new Option('固定值', 'literal'));
      for (const input of state.recipe.inputs.filter((candidate) => candidate.name)) {
        const reference = { $input: input.name };
        source.append(new Option(`输入 · ${input.label || input.name}`, JSON.stringify(reference)));
      }
      for (const prior of state.recipe.steps.slice(0, index)) {
        for (const fieldPath of outputPaths(prior)) {
          const reference = { $step: prior.id, path: fieldPath };
          source.append(new Option(`第 ${state.recipe.steps.indexOf(prior) + 1} 步 · ${fieldPath}`, JSON.stringify(reference)));
        }
      }
      source.value = isReference(storedValue) ? JSON.stringify(storedValue) : 'literal';
      const control = createArgumentControl(schema, isReference(storedValue) ? '' : storedValue);
      control.disabled = isReference(storedValue) || state.running;
      source.disabled = state.running;
      source.addEventListener('change', () => {
        invalidateResultsFrom(index, false);
        if (source.value === 'literal') {
          step.arguments[name] = readLiteralControl(control, schema, step.tool, name);
          control.disabled = state.running;
        } else {
          step.arguments[name] = JSON.parse(source.value);
          control.disabled = true;
        }
        renderSteps();
      });
      control.addEventListener('input', () => {
        if (source.value !== 'literal') return;
        invalidateResultsFrom(index, false);
        try { step.arguments[name] = readLiteralControl(control, schema, step.tool, name); }
        catch { /* The run reports invalid values without losing what the user typed. */ }
      });
      control.addEventListener('change', () => {
        if (source.value === 'literal') {
          invalidateResultsFrom(index, false);
          try { step.arguments[name] = readLiteralControl(control, schema, step.tool, name); }
          catch (error) { setNotice(error.message, true); }
        }
      });
      label.htmlFor = control.id = `recipe-step-${index}-${name}`;
      row.append(label, control, source);
      argumentsHost.append(row);
    }
    if (!Object.keys(properties).length) {
      argumentsHost.append(element('p', 'workflow-muted', step.tool ? '此工具未提供输入结构。' : '选择工具后可查看参数。'));
    }
    const runStep = element('button', 'workflow-button small secondary recipe-run-step', entry ? '重跑此步骤' : '运行此步骤');
    runStep.type = 'button'; runStep.disabled = state.running || !step.tool || state.recipe.steps.length === 0;
    runStep.addEventListener('click', () => runStepAt(index));
    card.append(argumentsHost, runStep);
    if (entry) card.append(renderResult(entry));
    host.append(card);
  });
}

function readRunInputs() {
  const values = {};
  for (const input of state.recipe.inputs) {
    if (!input.name) throw new Error('请填写配方输入名称。');
    const control = document.querySelector(`[data-recipe-input="${CSS.escape(input.name)}"]`);
    if (!control) continue;
    if (input.type === 'boolean') values[input.name] = control.checked;
    else if (input.type === 'number') {
      if (!control.value && input.required && input.default === undefined) throw new Error(`请填写${input.label || input.name}。`);
      if (!control.value && !input.required && input.default === undefined) continue;
      const number = Number(control.value);
      if (!Number.isFinite(number)) throw new Error(`${input.label || input.name}必须是数字。`);
      values[input.name] = control.value === '' && input.default !== undefined ? input.default : number;
    } else if (input.type === 'json') {
      if (!control.value && input.required && input.default === undefined) throw new Error(`请填写${input.label || input.name}。`);
      if (!control.value && !input.required && input.default === undefined) continue;
      try { values[input.name] = control.value ? JSON.parse(control.value) : input.default; }
      catch { throw new Error(`${input.label || input.name}必须是有效的 JSON。`); }
    } else if (control.value !== '') values[input.name] = control.value;
    else if (input.default !== undefined) values[input.name] = input.default;
    else if (input.required) throw new Error(`请填写${input.label || input.name}。`);
  }
  return values;
}

function validateRecipeForRun() {
  readDetails();
  if (!state.recipe.steps.length) throw new Error('配方至少需要一个工具步骤才能运行。');
  for (const [index, step] of state.recipe.steps.entries()) {
    if (!step.tool) throw new Error(`请选择第 ${index + 1} 步的工具。`);
    const tool = state.tools.find((candidate) => candidate.name === step.tool);
    const required = new Set(Array.isArray(tool?.inputSchema?.required) ? tool.inputSchema.required : []);
    for (const key of required) {
      const value = step.arguments[key];
      if (value === undefined || value === '') throw new Error(`请为 ${step.tool} 的参数 ${key} 填写或选择值。`);
    }
  }
}

function requestConfirmation(step, index, argumentsObject) {
  const dialog = byId('recipe-confirm-dialog');
  byId('recipe-confirm-title').textContent = `确认调用 ${step.tool}`;
  byId('recipe-confirm-step').textContent = `第 ${index + 1} 步，共 ${state.recipe.steps.length} 步`;
  byId('recipe-confirm-arguments').textContent = JSON.stringify(argumentsObject, null, 2);
  dialog.showModal();
  return new Promise((resolve) => { state.resolveConfirmation = resolve; });
}

function finishConfirmation(confirmed) {
  if (!state.resolveConfirmation) return;
  const resolve = state.resolveConfirmation;
  state.resolveConfirmation = null;
  byId('recipe-confirm-dialog').close();
  resolve(confirmed);
}

async function runRecipe() {
  if (state.running) return;
  try {
    validateRecipeForRun();
    const inputs = readRunInputs();
    state.results = {};
    renderSteps(); renderResults();
    setRunning(true, '正在运行');
    for (const [index, step] of state.recipe.steps.entries()) {
      if (!await executeStep(index, inputs)) {
        setRunning(false, '已取消');
        setNotice(`已在调用 ${step.tool} 前取消。`);
        return;
      }
    }
    setRunning(false, '已完成');
    setNotice(`配方“${state.recipe.name}”已完成。`);
  } catch (error) {
    setRunning(false, '运行失败');
    setNotice(error instanceof Error ? error.message : '配方运行失败。', true);
  }
}

async function runStepAt(index) {
  if (state.running) return;
  try {
    readDetails();
    const step = state.recipe.steps[index];
    if (!step?.tool) throw new Error(`请选择第 ${index + 1} 步的工具。`);
    const inputs = readRunInputs();
    const priorSteps = state.recipe.steps.slice(0, index);
    const missing = priorSteps.find((prior) => state.results[prior.id]?.status !== 'success');
    if (missing) throw new Error(`请先运行前面的步骤“${missing.tool}”。`);
    for (const later of state.recipe.steps.slice(index)) delete state.results[later.id];
    renderSteps(); renderResults();
    setRunning(true, `正在运行第 ${index + 1} 步`);
    const completed = await executeStep(index, inputs);
    setRunning(false, completed ? `第 ${index + 1} 步已完成` : '已取消');
  } catch (error) {
    setRunning(false, '运行失败');
    setNotice(error instanceof Error ? error.message : '配方步骤运行失败。', true);
  }
}

async function executeStep(index, inputs) {
  const step = state.recipe.steps[index];
  const priorResults = Object.fromEntries(state.recipe.steps.slice(0, index).map((prior) => [prior.id, state.results[prior.id].result]));
  const request = { recipe: state.recipe, stepId: step.id, inputs, priorResults };
  const entry = state.results[step.id] = { status: 'preparing', arguments: step.arguments };
  renderSteps(); renderResults();
  try {
    const preview = await api('/api/tool-recipes/run-step', request);
    entry.arguments = preview.arguments;
    entry.status = 'awaiting-confirmation';
    renderSteps(); renderResults();
    if (!await requestConfirmation(step, index, preview.arguments)) {
      entry.status = 'cancelled';
      entry.error = '已取消，尚未调用工具。';
      renderSteps(); renderResults();
      return false;
    }
    entry.status = 'running';
    renderSteps(); renderResults();
    const payload = await api('/api/tool-recipes/run-step', { ...request, confirmed: true });
    Object.assign(entry, {
      status: payload.result?.isError ? 'failed' : 'success',
      arguments: payload.arguments,
      result: payload.result,
      request: payload.request,
      durationMs: payload.durationMs,
      completedAt: new Date().toISOString(),
    });
    if (payload.result?.isError) entry.error = `工具“${step.tool}”返回了错误。`;
    renderSteps(); renderResults();
    if (payload.result?.isError) throw new Error(entry.error);
    return true;
  } catch (error) {
    if (entry.status !== 'failed') {
      entry.status = 'failed';
      entry.error = error instanceof Error ? error.message : '调用步骤失败。';
    }
    renderSteps(); renderResults();
    throw error;
  }
}

function setRunning(running, label) {
  state.running = running;
  byId('recipe-run-state').textContent = label;
  for (const control of byId('tool-recipe-view').querySelectorAll('input, textarea, select, button')) control.disabled = running;
  byId('run-recipe').disabled = running;
  byId('recipe-add-step').disabled = running || state.tools.length === 0;
  const hasFinalResult = finalResult() !== undefined;
  byId('copy-final-result').disabled = running || !hasFinalResult;
  byId('download-final-result').disabled = running || !hasFinalResult;
  renderSteps();
}

function renderResult(entry) {
  const result = element('div', 'workflow-step-result recipe-call-result recipe-step-result');
  const caption = entry.completedAt
    ? `完成于 ${new Date(entry.completedAt).toLocaleTimeString()} · ${entry.durationMs ?? 0} 毫秒`
    : statusLabel(entry.status);
  result.append(element('div', 'workflow-result-caption', `${statusLabel(entry.status)}${caption ? ` · ${caption}` : ''}`));
  const args = element('details', 'workflow-result-details');
  args.open = true;
  args.append(element('summary', '', '实际发送的参数'), element('pre', '', JSON.stringify(entry.arguments ?? {}, null, 2)));
  result.append(args);
  if (entry.request) {
    const request = element('details', 'workflow-result-details');
    request.append(element('summary', '', 'JSON-RPC 请求'), element('pre', '', JSON.stringify(entry.request, null, 2)));
    result.append(request);
  }
  if (entry.error) result.append(element('pre', 'workflow-output output-error', entry.error));
  if (entry.result !== undefined) result.append(element('pre', 'workflow-output', JSON.stringify(entry.result, null, 2) ?? '工具未返回结果。'));
  return result;
}

function statusLabel(status) {
  return ({
    preparing: '准备参数',
    'awaiting-confirmation': '等待确认',
    running: '正在调用',
    success: '已完成',
    failed: '运行失败',
    cancelled: '已取消',
  })[status] || '未运行';
}

function renderResults() {
  const host = byId('recipe-results');
  host.replaceChildren();
  const entries = state.recipe.steps.map((step, index) => ({ step, index, entry: state.results[step.id] })).filter(({ entry }) => entry);
  if (!entries.length) host.append(element('div', 'workflow-result-placeholder', '运行配方后可查看每一步的实际参数和结果。'));
  for (const { step, index, entry } of entries) {
    const card = element('article', 'workflow-output-card');
    card.classList.toggle('failed', entry.status === 'failed');
    card.append(element('div', 'workflow-output-title', `第 ${index + 1} 步 · ${step.tool} · ${statusLabel(entry.status)}`));
    card.append(renderResult(entry));
    host.append(card);
  }
  const hasFinalResult = finalResult() !== undefined;
  byId('copy-final-result').disabled = state.running || !hasFinalResult;
  byId('download-final-result').disabled = state.running || !hasFinalResult;
}

function addInput() {
  state.recipe.inputs.push({ name: `input_${state.recipe.inputs.length + 1}`, label: '', type: 'string', required: false });
  invalidateResultsFrom(0, false);
  renderInputs(); renderSteps();
}

function addStep() {
  const toolName = byId('recipe-tool-picker').value;
  if (!toolName) { setNotice('请先选择一个已发现的工具。', true); return; }
  state.recipe.steps.push({ id: makeId('step'), tool: toolName, arguments: {} });
  byId('recipe-tool-picker').value = '';
  renderSteps(); renderToolPicker();
}

async function saveRecipe() {
  try {
    readDetails();
    if (!state.recipe.steps.length) throw new Error('请至少添加一个工具步骤后再保存配方。');
    if (state.recipe.inputs.some((input) => !input.name)) throw new Error('请填写所有配方输入的名称。');
    const exists = state.saved.some(({ id }) => id === state.recipe.id);
    const endpoint = exists ? `/api/tool-recipes/${encodeURIComponent(state.recipe.id)}` : '/api/tool-recipes';
    const payload = await api(endpoint, { recipe: state.recipe }, exists ? 'PUT' : 'POST');
    state.recipe = normalizeRecipe(payload.recipe);
    await refreshSavedRecipes(state.recipe.id);
    writeDetails(); renderInputs(); renderSteps();
    setNotice('配方已保存到本地应用数据中。');
  } catch (error) { setNotice(error.message, true); }
}

function chooseRecipe(id) {
  if (!id) return;
  const saved = state.saved.find((recipe) => recipe.id === id);
  if (!saved) return;
  state.recipe = normalizeRecipe(saved); state.results = {};
  writeDetails(); renderInputs(); renderSteps(); renderResults(); renderSavedRecipes(id);
  setNotice(`已打开“${state.recipe.name}”。`);
}

function duplicateRecipe() {
  readDetails();
  state.recipe = normalizeRecipe({ ...state.recipe, id: makeId('recipe'), name: `${state.recipe.name} 副本` });
  state.results = {};
  writeDetails(); renderInputs(); renderSteps(); renderResults(); renderSavedRecipes('');
  setNotice('已复制配方。保存后即可保留副本。');
}

function startNewRecipe() {
  state.recipe = blankRecipe(); state.results = {};
  writeDetails(); renderInputs(); renderSteps(); renderResults(); renderSavedRecipes('');
  byId('recipe-run-state').textContent = '等待运行';
}

function exportRecipe() {
  try {
    readDetails();
    const blob = new Blob([`${JSON.stringify(state.recipe, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${state.recipe.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'recipe'}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setNotice('配方 JSON 已导出。');
  } catch (error) { setNotice(error.message, true); }
}

async function importRecipeFile(file) {
  if (!file) return;
  try {
    let recipe;
    try {
      recipe = JSON.parse(await file.text());
    } catch {
      throw new Error('无法识别该文件：请选择有效的工具配方 JSON 文件。');
    }
    if (!validRecipe(recipe)) {
      throw new Error('无法识别该文件：内容不是工具配方。请选择从“工具配方”入口导出的 JSON 文件。');
    }

    const payload = await api('/api/tool-recipes/import', { recipe });
    state.recipe = normalizeRecipe(payload.recipe);
    state.results = {};
    await refreshSavedRecipes(state.recipe.id);
    writeDetails();
    renderInputs(); renderSteps(); renderResults(); renderSavedRecipes(state.recipe.id);
    setNotice(`已导入配方“${state.recipe.name}”，请确认此工作区已连接所需 MCP 工具后运行。`);
  } catch (error) {
    setNotice(`导入失败。${error instanceof Error ? error.message : '无法识别该配方文件。'}`, true);
  } finally {
    byId('tool-recipe-file').value = '';
  }
}

function finalResult() {
  const last = state.recipe.steps.at(-1);
  return last ? state.results[last.id]?.result : undefined;
}

async function copyFinalResult() {
  const value = finalResult();
  if (value === undefined) return;
  const text = JSON.stringify(value, null, 2);
  try {
    await navigator.clipboard.writeText(text);
    setNotice('最终结果已复制。');
  } catch (error) { setNotice(`无法复制结果。${error.message}`, true); }
}

function downloadFinalResult() {
  const value = finalResult();
  if (value === undefined) return;
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = `${state.recipe.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'recipe'}-result.json`;
  link.click(); URL.revokeObjectURL(url);
}

function activateRecipes() {
  byId('tool-recipes-tab').addEventListener('click', () => {
    for (const id of ['explorer-tab', 'tool-catalog-tab', 'recipes-tab', 'workflows-tab', 'gallery-tab', 'tool-recipes-tab']) {
      const tab = byId(id);
      tab.classList.toggle('active', id === 'tool-recipes-tab');
      tab.setAttribute('aria-selected', String(id === 'tool-recipes-tab'));
    }
    for (const id of ['empty-state', 'tool-view', 'catalog-view', 'workflow-view', 'artifact-gallery-view', 'recipe-view', 'openapi-view']) byId(id).classList.add('hidden');
    document.querySelector('.connect-panel').classList.add('hidden');
    byId('discovery-summary').classList.add('hidden');
    byId('tool-recipe-view').classList.remove('hidden');
    document.querySelector('.rail').classList.remove('gallery-mode');
    document.querySelector('.rail').classList.add('workflows-mode');
    byId('crumb-tool').textContent = '工具配方';
    void refreshTools();
  });
  for (const id of ['explorer-tab', 'tool-catalog-tab', 'recipes-tab', 'workflows-tab', 'gallery-tab', 'openapi-tab']) {
    byId(id).addEventListener('click', () => byId('tool-recipe-view').classList.add('hidden'));
  }
}

document.addEventListener('tool-recipe:add-tool', async (event) => {
  const toolName = event.detail?.toolName;
  if (typeof toolName !== 'string' || !toolName) return;
  byId('tool-recipes-tab').click();
  await refreshTools();
  state.recipe.steps.push({ id: makeId('step'), tool: toolName, arguments: {} });
  state.results = {};
  writeDetails(); renderInputs(); renderSteps(); renderToolPicker(); renderResults();
  setNotice(`已将 ${toolName} 添加到配方。`);
});

document.addEventListener('tool-recipe:record-step', async (event) => {
  const { toolName, arguments: callArguments, result, request, durationMs, isError } = event.detail || {};
  if (typeof toolName !== 'string' || !toolName || !isObject(callArguments)) return;
  byId('tool-recipes-tab').click();
  await refreshTools();
  const step = { id: makeId('step'), tool: toolName, arguments: structuredClone(callArguments) };
  state.recipe.steps.push(step);
  state.results[step.id] = {
    status: isError ? 'failed' : 'success',
    arguments: structuredClone(callArguments),
    result,
    request,
    durationMs,
    completedAt: new Date().toISOString(),
    ...(isError ? { error: `工具“${toolName}”返回了错误。` } : {}),
  };
  writeDetails(); renderInputs(); renderSteps(); renderToolPicker(); renderResults();
  setNotice(isError
    ? `已记录“${toolName}”的失败调用和结果，可编辑后保存配方。`
    : `已记录“${toolName}”的调用参数和结果，可继续记录下一步或保存配方。`, isError);
});

function bind() {
  activateRecipes();
  byId('recipe-name').addEventListener('input', readDetails);
  byId('recipe-description').addEventListener('input', readDetails);
  byId('recipe-add-input').addEventListener('click', addInput);
  byId('recipe-add-step').addEventListener('click', addStep);
  byId('save-recipe').addEventListener('click', saveRecipe);
  byId('duplicate-recipe').addEventListener('click', duplicateRecipe);
  byId('new-recipe').addEventListener('click', startNewRecipe);
  byId('export-recipe').addEventListener('click', exportRecipe);
  byId('import-tool-recipe').addEventListener('click', () => byId('tool-recipe-file').click());
  byId('tool-recipe-file').addEventListener('change', (event) => importRecipeFile(event.target.files?.[0]));
  byId('saved-recipes').addEventListener('change', (event) => chooseRecipe(event.target.value));
  byId('run-recipe').addEventListener('click', runRecipe);
  byId('copy-final-result').addEventListener('click', copyFinalResult);
  byId('download-final-result').addEventListener('click', downloadFinalResult);
  byId('recipe-confirm-call').addEventListener('click', () => finishConfirmation(true));
  byId('cancel-recipe-call').addEventListener('click', () => finishConfirmation(false));
  byId('recipe-confirm-dialog').addEventListener('cancel', (event) => { event.preventDefault(); finishConfirmation(false); });
}

void refreshSavedRecipes();
writeDetails();
renderInputs();
renderSteps();
renderResults();
bind();
