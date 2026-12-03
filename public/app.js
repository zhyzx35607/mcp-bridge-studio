const byId = (id) => document.getElementById(id);
const list = byId('tool-list');
const form = byId('tool-form');
const fields = byId('form-fields');
const runButton = byId('run-button');

let tools = [];
let selectedTool = null;
let lastOutput = '';
let activeCall = 0;

const toolGlyphs = ['⌘', '⌁', '⌖', '⌕', '⌘', '↗', '⌗', '◇'];
const escapeText = (value) => String(value ?? '');
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function setConnection(state, label) {
  const connection = document.querySelector('.connection');
  connection.classList.toggle('connected', state === 'connected');
  connection.classList.toggle('failed', state === 'failed');
  byId('connection-label').textContent = label;
  byId('transport-label').textContent = state === 'connected' ? 'Connected over stdio' : state === 'failed' ? 'Server unavailable' : 'Connecting to server';
  byId('bridge-label').textContent = state === 'connected' ? 'HTTP bridge ready' : state === 'failed' ? 'Check the local process' : 'Waiting for tools';
}

function showPageError(message) {
  const error = byId('page-error');
  error.textContent = message;
  error.classList.remove('hidden');
}

function hidePageError() {
  byId('page-error').classList.add('hidden');
}

async function loadTools() {
  const refresh = byId('refresh-button');
  refresh.disabled = true;
  hidePageError();
  setConnection('connecting', 'Connecting');
  try {
    const response = await fetch('/api/tools', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`The server returned HTTP ${response.status}.`);
    const payload = await response.json();
    const discovered = Array.isArray(payload) ? payload : payload.tools;
    if (!Array.isArray(discovered)) throw new Error('The tools response did not contain a tools list.');
    tools = discovered.filter((tool) => tool && typeof tool.name === 'string');
    setConnection('connected', 'Connected');
    byId('tool-count').textContent = String(tools.length);
    renderToolList();
    if (selectedTool) {
      const stillAvailable = tools.find((tool) => tool.name === selectedTool.name);
      if (stillAvailable) selectTool(stillAvailable);
      else clearSelection();
    }
    if (tools.length === 0) {
      byId('empty-title').textContent = 'No tools found.';
      byId('empty-copy').textContent = 'The server is connected, but it has not exposed any tools yet.';
    } else if (!selectedTool) {
      byId('empty-title').textContent = 'Your tools, in one place.';
      byId('empty-copy').textContent = 'Choose a tool from the workspace to inspect its schema and run it against your MCP server.';
    }
  } catch (error) {
    setConnection('failed', 'Disconnected');
    tools = [];
    byId('tool-count').textContent = '0';
    renderToolList(error instanceof Error ? error.message : 'Could not load tools.');
    clearSelection();
    showPageError(`Could not connect to the local tool server. ${error instanceof Error ? error.message : ''}`.trim());
  } finally {
    refresh.disabled = false;
  }
}

