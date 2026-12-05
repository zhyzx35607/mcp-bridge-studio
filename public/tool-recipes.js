const byId = (id) => document.getElementById(id);
const STORAGE_KEY = 'relay.tool-recipes.v1';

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
  return { id: makeId('recipe'), name: 'New recipe', description: '', inputs: [], steps: [] };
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

async function api(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `The server returned HTTP ${response.status}.`);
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
  state.recipe.name = byId('recipe-name').value.trim() || 'Untitled recipe';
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
    name: String(recipe.name || 'Untitled recipe'),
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

function loadSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    state.saved = Array.isArray(saved) ? saved.filter(validRecipe).map(normalizeRecipe) : [];
  } catch {
    state.saved = [];
  }
  renderSavedRecipes();
}

function renderSavedRecipes(selectedId = state.recipe.id) {
  const select = byId('saved-recipes');
  select.replaceChildren(new Option('New recipe', ''));
  for (const recipe of state.saved) select.append(new Option(recipe.name, recipe.id));
  select.value = state.saved.some(({ id }) => id === selectedId) ? selectedId : '';
}

async function refreshTools() {
  try {
    const response = await fetch('/api/tools', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    state.tools = (Array.isArray(payload) ? payload : payload.tools ?? []).filter((tool) => tool && typeof tool.name === 'string');
    renderToolPicker();
    renderSteps();
  } catch (error) {
    setNotice(`Connect an MCP server to choose recipe tools. ${error.message}`, true);
  }
}

function renderToolPicker() {
  const picker = byId('recipe-tool-picker');
  picker.replaceChildren(new Option(state.tools.length ? 'Choose a tool…' : 'No tools available', ''));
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
  if (!state.recipe.inputs.length) editor.append(element('p', 'workflow-muted', 'No named inputs yet. Add values to fill in when you run the recipe.'));

  state.recipe.inputs.forEach((input, index) => {
    const row = element('div', 'workflow-input-row recipe-input-row');
    const name = document.createElement('input');
    name.type = 'text'; name.value = input.name; name.placeholder = 'input_name'; name.maxLength = 50;
    name.setAttribute('aria-label', 'Recipe input name');
    name.addEventListener('change', () => {
      input.name = name.value.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      name.value = input.name;
      renderInputs(); renderSteps();
    });
    const label = document.createElement('input');
    label.type = 'text'; label.value = input.label; label.placeholder = 'Label';
    label.setAttribute('aria-label', 'Recipe input label');
    label.addEventListener('input', () => { input.label = label.value; renderRunInputs(); renderSteps(); });
    const type = document.createElement('select');
    type.className = 'workflow-select'; type.setAttribute('aria-label', 'Recipe input type');
    for (const value of ['string', 'number', 'boolean', 'json']) type.append(new Option(value, value));
    type.value = input.type;
    type.addEventListener('change', () => { input.type = type.value; renderRunInputs(); });
    const required = document.createElement('input');
    required.type = 'checkbox'; required.checked = input.required; required.setAttribute('aria-label', 'Required input');
    required.addEventListener('change', () => { input.required = required.checked; renderRunInputs(); });
    const requiredLabel = element('label', 'workflow-required'); requiredLabel.append(required, element('span', '', 'Required'));
    const remove = element('button', 'workflow-icon-button', '×');
    remove.type = 'button'; remove.title = 'Remove recipe input';
    remove.addEventListener('click', () => { state.recipe.inputs.splice(index, 1); renderInputs(); renderSteps(); });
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
    control = document.createElement('textarea'); control.rows = 3; control.placeholder = 'JSON value';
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
    runner.append(element('p', 'workflow-muted', 'Add named inputs to fill them in when you run the recipe.'));
    return;
  }
  for (const input of state.recipe.inputs) {
    const control = inputControl(input, `recipe-input-${input.name}`);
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
    if (!Number.isFinite(value)) throw new Error(`${argumentName} in ${tool} must be a number.`);
    return value;
  }
  if (schema.type === 'object' || schema.type === 'array') {
    if (!control.value.trim()) return schema.type === 'array' ? [] : {};
    let value;
    try { value = JSON.parse(control.value); } catch { throw new Error(`${argumentName} in ${tool} must contain valid JSON.`); }
    if (schema.type === 'array' ? !Array.isArray(value) : !isObject(value)) throw new Error(`${argumentName} in ${tool} must be a JSON ${schema.type}.`);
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
  control.setAttribute('aria-label', 'Argument value');
  setLiteralControl(control, schema, value);
  return control;
}

function renderSteps() {
  const host = byId('recipe-steps');
  host.replaceChildren();
  byId('recipe-step-count').textContent = `${state.recipe.steps.length} ${state.recipe.steps.length === 1 ? 'step' : 'steps'}`;
  if (!state.recipe.steps.length) {
    host.append(element('div', 'workflow-empty-steps', 'Choose a connected tool above to add the first call.'));
    return;
  }

  state.recipe.steps.forEach((step, index) => {
    const card = element('article', 'workflow-step-card recipe-step-card');
    const head = element('div', 'workflow-step-head');
    const title = element('div', 'workflow-step-title');
    title.append(element('span', 'workflow-step-number', String(index + 1).padStart(2, '0')));
    title.append(element('strong', '', step.tool || 'Choose a tool'));
    const remove = element('button', 'workflow-icon-button', '×');
    remove.type = 'button'; remove.title = 'Remove recipe step'; remove.disabled = state.running;
    remove.addEventListener('click', () => { state.recipe.steps.splice(index, 1); state.results = {}; renderSteps(); renderResults(); });
    head.append(title, remove);
    const toolPicker = document.createElement('select');
    toolPicker.className = 'workflow-select workflow-step-tool';
    toolPicker.setAttribute('aria-label', `Recipe step ${index + 1} tool`);
    toolPicker.append(new Option('Choose a tool…', ''));
    for (const tool of state.tools) toolPicker.append(new Option(tool.name, tool.name));
    if (step.tool && !state.tools.some((tool) => tool.name === step.tool)) toolPicker.append(new Option(`${step.tool} (unavailable)`, step.tool));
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
      source.setAttribute('aria-label', `${name} value source`);
      source.append(new Option('Enter a value', 'literal'));
      for (const input of state.recipe.inputs.filter((candidate) => candidate.name)) {
        const reference = { $input: input.name };
        source.append(new Option(`Input · ${input.label || input.name}`, JSON.stringify(reference)));
      }
      for (const prior of state.recipe.steps.slice(0, index)) {
        for (const fieldPath of outputPaths(prior)) {
          const reference = { $step: prior.id, path: fieldPath };
          source.append(new Option(`Step ${state.recipe.steps.indexOf(prior) + 1} · ${fieldPath}`, JSON.stringify(reference)));
        }
      }
      source.value = isReference(storedValue) ? JSON.stringify(storedValue) : 'literal';
      const control = createArgumentControl(schema, isReference(storedValue) ? '' : storedValue);
      control.disabled = isReference(storedValue) || state.running;
      source.disabled = state.running;
      source.addEventListener('change', () => {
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
        try { step.arguments[name] = readLiteralControl(control, schema, step.tool, name); }
        catch { /* The run reports invalid values without losing what the user typed. */ }
      });
      control.addEventListener('change', () => {
        if (source.value === 'literal') {
          try { step.arguments[name] = readLiteralControl(control, schema, step.tool, name); }
          catch (error) { setNotice(error.message, true); }
        }
      });
      label.htmlFor = control.id = `recipe-step-${index}-${name}`;
      row.append(label, control, source);
      argumentsHost.append(row);
    }
    if (!Object.keys(properties).length) {
      argumentsHost.append(element('p', 'workflow-muted', step.tool ? 'This tool has no input schema.' : 'Choose a tool to see its arguments.'));
    }
    const runStep = element('button', 'workflow-button small secondary recipe-run-step', state.results[step.id] ? 'Run step again' : 'Run step');
    runStep.type = 'button'; runStep.disabled = state.running || !step.tool;
    runStep.addEventListener('click', () => runStepAt(index));
    card.append(argumentsHost, runStep);
    const completed = state.results[step.id];
    if (completed) card.append(renderResult(completed));
    host.append(card);
  });
}

function readRunInputs() {
  const values = {};
  for (const input of state.recipe.inputs) {
    if (!input.name) throw new Error('Give each recipe input a name.');
    const control = document.querySelector(`[data-recipe-input="${CSS.escape(input.name)}"]`);
    if (!control) continue;
    if (input.type === 'boolean') values[input.name] = control.checked;
    else if (input.type === 'number') {
      if (!control.value && input.required && input.default === undefined) throw new Error(`Enter ${input.label || input.name}.`);
      if (!control.value && !input.required && input.default === undefined) continue;
      const number = Number(control.value);
      if (!Number.isFinite(number)) throw new Error(`${input.label || input.name} must be a number.`);
      values[input.name] = control.value === '' && input.default !== undefined ? input.default : number;
    } else if (input.type === 'json') {
      if (!control.value && input.required && input.default === undefined) throw new Error(`Enter ${input.label || input.name}.`);
      if (!control.value && !input.required && input.default === undefined) continue;
      try { values[input.name] = control.value ? JSON.parse(control.value) : input.default; }
      catch { throw new Error(`${input.label || input.name} must contain valid JSON.`); }
    } else if (control.value !== '') values[input.name] = control.value;
    else if (input.default !== undefined) values[input.name] = input.default;
    else if (input.required) throw new Error(`Enter ${input.label || input.name}.`);
  }
  return values;
}

function validateRecipeForRun() {
  readDetails();
  if (!state.recipe.steps.length) throw new Error('Add at least one tool step before running the recipe.');
  for (const [index, step] of state.recipe.steps.entries()) {
    if (!step.tool) throw new Error(`Choose a tool for step ${index + 1}.`);
    const tool = state.tools.find((candidate) => candidate.name === step.tool);
    const required = new Set(Array.isArray(tool?.inputSchema?.required) ? tool.inputSchema.required : []);
    for (const key of required) {
      const value = step.arguments[key];
      if (value === undefined || value === '') throw new Error(`Enter or select a value for ${key} in ${step.tool}.`);
    }
  }
}

function requestConfirmation(step, index, argumentsObject) {
  const dialog = byId('recipe-confirm-dialog');
  byId('recipe-confirm-title').textContent = `Confirm ${step.tool}`;
  byId('recipe-confirm-step').textContent = `Step ${index + 1} of ${state.recipe.steps.length}`;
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
    setRunning(true, 'Running');
    for (const [index, step] of state.recipe.steps.entries()) {
      if (!await executeStep(index, inputs)) {
        setRunning(false, 'Canceled');
        setNotice(`Canceled before calling ${step.tool}.`);
        return;
      }
    }
    setRunning(false, 'Complete');
    setNotice(`Recipe “${state.recipe.name}” completed.`);
  } catch (error) {
    setRunning(false, 'Error');
    setNotice(error instanceof Error ? error.message : 'The recipe could not run.', true);
  }
}

async function runStepAt(index) {
  if (state.running) return;
  try {
    readDetails();
    const step = state.recipe.steps[index];
    if (!step?.tool) throw new Error(`Choose a tool for step ${index + 1}.`);
    const inputs = readRunInputs();
    const priorSteps = state.recipe.steps.slice(0, index);
    const missing = priorSteps.find((prior) => !state.results[prior.id]);
    if (missing) throw new Error(`Run the earlier step “${missing.tool}” first.`);
    for (const later of state.recipe.steps.slice(index)) delete state.results[later.id];
    renderSteps(); renderResults();
    setRunning(true, `Running step ${index + 1}`);
    const completed = await executeStep(index, inputs);
    setRunning(false, completed ? `Step ${index + 1} complete` : 'Canceled');
  } catch (error) {
    setRunning(false, 'Error');
    setNotice(error instanceof Error ? error.message : 'The recipe step could not run.', true);
  }
}

async function executeStep(index, inputs) {
  const step = state.recipe.steps[index];
  const priorResults = Object.fromEntries(state.recipe.steps.slice(0, index).map((prior) => [prior.id, state.results[prior.id].result]));
  const request = { recipe: state.recipe, stepId: step.id, inputs, priorResults };
  const preview = await api('/api/tool-recipes/run-step', request);
  if (!await requestConfirmation(step, index, preview.arguments)) return false;
  const payload = await api('/api/tool-recipes/run-step', { ...request, confirmed: true });
  state.results[step.id] = {
    arguments: payload.arguments,
    result: payload.result,
    request: payload.request,
    durationMs: payload.durationMs,
    completedAt: new Date().toISOString(),
  };
  renderSteps(); renderResults();
  if (payload.result?.isError) throw new Error(`Step “${step.tool}” returned a tool error.`);
  return true;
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
  const result = element('div', 'workflow-step-result recipe-call-result');
  result.append(element('div', 'workflow-result-caption', `Completed ${new Date(entry.completedAt).toLocaleTimeString()} · ${entry.durationMs ?? 0} ms`));
  const args = element('details', 'workflow-result-details');
  args.append(element('summary', '', 'Actual arguments sent'), element('pre', '', JSON.stringify(entry.arguments, null, 2)));
  const request = element('details', 'workflow-result-details');
  request.append(element('summary', '', 'JSON-RPC request'), element('pre', '', JSON.stringify(entry.request, null, 2)));
  const output = element('pre', 'workflow-output', JSON.stringify(entry.result, null, 2) ?? 'The tool returned no result.');
  result.append(args, request, output);
  return result;
}

function renderResults() {
  const host = byId('recipe-results');
  host.replaceChildren();
  const completed = state.recipe.steps.map((step, index) => ({ step, index, entry: state.results[step.id] })).filter(({ entry }) => entry);
  if (!completed.length) host.append(element('div', 'workflow-result-placeholder', 'Run the recipe to inspect each tool call.'));
  for (const { step, index, entry } of completed) {
    const card = element('article', 'workflow-output-card');
    card.append(element('div', 'workflow-output-title', `${String(index + 1).padStart(2, '0')} · ${step.tool}`));
    card.append(renderResult(entry));
    host.append(card);
  }
  const hasFinalResult = finalResult() !== undefined;
  byId('copy-final-result').disabled = state.running || !hasFinalResult;
  byId('download-final-result').disabled = state.running || !hasFinalResult;
}

function addInput() {
  state.recipe.inputs.push({ name: `input_${state.recipe.inputs.length + 1}`, label: '', type: 'string', required: false });
  renderInputs(); renderSteps();
}

function addStep() {
  const toolName = byId('recipe-tool-picker').value;
  if (!toolName) { setNotice('Choose a discovered tool first.', true); return; }
  state.recipe.steps.push({ id: makeId('step'), tool: toolName, arguments: {} });
  byId('recipe-tool-picker').value = '';
  renderSteps();
}

function saveRecipe() {
  try {
    readDetails();
    if (!state.recipe.steps.length) throw new Error('Add at least one tool step before saving.');
    if (state.recipe.inputs.some((input) => !input.name)) throw new Error('Give each recipe input a name before saving.');
    const recipe = { ...state.recipe, updatedAt: new Date().toISOString() };
    const index = state.saved.findIndex(({ id }) => id === recipe.id);
    if (index < 0) state.saved.push(recipe); else state.saved[index] = recipe;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.saved));
    renderSavedRecipes(recipe.id); setNotice('Recipe saved in this browser.');
  } catch (error) { setNotice(error.message, true); }
}

