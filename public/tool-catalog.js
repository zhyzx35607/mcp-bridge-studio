import { renderToolBatch } from './tool-batch.js';

const byId = (id) => document.getElementById(id);
const catalogApi = async (path, options = {}) => {
  const response = await fetch(path, {
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `The server returned HTTP ${response.status}.`);
  return payload;
};

const FAVORITES_KEY = 'relay.tool-catalog.favorites';
const RECENTS_KEY = 'relay.tool-catalog.recents';
const readSet = (key) => new Set(readArray(key));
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
let selectedId = '';
let activeFilter = 'all';
let activeTag = '';
let favorites = readSet(FAVORITES_KEY);
let recents = readArray(RECENTS_KEY);

function toolId(tool) {
  return tool.id || `${tool.serverId}/${tool.name}`;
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

function setActiveTab() {
  document.querySelectorAll('.workspace-tab[role="tab"]').forEach((tab) => {
    tab.classList.remove('active');
    tab.setAttribute('aria-selected', 'false');
  });
  const tab = byId('tool-catalog-tab');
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
  byId('crumb-tool').textContent = 'Tool catalog';
}

function profileOptionLabel(profile) {
  return `${profile.name} · ${profile.transport === 'http' ? 'HTTP' : 'stdio'}`;
}

function renderProfiles() {
  const select = byId('tool-catalog-profile');
  const selected = select.value;
  select.replaceChildren(new Option('Choose a saved profile…', ''));
  for (const profile of profiles) select.append(new Option(profileOptionLabel(profile), profile.id));
  if (profiles.some((profile) => profile.id === selected)) select.value = selected;
  else if (profiles.length === 1) select.value = profiles[0].id;
  const connectButton = byId('tool-catalog-connect-button');
  connectButton.disabled = profiles.length === 0;
  connectButton.title = profiles.length ? '' : 'Save a profile in Explorer first.';
}

function renderSessionSummary() {
  const connected = new Map(sessions.map((session) => [session.id, session]));
  const count = tools.length;
  byId('tool-catalog-count').textContent = String(count);
  byId('tool-catalog-favorite-count').textContent = String(tools.filter((tool) => favorites.has(toolId(tool))).length);
  const header = document.querySelector('.tool-catalog-heading p');
  const serverCount = sessions.length;
  header.textContent = serverCount
    ? `${count} tools across ${serverCount} connected ${serverCount === 1 ? 'server' : 'servers'}. Search, inspect, and run a tool from here.`
    : 'Connect a saved profile to discover its tools.';
  byId('tool-catalog-profile').querySelectorAll('option').forEach((option) => {
    const profile = profiles.find((entry) => entry.id === option.value);
    if (profile) option.textContent = `${profileOptionLabel(profile)}${connected.has(profile.id) ? ' · connected' : ''}`;
  });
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
  label.textContent = 'TAGS';
  container.append(label);
  const all = document.createElement('button');
  all.type = 'button';
  all.className = `catalog-tag${activeTag ? '' : ' active'}`;
  all.textContent = 'All tags';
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

function visibleTools() {
  const query = byId('tool-catalog-search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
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
  const entries = visibleTools();
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'tool-catalog-empty';
    empty.textContent = tools.length ? 'No tools match these filters.' : 'Connect a saved profile to discover its tools.';
    container.append(empty);
    return;
  }
  for (const tool of entries) {
    const row = document.createElement('div');
    row.className = `tool-catalog-item${toolId(tool) === selectedId ? ' active' : ''}`;
    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'tool-catalog-item-main';
    select.setAttribute('aria-pressed', String(toolId(tool) === selectedId));
    const name = document.createElement('strong');
    name.textContent = tool.name;
    const server = document.createElement('span');
    server.className = 'tool-catalog-item-server';
    server.textContent = tool.server || 'Connected server';
    const description = document.createElement('span');
    description.className = 'tool-catalog-item-description';
    description.textContent = tool.description || 'No description provided.';
    const meta = document.createElement('span');
    meta.className = 'tool-catalog-item-tags';
    for (const tag of tagsFor(tool).slice(0, 3)) {
      const chip = document.createElement('span');
      chip.textContent = tag;
      meta.append(chip);
    }
    select.append(name, server, description, meta);
    select.addEventListener('click', () => { selectedId = toolId(tool); render(); });
    const favorite = document.createElement('button');
    favorite.type = 'button';
    favorite.className = `tool-catalog-favorite${favorites.has(toolId(tool)) ? ' is-favorite' : ''}`;
    favorite.setAttribute('aria-label', `${favorites.has(toolId(tool)) ? 'Remove' : 'Add'} ${tool.name} ${favorites.has(toolId(tool)) ? 'from' : 'to'} favorites`);
    favorite.textContent = favorites.has(toolId(tool)) ? '★' : '☆';
    favorite.addEventListener('click', () => toggleFavorite(tool));
    row.append(select, favorite);
    container.append(row);
  }
}

function humanType(schema = {}) {
  if (Array.isArray(schema.enum)) return 'choice';
  if (schema.$ref || schema.oneOf || schema.anyOf) return 'JSON';
  if (Array.isArray(schema.type)) return schema.type.filter((type) => type !== 'null').join(' or ') || 'value';
  return schema.type || (schema.properties ? 'object' : schema.items ? 'array' : 'value');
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
  if (type === 'string' || type === 'choice') return 'example';
  if (type === 'number' || type === 'integer') return 1;
  if (type === 'boolean') return true;
  if (type === 'array') return [];
  if (type === 'object' || type === 'JSON') return {};
  return 'example';
}

function createInput(tool, name, schema, required, initialValue) {
  const field = document.createElement('label');
  field.className = 'tool-catalog-field';
  const heading = document.createElement('span');
  heading.className = 'tool-catalog-field-heading';
  const title = document.createElement('strong');
  title.textContent = name;
  const state = document.createElement('span');
  state.className = required ? 'required' : 'optional';
  state.textContent = required ? 'required' : 'optional';
  heading.append(title, state);
  const type = humanType(schema);
  let control;
  if (schema.type === 'boolean') {
    const wrap = document.createElement('span');
    wrap.className = 'tool-catalog-checkbox';
    control = document.createElement('input');
    control.type = 'checkbox';
    control.checked = initialValue === true || (initialValue === undefined && schema.default === true);
    wrap.append(control);
    wrap.append(document.createTextNode('Enabled'));
    control.dataset.field = name;
    field.append(heading, wrap);
  } else if (Array.isArray(schema.enum)) {
    control = document.createElement('select');
    control.className = 'tool-catalog-control';
    control.dataset.field = name;
    for (const value of schema.enum) control.append(new Option(String(value), String(value)));
    const selection = initialValue ?? schema.default ?? schema.enum[0];
    control.value = String(selection);
    field.append(heading, control);
  } else if (type === 'object' || type === 'array' || type === 'JSON') {
    control = document.createElement('textarea');
    control.className = 'tool-catalog-control tool-catalog-json-control';
    control.rows = 3;
    control.placeholder = type === 'array' ? '[]' : '{}';
    control.value = valueText(initialValue ?? schema.default ?? '');
    control.dataset.field = name;
    field.append(heading, control);
  } else {
    control = document.createElement('input');
    control.className = 'tool-catalog-control';
    control.type = type === 'number' || type === 'integer' ? 'number' : 'text';
    if (type === 'number') control.step = 'any';
    if (type === 'integer') control.step = '1';
    if (schema.minimum !== undefined) control.min = String(schema.minimum);
    if (schema.maximum !== undefined) control.max = String(schema.maximum);
    control.value = initialValue === undefined ? (schema.default === undefined ? '' : String(schema.default)) : String(initialValue);
    control.dataset.field = name;
    field.append(heading, control);
  }
  if (required && control.type !== 'checkbox') control.required = true;
  control.dataset.kind = type;
  const help = document.createElement('span');
  help.className = 'tool-catalog-field-help';
  help.textContent = schema.description || `${type}${schema.format ? ` · ${schema.format}` : ''}`;
  field.append(help);
  const example = exampleValue(tool, name, schema);
  const sample = document.createElement('span');
  sample.className = 'tool-catalog-example-value';
  sample.textContent = `Example: ${valueText(example)}`;
  field.append(sample);
  return field;
}

function readArguments(form, tool) {
  const args = {};
  const properties = tool.inputSchema?.properties && typeof tool.inputSchema.properties === 'object'
    ? tool.inputSchema.properties : {};
  const required = new Set(tool.inputSchema?.required || []);
  for (const control of form.querySelectorAll('[data-field]')) {
    const name = control.dataset.field;
    const schema = properties[name] || {};
    const kind = control.dataset.kind;
    if (control.type === 'checkbox') {
      args[name] = control.checked;
      continue;
    }
    const value = control.value;
    if (value === '' && !required.has(name)) continue;
    if (kind === 'number' || kind === 'integer') {
      const number = Number(value);
      if (!Number.isFinite(number)) throw new Error(`${name} must be a number.`);
      if (kind === 'integer' && !Number.isInteger(number)) throw new Error(`${name} must be an integer.`);
      args[name] = number;
    } else if (kind === 'object' || kind === 'array' || kind === 'JSON') {
      let parsed;
      try { parsed = JSON.parse(value); } catch { throw new Error(`${name} must contain valid JSON.`); }
      if (kind === 'object' && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error(`${name} must be a JSON object.`);
      if (kind === 'array' && !Array.isArray(parsed)) throw new Error(`${name} must be a JSON array.`);
      args[name] = parsed;
    } else {
      args[name] = Array.isArray(schema.enum) ? schema.enum.find((entry) => String(entry) === value) : value;
    }
    if (schema.enum && !schema.enum.map(String).includes(String(args[name]))) throw new Error(`${name} must be one of: ${schema.enum.join(', ')}.`);
  }
  return args;
}

function setInputValues(form, args) {
  for (const control of form.querySelectorAll('[data-field]')) {
    const value = args[control.dataset.field];
    if (value === undefined) continue;
    if (control.type === 'checkbox') control.checked = value === true;
    else control.value = value !== null && typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
  }
}

function buildSnippet(tool, args, typescript = false) {
  const endpoint = `/api/tool-catalog/${encodeURIComponent(tool.serverId)}/${encodeURIComponent(tool.name)}/call`;
  if (!typescript) return JSON.stringify({ method: 'POST', path: endpoint, body: { arguments: args } }, null, 2);
  return `const response = await fetch(${JSON.stringify(endpoint)}, {\n  method: "POST",\n  headers: { "Content-Type": "application/json" },\n  body: JSON.stringify({ arguments: ${JSON.stringify(args, null, 2).replace(/\n/g, '\n  ')} }),\n});\nconst result = await response.json();`;
}

function renderSnippets(tool, form) {
  let args = {};
  try { args = readArguments(form, tool); } catch { /* Keep useful snippets visible while inputs are incomplete. */ }
  const json = byId('tool-catalog-json-snippet');
  const typescript = byId('tool-catalog-ts-snippet');
  if (json) json.textContent = buildSnippet(tool, args);
  if (typescript) typescript.textContent = buildSnippet(tool, args, true);
}

function renderExamples(tool, form) {
  const container = document.createElement('section');
  container.className = 'tool-catalog-examples';
  const heading = document.createElement('div');
  heading.className = 'tool-catalog-subheading';
  heading.innerHTML = '<span class="section-kicker">PRACTICAL INPUTS</span><span>Examples</span>';
  container.append(heading);
  const examples = Array.isArray(tool.examples) ? tool.examples : [];
  if (examples.length) {
    for (const [index, example] of examples.entries()) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'tool-catalog-example';
      const label = document.createElement('strong');
      label.textContent = example.label || `Example ${index + 1}`;
      const json = document.createElement('code');
      json.textContent = JSON.stringify(example.arguments || {}, null, 2);
      item.append(label, json);
      item.addEventListener('click', () => { setInputValues(form, example.arguments || {}); renderSnippets(tool, form); });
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
    empty.innerHTML = '<span class="tool-catalog-empty-mark">⌘</span><h3>Select a tool</h3><p>Its server, inputs, practical examples, and call snippets will appear here.</p>';
    detail.append(empty);
    return;
  }
  const intro = document.createElement('header');
  intro.className = 'tool-catalog-detail-heading';
  const introCopy = document.createElement('div');
  introCopy.className = 'tool-catalog-detail-copy';
  const server = document.createElement('div');
  server.className = 'tool-catalog-detail-server';
  server.textContent = `${tool.server || 'Connected server'}${tool.capability ? ` · ${tool.capability}` : ''}`;
  const title = document.createElement('h3');
  title.textContent = tool.name;
  const description = document.createElement('p');
  description.textContent = tool.description || 'This tool does not have a description.';
  introCopy.append(server, title, description);
  const favorite = document.createElement('button');
  favorite.type = 'button';
  favorite.className = `tool-catalog-detail-favorite${favorites.has(toolId(tool)) ? ' is-favorite' : ''}`;
  favorite.textContent = favorites.has(toolId(tool)) ? '★ Favorite' : '☆ Favorite';
  favorite.addEventListener('click', () => toggleFavorite(tool));
  intro.append(introCopy, favorite);

  const schema = tool.inputSchema || {};
  const properties = Array.isArray(tool.inputFields)
    ? tool.inputFields.map((field) => [field.name, field.schema])
    : schema.properties && typeof schema.properties === 'object' ? Object.entries(schema.properties) : [];
  const required = new Set(Array.isArray(tool.inputFields) ? tool.inputFields.filter((field) => field.required).map((field) => field.name) : schema.required || []);
  const fields = document.createElement('form');
  fields.className = 'tool-catalog-input-form';
  const argsHeader = document.createElement('div');
  argsHeader.className = 'tool-catalog-subheading';
  const label = document.createElement('span');
  label.className = 'section-kicker';
  label.textContent = 'INPUT SCHEMA';
  const summary = document.createElement('span');
  summary.textContent = properties.length ? `${properties.length} ${properties.length === 1 ? 'input' : 'inputs'}` : 'No inputs';
  argsHeader.append(label, summary);
  fields.append(argsHeader);
  if (!properties.length) {
    const note = document.createElement('p');
    note.className = 'tool-catalog-no-inputs';
    note.textContent = 'This tool takes no arguments.';
    fields.append(note);
  } else {
    for (const [name, fieldSchema] of properties) fields.append(createInput(tool, name, fieldSchema || {}, required.has(name), undefined));
  }
  const actions = document.createElement('div');
  actions.className = 'tool-catalog-run-actions';
  const hint = document.createElement('span');
  hint.textContent = `${required.size} required · ${Math.max(0, properties.length - required.size)} optional`;
  const run = document.createElement('button');
  run.type = 'submit';
  run.className = 'workflow-button';
  run.innerHTML = '<span aria-hidden="true">▶</span> Run tool';
  actions.append(hint);
  if (sessions.some((session) => session.id === tool.serverId)) {
    const openInExplorer = document.createElement('button');
    openInExplorer.type = 'button';
    openInExplorer.className = 'workflow-button secondary';
    openInExplorer.textContent = 'Open in Explorer';
    openInExplorer.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('tool-catalog:open-in-explorer', {
        detail: { serverId: tool.serverId, toolName: tool.name },
      }));
    });
    actions.append(openInExplorer);
  }
  actions.append(run);
  fields.append(actions);
  const result = document.createElement('section');
  result.className = 'tool-catalog-run-result hidden';
  result.setAttribute('aria-live', 'polite');
  result.innerHTML = '<div class="tool-catalog-subheading"><span class="section-kicker">CALL RESULT</span><button type="button" class="workflow-button secondary" data-copy-result>Copy</button></div><div class="tool-catalog-run-content" data-call-content></div><details class="tool-catalog-raw-result"><summary>View raw result</summary><pre data-raw-result></pre></details>';
  fields.append(result);
  const snippets = document.createElement('section');
  snippets.className = 'tool-catalog-snippets';
  const snippetsHeading = document.createElement('div');
  snippetsHeading.className = 'tool-catalog-subheading';
  snippetsHeading.innerHTML = '<span class="section-kicker">CALL SNIPPETS</span><span>Copy and adapt</span>';
  snippets.append(snippetsHeading);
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
    copy.textContent = 'Copy';
    const pre = document.createElement('pre');
    pre.id = `tool-catalog-${kind}-snippet`;
    copy.addEventListener('click', () => copyText(pre.textContent, copy));
    top.append(caption, copy);
    card.append(top, pre);
    snippets.append(card);
  }
  fields.addEventListener('input', () => renderSnippets(tool, fields));
  fields.addEventListener('change', () => renderSnippets(tool, fields));
  fields.addEventListener('submit', (event) => { event.preventDefault(); void runCatalogTool(tool, fields, result, run); });
  result.querySelector('[data-copy-result]').addEventListener('click', (event) => copyText(result.querySelector('[data-raw-result]').textContent, event.currentTarget));
  detail.append(intro, renderExamples(tool, fields), fields, snippets);
  renderToolBatch(detail, tool);
  renderSnippets(tool, fields);
}