function renderToolList(errorMessage = '') {
  const query = byId('tool-search').value.trim().toLowerCase();
  list.replaceChildren();
  if (errorMessage) {
    const message = document.createElement('div');
    message.className = 'list-message';
    message.textContent = 'Tools are unavailable. Check that the bridge is running, then refresh.';
    list.append(message);
    return;
  }
  const filtered = tools.filter((tool) => `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(query));
  if (!filtered.length) {
    const message = document.createElement('div');
    message.className = 'list-message';
    message.textContent = tools.length ? 'No tools match your search.' : 'This server has no tools yet.';
    list.append(message);
    return;
  }
  filtered.forEach((tool) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `tool-item${selectedTool?.name === tool.name ? ' active' : ''}`;
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', String(selectedTool?.name === tool.name));
    const icon = document.createElement('span');
    icon.className = 'tool-item-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = toolGlyphs[Math.abs(hashString(tool.name)) % toolGlyphs.length];
    const copy = document.createElement('span');
    copy.className = 'tool-item-copy';
    const name = document.createElement('span');
    name.className = 'tool-item-name';
    name.textContent = tool.name;
    const description = document.createElement('span');
    description.className = 'tool-item-desc';
    description.textContent = tool.description || 'No description';
    copy.append(name, description);
    const arrow = document.createElement('span');
    arrow.className = 'tool-item-arrow';
    arrow.textContent = '›';
    button.append(icon, copy, arrow);
    button.addEventListener('click', () => selectTool(tool));
    list.append(button);
  });
}

function hashString(value) {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) | 0;
  return hash;
}

function clearSelection() {
  selectedTool = null;
  byId('tool-view').classList.add('hidden');
  byId('empty-state').classList.remove('hidden');
  byId('crumb-tool').textContent = 'Explorer';
  renderToolList();
}

function selectTool(tool) {
  activeCall += 1;
  runButton.disabled = false;
  runButton.querySelector('span:nth-child(2)').textContent = 'Run tool';
  selectedTool = tool;
  hidePageError();
  byId('empty-state').classList.add('hidden');
  byId('tool-view').classList.remove('hidden');
  byId('selected-name').textContent = tool.name;
  byId('crumb-tool').textContent = tool.name;
  byId('selected-description').textContent = tool.description || 'This tool does not have a description.';
  byId('schema-meta').textContent = tool.inputSchema ? 'Input schema' : 'No input schema';
  const properties = getProperties(tool.inputSchema);
  byId('field-count').textContent = `${properties.length} ${properties.length === 1 ? 'field' : 'fields'}`;
  byId('selected-icon').textContent = toolGlyphs[Math.abs(hashString(tool.name)) % toolGlyphs.length];
  form.reset();
  fields.replaceChildren();
  if (properties.length === 0) {
    const note = document.createElement('p');
    note.className = 'no-arguments';
    note.textContent = 'This tool takes no arguments. Run it to see the result.';
    fields.append(note);
  } else {
    const required = new Set(tool.inputSchema?.required ?? []);
    for (const [name, schema] of properties) fields.append(makeField(name, schema ?? {}, required.has(name)));
  }
  resetResult();
  renderToolList();
}

function getProperties(schema) {
  return isPlainObject(schema?.properties) ? Object.entries(schema.properties) : [];
}

function resolvedType(schema) {
  if (schema?.$ref) return 'json';
  if (schema?.enum) return 'enum';
  const type = Array.isArray(schema?.type) ? schema.type.find((part) => part !== 'null') : schema?.type;
  if (type) return type;
  if (schema?.properties || schema?.additionalProperties) return 'object';
  if (schema?.items) return 'array';
  if (schema?.oneOf || schema?.anyOf) return 'json';
  return 'string';
}

function makeField(name, schema, required) {
  const wrapper = document.createElement('div');
  wrapper.className = 'field';
  wrapper.dataset.name = name;
  const labelRow = document.createElement('div');
  labelRow.className = 'field-label-row';
  const label = document.createElement('label');
  label.htmlFor = `field-${name}`;
  label.className = 'field-label';
  label.textContent = name;
  if (required) {
    const mark = document.createElement('span');
    mark.className = 'required-mark';
    mark.textContent = ' *';
    label.append(mark);
  }
  const type = resolvedType(schema);
  const typeTag = document.createElement('span');
  typeTag.className = 'field-type';
  typeTag.textContent = type === 'enum' ? `enum · ${schema.enum.length}` : (schema.format ? `${type} · ${schema.format}` : type);
  labelRow.append(label, typeTag);

  let control;
  if (schema.enum && Array.isArray(schema.enum)) {
    control = document.createElement('select');
    control.className = 'field-control';
    control.dataset.valueType = 'enum';
    control.dataset.enumValues = JSON.stringify(schema.enum);
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Choose a value…';
    if (schema.default === undefined) placeholder.selected = true;
    control.append(placeholder);
    schema.enum.forEach((optionValue, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = typeof optionValue === 'string' ? optionValue : JSON.stringify(optionValue);
      if (Object.hasOwn(schema, 'default') && JSON.stringify(schema.default) === JSON.stringify(optionValue)) option.selected = true;
      control.append(option);
    });
  } else if (type === 'boolean') {
    const row = document.createElement('div');
    row.className = 'checkbox-row';
    control = document.createElement('input');
    control.type = 'checkbox';
    control.id = `field-${name}`;
    control.dataset.valueType = 'boolean';
    control.dataset.name = name;
    if (required) control.dataset.required = 'true';
    control.checked = schema.default === true;
    const description = document.createElement('span');
    description.textContent = schema.default === true ? 'Enabled' : 'Enable';
    control.addEventListener('change', () => { description.textContent = control.checked ? 'Enabled' : 'Enable'; });
    row.append(control, description);
    wrapper.append(labelRow, row);
    addDescription(wrapper, schema.description);
    return wrapper;
  } else if (type === 'object' || type === 'array' || type === 'json') {
    control = document.createElement('textarea');
    control.placeholder = type === 'array' ? '[\n  "value"\n]' : '{\n  "key": "value"\n}';
    control.dataset.valueType = type === 'array' || type === 'object' ? type : 'json';
    control.spellcheck = false;
    if (Object.hasOwn(schema, 'default')) control.value = JSON.stringify(schema.default, null, 2);
    else if (type === 'array') control.value = '';
    else control.value = '';
  } else {
    control = document.createElement('input');
    control.type = type === 'integer' || type === 'number' ? 'number' : 'text';
    control.className = 'field-control';
    control.inputMode = type === 'integer' || type === 'number' ? 'decimal' : 'text';
    if (type === 'integer' || type === 'number') {
      if (schema.minimum !== undefined) control.min = schema.minimum;
      if (schema.maximum !== undefined) control.max = schema.maximum;
      if (schema.multipleOf !== undefined) control.step = schema.multipleOf;
      else control.step = type === 'integer' ? '1' : 'any';
    }
    if (schema.format === 'email') control.type = 'email';
    if (schema.format === 'uri' || schema.format === 'url') control.type = 'url';
    if (schema.format === 'date') control.type = 'date';
    if (schema.format === 'date-time') control.type = 'datetime-local';
    control.placeholder = schema.examples?.[0] !== undefined ? String(schema.examples[0]) : (schema.default !== undefined ? String(schema.default) : `Enter ${name}…`);
    if (Object.hasOwn(schema, 'default')) control.value = String(schema.default);
    control.dataset.valueType = type === 'integer' || type === 'number' ? type : 'string';
  }
  control.id = `field-${name}`;
  if (!control.classList.contains('field-control')) control.className = 'field-control';
  control.dataset.name = name;
  if (required) control.dataset.required = 'true';
  wrapper.append(labelRow, control);
  addDescription(wrapper, schema.description);
  return wrapper;
}

function addDescription(wrapper, description) {
  if (!description) return;
  const hint = document.createElement('p');
  hint.className = 'field-hint';
  hint.textContent = description;
  wrapper.append(hint);
}

function readArguments() {
  const argumentsObject = {};
  for (const control of fields.querySelectorAll('[data-name]')) {
    const name = control.dataset.name;
    const type = control.dataset.valueType;
    let value;
    let empty = false;
    if (type === 'boolean') {
      value = control.checked;
    } else if (type === 'enum') {
      empty = control.value === '';
      if (!empty) value = JSON.parse(control.dataset.enumValues)[Number(control.value)];
    } else {
      const raw = control.value.trim();
      empty = raw === '';
      if (!empty) {
        try {
          if (type === 'number' || type === 'integer') value = Number(raw);
          else if (type === 'array' || type === 'object' || type === 'json') value = JSON.parse(raw);
          else value = raw;
        } catch {
          const expected = type === 'array' ? 'array' : type === 'object' ? 'object' : 'JSON';
          markInvalid(wrapperFor(control), control, `Enter valid ${expected} data.`);
          return { error: true };
        }
      }
    }
    const wrapper = wrapperFor(control);
    wrapper.classList.remove('invalid');
    wrapper.querySelector('.field-error')?.remove();
    if (empty) {
      if (control.dataset.required) {
        markInvalid(wrapper, control, 'This field is required.');
        return { error: true };
      }
      continue;
    }
    if (type === 'integer' && !Number.isInteger(value)) {
      markInvalid(wrapper, control, 'Enter a whole number.');
      return { error: true };
    }
    if ((type === 'number' || type === 'integer') && !Number.isFinite(value)) {
      markInvalid(wrapper, control, 'Enter a valid number.');
      return { error: true };
    }
    if ((type === 'array' && !Array.isArray(value)) || (type === 'object' && !isPlainObject(value))) {
      markInvalid(wrapper, control, type === 'array' ? 'Enter a JSON array.' : 'Enter a JSON object.');
      return { error: true };
    }
    argumentsObject[name] = value;
  }
  return { arguments: argumentsObject };
}

function wrapperFor(control) {
  return control.closest('.field');
}

function markInvalid(wrapper, control, message) {
  wrapper.classList.add('invalid');
  const error = document.createElement('span');
  error.className = 'field-error';
  error.textContent = message;
  wrapper.append(error);
  control.focus();
}

function setResultState(state, label) {
  const element = byId('result-state');
  element.className = `result-state ${state}`.trim();
  element.lastElementChild.textContent = label;
}

function resetResult() {
  setResultState('', 'Waiting');
  byId('result-kind').textContent = 'No output yet';
  byId('copy-result').classList.add('hidden');
  lastOutput = '';
  byId('result-content').innerHTML = '<div class="result-placeholder"><div class="terminal-mark">&gt;_</div><p>Run this tool to see its output here.</p><span>Results appear in real time</span></div>';
}

function renderResult(result) {
  const content = byId('result-content');
  content.replaceChildren();
  const outputStrings = [];
  const reportedError = result?.isError === true;
  const items = Array.isArray(result?.content) ? result.content : [];
  for (const item of items) {
    const block = document.createElement('div');
    block.className = 'output-block';
    const label = document.createElement('div');
    label.className = 'output-label';
    const kind = item?.type === 'text' ? (reportedError ? 'Tool reported an error' : 'Text') : (item?.type ? `${item.type} content` : 'Content');
    label.textContent = kind;
    block.append(label);
    const pre = document.createElement('pre');
    pre.className = `output-text${reportedError ? ' output-error' : ''}`;
    const value = item?.type === 'text' ? escapeText(item.text) : JSON.stringify(item, null, 2);
    pre.textContent = value;
    outputStrings.push(value);
    block.append(pre);
    content.append(block);
  }
  if (result?.structuredContent !== undefined) {
    const block = document.createElement('div');
    block.className = 'output-block';
    const label = document.createElement('div');
    label.className = 'output-label';
    label.textContent = 'Structured result';
    const pre = document.createElement('pre');
    pre.className = `output-json${reportedError ? ' output-error' : ''}`;
    const value = JSON.stringify(result.structuredContent, null, 2);
    pre.textContent = value ?? String(result.structuredContent);
    outputStrings.push(pre.textContent);
    block.append(label, pre);
    content.append(block);
  }
  if (!content.childElementCount) {
    const block = document.createElement('div');
    block.className = 'output-block';
    const label = document.createElement('div');
    label.className = 'output-label';
    label.textContent = reportedError ? 'Tool reported an error' : 'Result';
    const pre = document.createElement('pre');
    pre.className = `output-text${reportedError ? ' output-error' : ''}`;
    const value = JSON.stringify(result, null, 2) || 'The tool returned no content.';
    pre.textContent = value;
    outputStrings.push(value);
    block.append(label, pre);
    content.append(block);
  }
  lastOutput = outputStrings.join('\n\n');
  byId('result-kind').textContent = `${items.length + (result?.structuredContent !== undefined ? 1 : 0)} output ${items.length === 1 ? 'block' : 'blocks'}`;
  byId('copy-result').classList.toggle('hidden', !lastOutput);
  setResultState(reportedError ? 'error' : 'success', reportedError ? 'Tool error' : 'Complete');
}

async function runTool(event) {
  event.preventDefault();
  if (!selectedTool) return;
  const parsed = readArguments();
  if (parsed.error) return;
  const requestId = ++activeCall;
  const toolName = selectedTool.name;
  runButton.disabled = true;
  runButton.querySelector('span:nth-child(2)').textContent = 'Running…';
  setResultState('running', 'Running');
  byId('result-kind').textContent = 'Waiting for tool response';
  byId('result-content').innerHTML = '<div class="result-placeholder"><span class="spinner"></span><p>Calling tool…</p><span>The server is processing your request</span></div>';
  try {
    const response = await fetch(`/api/tools/${encodeURIComponent(toolName)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ arguments: parsed.arguments }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || payload.message || `The server returned HTTP ${response.status}.`);
    if (requestId === activeCall && selectedTool?.name === toolName) renderResult(payload.result ?? payload);
  } catch (error) {
    if (requestId !== activeCall || selectedTool?.name !== toolName) return;
    const content = byId('result-content');
    content.replaceChildren();
    const block = document.createElement('div');
    block.className = 'output-block';
    const label = document.createElement('div');
    label.className = 'output-label';
    label.textContent = 'Request failed';
    const pre = document.createElement('pre');
    pre.className = 'output-text output-error';
    pre.textContent = error instanceof Error ? error.message : 'The tool request failed.';
    block.append(label, pre);
    content.append(block);
    byId('result-kind').textContent = 'Call failed';
    lastOutput = pre.textContent;
    byId('copy-result').classList.remove('hidden');
    setResultState('error', 'Failed');
  } finally {
    if (requestId === activeCall) {
      runButton.disabled = false;
      runButton.querySelector('span:nth-child(2)').textContent = 'Run tool';
    }
  }
}

form.addEventListener('submit', runTool);
byId('refresh-button').addEventListener('click', loadTools);
byId('tool-search').addEventListener('input', () => renderToolList());
byId('copy-result').addEventListener('click', async () => {
  if (!lastOutput) return;
  try {
    await navigator.clipboard.writeText(lastOutput);
    byId('copy-result').firstChild.textContent = 'Copied ';
    setTimeout(() => { byId('copy-result').firstChild.textContent = 'Copy output '; }, 1100);
  } catch {
    byId('copy-result').firstChild.textContent = 'Select output to copy ';
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
    event.preventDefault();
    byId('tool-search').focus();
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && selectedTool) form.requestSubmit();
});

loadTools();