function chooseRecipe(id) {
  if (!id) return;
  const saved = state.saved.find((recipe) => recipe.id === id);
  if (!saved) return;
  state.recipe = normalizeRecipe(saved); state.results = {};
  writeDetails(); renderInputs(); renderSteps(); renderResults(); renderSavedRecipes(id);
  setNotice(`Loaded “${state.recipe.name}”.`);
}

function duplicateRecipe() {
  readDetails();
  state.recipe = normalizeRecipe({ ...state.recipe, id: makeId('recipe'), name: `${state.recipe.name} copy` });
  state.results = {};
  writeDetails(); renderInputs(); renderSteps(); renderResults(); renderSavedRecipes('');
  setNotice('Recipe duplicated. Save it to keep the copy.');
}

function startNewRecipe() {
  state.recipe = blankRecipe(); state.results = {};
  writeDetails(); renderInputs(); renderSteps(); renderResults(); renderSavedRecipes('');
  byId('recipe-run-state').textContent = 'Waiting';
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
    setNotice('Recipe JSON exported.');
  } catch (error) { setNotice(error.message, true); }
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
    setNotice('Final result copied.');
  } catch (error) { setNotice(`Could not copy result. ${error.message}`, true); }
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
    const tab = byId('tool-recipes-tab');
    for (const id of ['explorer-tab', 'workflows-tab', 'gallery-tab']) {
      byId(id).classList.remove('active'); byId(id).setAttribute('aria-selected', 'false');
    }
    tab.classList.add('active'); tab.setAttribute('aria-selected', 'true');
    for (const id of ['empty-state', 'tool-view', 'catalog-view', 'workflow-view', 'artifact-gallery-view']) byId(id).classList.add('hidden');
    document.querySelector('.connect-panel').classList.add('hidden');
    byId('discovery-summary').classList.add('hidden');
    byId('tool-recipe-view').classList.remove('hidden');
    document.querySelector('.rail').classList.remove('gallery-mode');
    document.querySelector('.rail').classList.add('workflows-mode');
    byId('crumb-tool').textContent = 'Recipes';
    void refreshTools();
  });
}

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
  byId('saved-recipes').addEventListener('change', (event) => chooseRecipe(event.target.value));
  byId('run-recipe').addEventListener('click', runRecipe);
  byId('copy-final-result').addEventListener('click', copyFinalResult);
  byId('download-final-result').addEventListener('click', downloadFinalResult);
  byId('recipe-confirm-call').addEventListener('click', () => finishConfirmation(true));
  byId('cancel-recipe-call').addEventListener('click', () => finishConfirmation(false));
  byId('recipe-confirm-dialog').addEventListener('cancel', (event) => { event.preventDefault(); finishConfirmation(false); });
}

loadSaved();
writeDetails();
renderInputs();
renderSteps();
renderResults();
bind();