function toggleFavorite(tool) {
  const id = toolId(tool);
  if (favorites.has(id)) favorites.delete(id);
  else favorites.add(id);
  localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favorites]));
  render();
}

async function runCatalogTool(tool, form, result, button) {
  if (!form.reportValidity()) return;
  let args;
  try { args = readArguments(form, tool); }
  catch (error) { setNotice(error instanceof Error ? error.message : 'Check the tool inputs.', true); return; }
  setNotice('');
  button.disabled = true;
  button.textContent = 'Running…';
  result.classList.remove('hidden');
  result.querySelector('[data-call-content]').textContent = 'Calling the connected server…';
  result.querySelector('[data-raw-result]').textContent = '';
  result.querySelector('.tool-catalog-raw-result').open = false;
  try {
    const payload = await catalogApi(`/api/tool-catalog/${encodeURIComponent(tool.serverId)}/${encodeURIComponent(tool.name)}/call`, {
      method: 'POST', body: JSON.stringify({ arguments: args }),
    });
    const output = payload.result ?? payload;
    result.querySelector('[data-raw-result]').textContent = typeof output === 'string' ? output : JSON.stringify(output, null, 2);
    renderCatalogCallResult(output, payload.media, result.querySelector('[data-call-content]'));
    const id = toolId(tool);
    recents = [id, ...recents.filter((entry) => entry !== id)].slice(0, 12);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(recents));
    renderList();
    setNotice(`Completed ${tool.name} on ${tool.server || 'the connected server'}.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The tool call failed.';
    result.querySelector('[data-call-content]').textContent = message;
    result.querySelector('[data-raw-result]').textContent = message;
    setNotice('The tool call failed. Review the result details and try again.', true);
  } finally {
    button.disabled = false;
    button.innerHTML = '<span aria-hidden="true">▶</span> Run tool';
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
    label.textContent = item?.type === 'text' ? (result.isError ? 'Tool error' : 'Text')
      : item?.type === 'image' ? 'Image'
        : item?.type === 'audio' ? 'Audio'
          : item?.type ? `${item.type} content` : 'Content';
    block.append(label);

    const descriptor = media.find((candidate) => candidate.contentIndex === contentIndex);
    if ((item?.type === 'image' || item?.type === 'audio') && descriptor?.previewUrl && descriptor?.downloadUrl) {
      const mimeType = descriptor.mimeType || item.mimeType || `${item.type}/*`;
      if (item.type === 'image') {
        const image = document.createElement('img');
        image.className = 'tool-media-image';
        image.src = descriptor.previewUrl;
        image.alt = descriptor.name || 'Image returned by the tool';
        block.append(image);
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
        note.textContent = 'This browser could not play the audio. Download the original file.';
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
      info.textContent = [descriptor.name || 'Media file', mimeType, size].filter(Boolean).join(' · ');
      const download = document.createElement('a');
      download.className = 'tool-media-download';
      download.href = descriptor.downloadUrl;
      download.download = descriptor.name || '';
      download.textContent = 'Download original file';
      block.append(info, download);
    } else if (item?.type === 'image' || item?.type === 'audio') {
      const note = document.createElement('p');
      note.className = 'tool-media-note';
      note.setAttribute('role', 'status');
      note.textContent = item.type === 'image'
        ? 'Image data is unavailable for preview. Expand the raw result to inspect it.'
        : 'Audio data is unavailable. Expand the raw result to inspect it.';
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
    if (!tools.some((tool) => toolId(tool) === selectedId)) selectedId = tools[0] ? toolId(tools[0]) : '';
    renderProfiles();
    render();
    setNotice('');
  } catch (error) {
    setNotice(error instanceof Error ? error.message : 'Could not load the connected tool catalog.', true);
    if (!tools.length) {
      byId('tool-catalog-list').replaceChildren(Object.assign(document.createElement('div'), {
        className: 'tool-catalog-empty', textContent: 'The catalog is unavailable. Connect a server or refresh to try again.',
      }));
    }
  } finally {
    refresh.disabled = false;
  }
}

async function connectProfile() {
  const profile = profiles.find((entry) => entry.id === byId('tool-catalog-profile').value);
  if (!profile) { setNotice('Choose a saved profile first.', true); return; }
  const button = byId('tool-catalog-connect-button');
  button.disabled = true;
  button.textContent = 'Connecting…';
  try {
    await catalogApi('/api/playground/connect/add', { method: 'POST', body: JSON.stringify({ profile }) });
    setNotice(`Connected ${profile.name}.`);
    await refreshCatalog();
  } catch (error) {
    setNotice(error instanceof Error ? error.message : `Could not connect ${profile.name}.`, true);
  } finally {
    button.disabled = false;
    button.textContent = 'Connect server';
  }
}

async function copyText(value, button) {
  try {
    await navigator.clipboard.writeText(value);
    const original = button.textContent;
    button.textContent = 'Copied';
    setTimeout(() => { button.textContent = original; }, 900);
  } catch {
    setNotice('Clipboard access is unavailable in this browser.', true);
  }
}

byId('tool-catalog-tab').addEventListener('click', () => {
  setActiveTab();
  void refreshCatalog();
});
window.addEventListener('tool-catalog:recents-updated', () => {
  recents = readArray(RECENTS_KEY);
  renderList();
});
for (const id of ['explorer-tab', 'recipes-tab', 'tool-recipes-tab', 'workflows-tab', 'gallery-tab', 'openapi-tab']) {
  byId(id).addEventListener('click', () => {
    byId('tool-catalog-view').classList.add('hidden');
    byId('tool-catalog-tab').classList.remove('active');
    byId('tool-catalog-tab').setAttribute('aria-selected', 'false');
  });
}
byId('tool-catalog-refresh').addEventListener('click', refreshCatalog);
byId('tool-catalog-connect-button').addEventListener('click', connectProfile);
byId('tool-catalog-search').addEventListener('input', renderList);
byId('tool-catalog-filters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  activeFilter = button.dataset.filter;
  byId('tool-catalog-filters').querySelectorAll('[data-filter]').forEach((filter) => filter.classList.toggle('active', filter === button));
  renderList();
});

