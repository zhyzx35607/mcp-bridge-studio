const byId = (id) => document.getElementById(id);
const list = byId('tool-list');
const form = byId('tool-form');
const fields = byId('form-fields');
const runButton = byId('run-button');

let tools = [];
let resources = [];
let resourceTemplates = [];
let prompts = [];
let promptCatalogError = '';
let profiles = [];
let activeProfile = null;
let connectionActive = false;
let activeCatalog = 'tools';
let selectedTool = null;
let selectedResource = null;
let lastOutput = '';
let lastRequest = '';
let rawResult = '';
let activeCall = 0;
let recentCalls = [];
let recentResources = loadRecentResources();
let galleryArtifacts = [];
let compareArtifactIds = new Set();
let recipes = [];

const toolGlyphs = ['⌘', '⌁', '⌖', '⌕', '⌘', '↗', '⌗', '◇'];
const escapeText = (value) => String(value ?? '');
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function setConnection(state, label) {
  const connection = document.querySelector('.connection');
  const discovery = byId('discovery-summary');
  connection.classList.toggle('connected', state === 'connected');
  connection.classList.toggle('failed', state === 'failed');
  discovery.classList.toggle('connected', state === 'connected');
  byId('connection-label').textContent = label;
  byId('transport-label').textContent = state === 'connected' ? `Connected over ${activeProfile?.transport === 'http' ? 'HTTP' : 'stdio'}` : state === 'failed' ? 'Server unavailable' : 'No server connected';
  byId('bridge-label').textContent = state === 'connected' ? activeProfile?.name || 'Ready to inspect' : state === 'failed' ? 'Check the connection details' : 'Choose a local server';
  byId('disconnect-button').disabled = state !== 'connected';
  byId('reconnect-button').disabled = !activeProfile;
  byId('endpoint-label').textContent = state === 'connected' ? (activeProfile?.transport === 'http' ? activeProfile.url : `${activeProfile?.command} ${(activeProfile?.args ?? []).join(' ')}`) : 'No active server';
  byId('transport-kind').textContent = state === 'connected' ? (activeProfile?.transport === 'http' ? 'STREAMABLE HTTP' : 'STDIO') : 'DISCONNECTED';
  byId('discovery-label').textContent = state === 'connected' ? `${tools.length} tools · ${resources.length} resources · ${prompts.length} prompts discovered from ${activeProfile?.name || 'server'}.` : state === 'failed' ? 'Connection failed. Check the server details and reconnect.' : 'No server connected. Add a stdio command or HTTP endpoint to begin.';
}

function showPageError(message) {
  const error = byId('page-error');
  error.textContent = message;
  error.classList.remove('hidden');
}

function showRecipeNotice(message, isError = false) {
  const notice = byId('recipe-notice');
  notice.textContent = message;
  notice.classList.toggle('error', isError);
  notice.classList.toggle('hidden', !message);
}

function hidePageError() {
  byId('page-error').classList.add('hidden');
}

async function api(path, options = {}) {
  const response = await fetch(path, { headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) }, ...options });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || payload.message || `The server returned HTTP ${response.status}.`);
  return payload;
}

async function loadProfiles() {
  try {
    const payload = await api('/api/playground/profiles');
    profiles = Array.isArray(payload.profiles) ? payload.profiles : [];
    const select = byId('saved-profile');
    const selected = select.value;
    select.replaceChildren(new Option('New connection…', ''));
    for (const profile of profiles) select.append(new Option(profile.name, profile.id));
    if (profiles.some((profile) => profile.id === selected)) select.value = selected;
    else if (activeProfile && profiles.some((profile) => profile.id === activeProfile.id)) select.value = activeProfile.id;
  } catch (error) {
    showPageError(`Could not load saved profiles. ${error instanceof Error ? error.message : ''}`.trim());
  }
}

async function loadState() {
  const refresh = byId('refresh-button');
  refresh.disabled = true;
  hidePageError();
  try {
    const payload = await api('/api/playground/state');
    activeProfile = payload.profile ?? null;
    connectionActive = Boolean(payload.connected);
    tools = Array.isArray(payload.tools) ? payload.tools : [];
    resources = Array.isArray(payload.resources) ? payload.resources : [];
    resourceTemplates = Array.isArray(payload.resourceTemplates) ? payload.resourceTemplates : [];
    prompts = Array.isArray(payload.prompts) ? payload.prompts : [];
    promptCatalogError = '';
    try {
      const promptCatalog = await api('/api/prompt-templates');
      prompts = Array.isArray(promptCatalog.prompts) ? promptCatalog.prompts : prompts;
    } catch (error) {
      prompts = [];
      if (connectionActive) promptCatalogError = error instanceof Error ? error.message : '无法列举服务器提示词。';
    }
    setConnection(payload.connected ? 'connected' : (payload.error ? 'failed' : 'idle'), payload.connected ? 'Connected' : (payload.error ? 'Disconnected' : 'Connect a server'));
    if (activeProfile) fillProfile(activeProfile);
    byId('tool-tab-count').textContent = String(tools.length);
    byId('resource-count').textContent = String(resources.length + resourceTemplates.length);
    byId('prompt-count').textContent = String(prompts.length);
    byId('tool-count').textContent = String(activeCatalog === 'tools' ? tools.length : activeCatalog === 'resources' ? resources.length + resourceTemplates.length : prompts.length);
    renderToolList();
    if (selectedTool) {
      const stillAvailable = tools.find((tool) => tool.name === selectedTool.name);
      if (stillAvailable) selectTool(stillAvailable);
      else clearSelection();
    }
    if (!selectedTool && !byId('catalog-view').classList.contains('hidden')) {
      if (activeCatalog === 'resources' && selectedResource) {
        const current = [...resources, ...resourceTemplates].find((resource) => (resource.uri || resource.uriTemplate) === (selectedResource.uri || selectedResource.uriTemplate));
        if (current) openCatalogItem('resources', current);
        else { selectedResource = null; renderCatalog(activeCatalog); }
      } else renderCatalog(activeCatalog);
    }
    if (payload.error) showPageError(payload.error);
    if (tools.length === 0) {
      byId('empty-title').textContent = payload.connected ? 'No tools found.' : 'Connect a server to get started.';
      byId('empty-copy').textContent = payload.connected ? 'The server is connected, but it has not exposed any tools yet. Browse resources and prompts from the catalog.' : 'Enter a local stdio command or Streamable HTTP endpoint above, then inspect its tools and schemas here.';
    }
  } catch (error) {
    setConnection('failed', 'Disconnected');
    connectionActive = false;
    tools = [];
    resources = [];
    resourceTemplates = [];
    prompts = [];
    promptCatalogError = '';
    byId('tool-count').textContent = '0';
    renderToolList(error instanceof Error ? error.message : 'Could not load tools.');
    clearSelection();
    showPageError(`Could not load connection state. ${error instanceof Error ? error.message : ''}`.trim());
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
  const entries = activeCatalog === 'tools' ? tools : activeCatalog === 'resources' ? [...resources, ...resourceTemplates] : prompts;
  const filtered = entries.filter((tool) => `${tool.name ?? tool.title ?? tool.uri ?? tool.uriTemplate ?? ''} ${tool.description ?? tool.title ?? ''} ${tool.mimeType ?? ''}`.toLowerCase().includes(query));
  if (!filtered.length) {
    const message = document.createElement('div');
    message.className = 'list-message';
    message.textContent = entries.length ? 'No entries match your search.' : `This server has no ${activeCatalog} yet.`;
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
    const entryName = tool.name ?? tool.title ?? tool.uri ?? tool.uriTemplate ?? 'entry';
    icon.textContent = toolGlyphs[Math.abs(hashString(entryName)) % toolGlyphs.length];
    const copy = document.createElement('span');
    copy.className = 'tool-item-copy';
    const name = document.createElement('span');
    name.className = 'tool-item-name';
    name.textContent = entryName;
    const description = document.createElement('span');
    description.className = 'tool-item-desc';
    const resourceMime = activeCatalog === 'resources' && tool.mimeType ? ` · ${tool.mimeType}` : '';
    const argumentSummary = activeCatalog === 'prompts' && Array.isArray(tool.arguments)
      ? ` · ${tool.arguments.length} 个参数`
      : '';
    description.textContent = `${tool.description || tool.title || (activeCatalog === 'resources' ? tool.uri || tool.uriTemplate : activeCatalog === 'prompts' ? '服务器未提供用途说明' : 'No description')}${resourceMime}${argumentSummary}`;
    copy.append(name, description);
    const arrow = document.createElement('span');
    arrow.className = 'tool-item-arrow';
    arrow.textContent = '›';
    button.append(icon, copy, arrow);
    if (activeCatalog === 'resources') {
      button.dataset.resourceUri = tool.uri || '';
      button.dataset.resourceTemplate = tool.uriTemplate || '';
    }
    button.addEventListener('click', () => activeCatalog === 'tools' ? selectTool(tool) : openCatalogItem(activeCatalog, tool));
    list.append(button);
  });
}

function fillProfile(profile) {
  byId('saved-profile').value = profile.id || '';
  byId('profile-name').value = profile.name || '';
  byId('profile-transport').value = profile.transport || 'stdio';
  byId('profile-command').value = profile.command || '';
  byId('profile-args').value = (profile.args || []).join('\n');
  byId('profile-cwd').value = profile.cwd || '';
  byId('profile-url').value = profile.url || '';
  updateTransportFields();
}

function updateTransportFields() {
  const http = byId('profile-transport').value === 'http';
  document.querySelectorAll('.stdio-field').forEach((field) => field.classList.toggle('hidden', http));
  document.querySelectorAll('.http-field').forEach((field) => field.classList.toggle('hidden', !http));
  byId('profile-command').required = !http;
  byId('profile-url').required = http;
}

function readProfile() {
  const profile = {
    id: byId('saved-profile').value || undefined,
    name: byId('profile-name').value.trim(),
    transport: byId('profile-transport').value,
  };
  if (!profile.name) throw new Error('Enter a name for this connection profile.');
  if (profile.transport === 'stdio') {
    profile.command = byId('profile-command').value.trim();
    if (!profile.command) throw new Error('Enter a command to start the MCP server.');
    profile.args = byId('profile-args').value.split(/\r?\n/).filter((argument) => argument.length > 0);
    profile.cwd = byId('profile-cwd').value.trim() || undefined;
  } else {
    profile.url = byId('profile-url').value.trim();
    if (!profile.url) throw new Error('Enter a Streamable HTTP endpoint.');
  }
  return profile;
}

function selectCatalog(type) {
  if (byId('openapi-tab')?.classList.contains('active')) byId('explorer-tab').click();
  activeCatalog = type;
  if (type !== 'resources') selectedResource = null;
  const labels = { tools: 'Tools', resources: 'Resources', prompts: '提示词' };
  byId('catalog-title').textContent = labels[type];
  byId('tool-search').placeholder = type === 'resources' ? 'Find a resource…' : type === 'prompts' ? '搜索提示词…' : 'Find a tool…';
  byId('tool-search').setAttribute('aria-label', type === 'prompts' ? '搜索提示词' : `Find a ${type === 'resources' ? 'resource' : 'tool'}`);
  byId('tool-count').textContent = String(type === 'tools' ? tools.length : type === 'resources' ? resources.length + resourceTemplates.length : prompts.length);
  for (const tab of document.querySelectorAll('.rail-tab')) {
    const active = tab.dataset.catalog === type;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  selectedTool = null;
  byId('tool-view').classList.add('hidden');
  byId('empty-state').classList.toggle('hidden', type !== 'tools');
  if (type === 'tools') {
    byId('empty-title').textContent = tools.length ? 'Your tools, in one place.' : 'No tools found.';
    byId('empty-copy').textContent = tools.length ? 'Choose a tool from the workspace to inspect its schema and run it against your MCP server.' : 'The server is connected, but it has not exposed any tools yet.';
  }
  byId('catalog-view').classList.toggle('hidden', type === 'tools');
  if (type !== 'tools') renderCatalog(type);
  else {
    byId('crumb-tool').textContent = 'Explorer';
    renderToolList();
  }
  renderToolList();
}

function openCatalogItem(type, item) {
  if (type === 'resources') {
    selectedResource = item;
    renderResourceReader(item);
    return;
  }
  selectCatalog(type);
  byId('empty-state').classList.add('hidden');
  const view = byId('catalog-view');
  revokeResourceDownload(view);
  view.replaceChildren();
  const panel = document.createElement('section');
  panel.className = 'panel catalog-detail';
  const heading = document.createElement('div');
  heading.className = 'catalog-detail-heading';
  const kicker = document.createElement('div');
  kicker.className = 'section-kicker';
  kicker.textContent = type === 'prompts' ? 'MCP 提示词' : 'MCP ENTRY';
  const title = document.createElement('h2');
  title.textContent = item.name || item.title || item.uri || 'Unnamed entry';
  const description = document.createElement('p');
  description.textContent = item.description || item.title || item.uri || (type === 'prompts' ? '服务器未提供用途说明。' : 'No description provided.');
  heading.append(kicker, title, description);
  panel.append(heading);
  if (type === 'prompts') {
    renderPromptComposer(item, panel);
  } else {
    const details = document.createElement('details');
    details.className = 'catalog-raw';
    const summary = document.createElement('summary');
    summary.textContent = 'Entry metadata';
    const pre = document.createElement('pre');
    pre.className = 'output-json';
    pre.textContent = JSON.stringify(item, null, 2);
    details.append(summary, pre);
    panel.append(details);
  }
  view.append(panel);
  byId('crumb-tool').textContent = title.textContent;
}

function renderPromptComposer(prompt, panel) {
  const form = document.createElement('form');
  form.className = 'prompt-form';
  form.setAttribute('aria-label', `${prompt.name} 的参数`);
  const argumentsList = Array.isArray(prompt.arguments) ? prompt.arguments : [];
  if (argumentsList.length) {
    const fields = document.createElement('div');
    fields.className = 'prompt-fields';
    for (const argument of argumentsList) {
      const label = document.createElement('label');
      label.className = 'field prompt-field';
      const caption = document.createElement('span');
      caption.className = 'field-label';
      caption.textContent = argument.required ? `${argument.name}（必填）` : `${argument.name}（可选）`;
      const input = document.createElement('input');
      input.className = 'field-control';
      input.name = argument.name;
      input.autocomplete = 'off';
      input.placeholder = argument.required ? '请填写参数' : '可留空';
      input.required = Boolean(argument.required);
      if (argument.description) input.setAttribute('aria-describedby', `prompt-hint-${argument.name}`);
      label.append(caption, input);
      if (argument.description) {
        const hint = document.createElement('span');
        hint.className = 'field-hint';
        hint.id = `prompt-hint-${argument.name}`;
        hint.textContent = argument.description;
        label.append(hint);
      }
      fields.append(label);
    }
    form.append(fields);
  } else {
    const note = document.createElement('p');
    note.className = 'no-arguments';
    note.textContent = '此提示词无需填写参数。';
    form.append(note);
  }

  const presets = document.createElement('section');
  presets.className = 'prompt-presets';
  const presetHeading = document.createElement('div');
  presetHeading.className = 'prompt-presets-heading';
  const presetTitle = document.createElement('strong');
  presetTitle.textContent = '常用参数组合';
  const presetHint = document.createElement('span');
  presetHint.textContent = '保存在当前浏览器中';
  presetHeading.append(presetTitle, presetHint);
  const presetControls = document.createElement('div');
  presetControls.className = 'prompt-preset-controls';
  const presetSelect = document.createElement('select');
  presetSelect.className = 'workflow-select';
  presetSelect.setAttribute('aria-label', '选择已保存的参数组合');
  const presetName = document.createElement('input');
  presetName.className = 'field-control prompt-preset-name';
  presetName.type = 'text';
  presetName.maxLength = 80;
  presetName.placeholder = '组合名称';
  presetName.setAttribute('aria-label', '参数组合名称');
  const savePreset = document.createElement('button');
  savePreset.type = 'button';
  savePreset.className = 'workflow-button secondary';
  savePreset.textContent = '保存组合';
  const deletePreset = document.createElement('button');
  deletePreset.type = 'button';
  deletePreset.className = 'workflow-button secondary';
  deletePreset.textContent = '删除';
  presetControls.append(presetSelect, presetName, savePreset, deletePreset);
  const presetStatus = document.createElement('span');
  presetStatus.className = 'prompt-preset-status';
  presetStatus.setAttribute('role', 'status');
  presets.append(presetHeading, presetControls, presetStatus);

  const presetStorageKey = promptPresetStorageKey(prompt);
  const readPresets = () => {
    try {
      const stored = JSON.parse(localStorage.getItem(presetStorageKey) || '[]');
      return Array.isArray(stored) ? stored.filter((item) => typeof item?.name === 'string' && isPlainObject(item.arguments)) : [];
    } catch {
      return [];
    }
  };
  let savedPresets = readPresets();
  const renderPresets = (selectedName = '') => {
    presetSelect.replaceChildren(new Option('选择已保存的组合', ''));
    for (const preset of savedPresets) presetSelect.append(new Option(preset.name, preset.name));
    presetSelect.value = savedPresets.some((preset) => preset.name === selectedName) ? selectedName : '';
    deletePreset.disabled = !presetSelect.value;
  };
  const applyPreset = (preset) => {
    if (!preset) return;
    for (const argument of argumentsList) {
      const field = form.elements.namedItem(argument.name);
      if (field instanceof HTMLInputElement) field.value = preset.arguments[argument.name] ?? '';
    }
    presetStatus.textContent = `已载入“${preset.name}”。`;
  };
  renderPresets();
  presetSelect.addEventListener('change', () => applyPreset(savedPresets.find((preset) => preset.name === presetSelect.value)));
  savePreset.addEventListener('click', () => {
    const name = presetName.value.trim();
    if (!name) {
      presetStatus.textContent = '请先填写组合名称。';
      presetName.focus();
      return;
    }
    const values = Object.fromEntries(argumentsList.map((argument) => [
      argument.name,
      form.elements.namedItem(argument.name)?.value ?? '',
    ]));
    const preset = { name, arguments: values };
    savedPresets = [preset, ...savedPresets.filter((entry) => entry.name !== name)];
    localStorage.setItem(presetStorageKey, JSON.stringify(savedPresets));
    renderPresets(name);
    presetStatus.textContent = `已保存“${name}”。`;
  });
  deletePreset.addEventListener('click', () => {
    const name = presetSelect.value;
    if (!name) return;
    savedPresets = savedPresets.filter((preset) => preset.name !== name);
    localStorage.setItem(presetStorageKey, JSON.stringify(savedPresets));
    renderPresets();
    presetStatus.textContent = `已删除“${name}”。`;
  });

  const actions = document.createElement('div');
  actions.className = 'prompt-actions';
  const submit = document.createElement('button');
  submit.className = 'run-button';
  submit.type = 'submit';
  submit.textContent = '生成对话';
  actions.append(submit);
  form.append(actions);

  const notice = document.createElement('div');
  notice.className = 'prompt-notice hidden';
  notice.setAttribute('role', 'status');
  const output = document.createElement('section');
  output.className = 'prompt-result hidden';
  output.setAttribute('aria-live', 'polite');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    submit.textContent = '正在读取模板…';
    notice.classList.add('hidden');
    notice.classList.remove('error');
    output.classList.add('hidden');
    try {
      const suppliedArguments = Object.fromEntries([...new FormData(form).entries()].filter(([, value]) => value !== ''));
      const payload = await api(`/api/prompt-templates/${encodeURIComponent(prompt.name)}/get`, {
        method: 'POST',
        body: JSON.stringify({ arguments: suppliedArguments }),
      });
      renderPromptResult(payload.result, output, notice, prompt.name);
    } catch (error) {
      notice.textContent = error instanceof Error ? error.message : '无法读取模板内容。';
      notice.classList.remove('hidden');
      notice.classList.add('error');
    } finally {
      submit.disabled = false;
      submit.textContent = '生成对话';
    }
  });
  panel.append(presets, form, notice, output);
}

function promptPresetStorageKey(prompt) {
  const serverId = activeProfile?.id || activeProfile?.name || 'current-server';
  return `relay.prompt-workbench.arguments.${encodeURIComponent(serverId)}.${encodeURIComponent(prompt.name)}`;
}

function renderPromptResult(result, output, notice, promptName) {
  notice.classList.add('hidden');
  output.replaceChildren();
  output.classList.remove('hidden');
  const messages = Array.isArray(result?.messages) ? result.messages : [];
  const actions = document.createElement('div');
  actions.className = 'prompt-result-actions';
  const sourceNote = document.createElement('p');
  sourceNote.className = 'prompt-result-source';
  sourceNote.textContent = '以下内容由 MCP 服务器通过 prompts/get 返回。此处展示的是提示词消息，不是模型生成的答案。';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'workflow-button secondary';
  copy.textContent = '复制完整对话';
  copy.addEventListener('click', () => copyText(promptMessagesAsText(messages), copy, '复制完整对话', ['已复制 ', '复制失败 ']));
  const download = document.createElement('button');
  download.type = 'button';
  download.className = 'workflow-button secondary';
  download.textContent = '下载 Markdown';
  download.addEventListener('click', () => downloadPromptMarkdown(result, messages, promptName));
  actions.append(copy, download);
  output.append(sourceNote, actions);

  if (result?.description) {
    const description = document.createElement('p');
    description.className = 'prompt-result-description';
    description.textContent = result.description;
    output.append(description);
  }
  if (!messages.length) {
    const empty = document.createElement('p');
    empty.className = 'no-arguments';
    empty.textContent = '服务器没有返回提示词消息。';
    output.append(empty);
    return;
  }
  messages.forEach((message, index) => {
    const messageCard = document.createElement('article');
    messageCard.className = 'prompt-message';
    const messageHeading = document.createElement('div');
    messageHeading.className = 'prompt-message-heading';
    const role = document.createElement('h3');
    role.textContent = message.role || `Message ${index + 1}`;
    const copyMessage = document.createElement('button');
    copyMessage.type = 'button';
    copyMessage.className = 'workflow-button secondary small prompt-message-copy';
    copyMessage.textContent = '复制此条消息';
    copyMessage.addEventListener('click', () => copyText(promptMessageAsText(message), copyMessage, '复制此条消息', ['已复制 ', '复制失败 ']));
    messageHeading.append(role, copyMessage);
    messageCard.append(messageHeading);
    renderPromptContent(message.content, messageCard);
    output.append(messageCard);
  });
}

function renderPromptContent(content, target) {
  if (content?.type === 'text') {
    const text = document.createElement('pre');
    text.className = 'prompt-content-text';
    text.textContent = content.text || '';
    target.append(text);
  } else if (content?.type === 'image') {
    const label = document.createElement('div');
    label.className = 'prompt-content-label';
    label.textContent = `图像${content.mimeType ? ` · ${content.mimeType}` : ''}`;
    const image = document.createElement('img');
    image.className = 'prompt-content-image';
    image.src = `data:${content.mimeType};base64,${content.data}`;
    image.alt = 'MCP 服务器返回的提示词图片内容';
    target.append(label, image);
  } else if (content?.type === 'audio') {
    const label = document.createElement('div');
    label.className = 'prompt-content-label';
    label.textContent = `音频${content.mimeType ? ` · ${content.mimeType}` : ''}`;
    const audio = document.createElement('audio');
    audio.className = 'prompt-content-audio';
    audio.controls = true;
    audio.src = `data:${content.mimeType};base64,${content.data}`;
    target.append(label, audio);
  } else if (content?.type === 'resource') {
    const resource = content.resource || {};
    const label = document.createElement('div');
    label.className = 'prompt-content-label';
    label.textContent = `内嵌资源${resource.mimeType ? ` · ${resource.mimeType}` : ''}${resource.uri ? ` · ${resource.uri}` : ''}`;
    target.append(label);
    if (typeof resource.text === 'string') {
      const text = document.createElement('pre');
      text.className = 'prompt-content-text';
      text.textContent = resource.text;
      target.append(text);
    } else if (typeof resource.blob === 'string') {
      const download = document.createElement('a');
      download.className = 'prompt-resource-download';
      download.href = `data:${resource.mimeType || 'application/octet-stream'};base64,${resource.blob}`;
      download.download = resource.uri?.split('/').pop() || 'prompt-resource';
      download.textContent = '下载内嵌资源';
      target.append(download);
    }
  } else if (content?.type === 'resource_link') {
    const details = document.createElement('p');
    details.className = 'prompt-content-label';
    details.textContent = [content.title || content.name || '资源链接', content.mimeType, content.uri].filter(Boolean).join(' · ');
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'prompt-resource-open workflow-button secondary';
    link.textContent = `在资源阅读器中打开：${content.title || content.name || content.uri}`;
    link.addEventListener('click', () => {
      if (!byId('explorer-tab').classList.contains('active')) byId('explorer-tab').click();
      openCatalogItem('resources', {
        name: content.title || content.name || content.uri,
        title: content.title || content.name || content.uri,
        uri: content.uri,
        mimeType: content.mimeType,
        description: content.description || '',
      });
    });
    target.append(details, link);
  } else {
    const label = document.createElement('p');
    label.className = 'prompt-content-label';
    const contentType = content?.type || '未知';
    label.textContent = `非文本内容 · ${contentType}${content?.mimeType ? ` · ${content.mimeType}` : ''}`;
    target.append(label);
  }
}

function promptMessagesAsText(messages) {
  return messages.map(promptMessageAsText).join('\n\n');
}

function promptMessageAsText(message) {
  return `${String(message.role || 'message').toUpperCase()}\n${promptContentAsText(message.content)}`;
}

function promptContentAsText(content) {
  if (content?.type === 'text') return content.text || '';
  if (content?.type === 'resource') {
    const resource = content.resource || {};
    const metadata = [resource.mimeType, resource.uri].filter(Boolean).join(' · ');
    if (typeof resource.text === 'string') return `${metadata ? `内嵌文本资源 · ${metadata}\n` : ''}${resource.text}`;
    return `[非文本资源${metadata ? ` · ${metadata}` : ''}]`;
  }
  if (content?.type === 'resource_link') {
    return `[资源链接：${content.title || content.name || '未命名资源'}${content.mimeType ? ` · ${content.mimeType}` : ''}${content.uri ? ` · ${content.uri}` : ''}]`;
  }
  const labels = { image: '图像', audio: '音频', resource: '资源' };
  const label = labels[content?.type] || content?.type || '未知内容';
  const metadata = [content?.mimeType, content?.uri].filter(Boolean).join(' · ');
  return `[非文本内容：${label}${metadata ? ` · ${metadata}` : ''}]`;
}

function promptMessagesAsMarkdown(result, messages, promptName) {
  const title = result?.name || result?.title || promptName || '提示词对话';
  const sections = [`# ${title}`];
  if (result?.description) sections.push(result.description);
  if (!messages.length) sections.push('服务器没有返回提示词消息。');
  for (const message of messages) {
    sections.push(`## ${String(message.role || 'message')}\n\n${promptContentAsText(message.content)}`);
  }
  return `${sections.join('\n\n')}\n`;
}

function downloadPromptMarkdown(result, messages, promptName) {
  const title = result?.name || result?.title || promptName || 'prompt-dialogue';
  const blob = new Blob([promptMessagesAsMarkdown(result, messages, promptName)], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const name = String(title).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-|-$/g, '') || 'prompt-dialogue';
  link.download = `${name}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderResourceReader(item) {
  const view = byId('catalog-view');
  revokeResourceDownload(view);
  selectCatalog('resources');
  selectedResource = item;
  byId('empty-state').classList.add('hidden');
  view.replaceChildren();
  const reader = document.createElement('section');
  reader.className = 'panel catalog-detail resource-reader';
  reader.id = 'resource-reader';
  const heading = document.createElement('div');
  heading.className = 'catalog-detail-heading';
  const kicker = document.createElement('div');
  kicker.className = 'section-kicker';
  kicker.textContent = item.uriTemplate ? 'MCP RESOURCE TEMPLATE' : 'MCP RESOURCE';
  const title = document.createElement('h2');
  title.textContent = item.name || item.title || item.uri || item.uriTemplate || 'Unnamed resource';
  const description = document.createElement('p');
  description.textContent = item.description || 'No description provided.';
  heading.append(kicker, title, description);
  reader.append(heading);

  const metadata = document.createElement('p');
  metadata.className = 'resource-metadata';
  metadata.textContent = `${item.mimeType || 'MIME type not declared'} · ${item.uri || item.uriTemplate}`;
  reader.append(metadata);

  if (item.uriTemplate) {
    const templateForm = document.createElement('form');
    templateForm.id = 'resource-template-form';
    templateForm.className = 'resource-template-form';
    const params = [...item.uriTemplate.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]);
    for (const name of params) {
      const label = document.createElement('label');
      label.className = 'field resource-template-field';
      const caption = document.createElement('span');
      caption.className = 'field-label';
      caption.textContent = name;
      const input = document.createElement('input');
      input.className = 'field-control';
      input.name = name;
      input.required = true;
      input.autocomplete = 'off';
      label.append(caption, input);
      templateForm.append(label);
    }
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.id = 'resource-read-template';
    submit.className = 'run-button';
    submit.textContent = 'Read resource';
    templateForm.append(submit);
    templateForm.addEventListener('submit', (event) => {
      event.preventDefault();
    const uri = item.uriTemplate.replace(/\{([^{}]+)\}/g, (_match, name) => encodeURIComponent(String(new FormData(templateForm).get(name) || '')));
      readResource(uri, item, reader);
    });
    reader.append(templateForm);
  } else {
    const readButton = document.createElement('button');
    readButton.type = 'button';
    readButton.className = 'run-button resource-read-button';
    readButton.textContent = 'Open resource';
    readButton.addEventListener('click', () => readResource(item.uri, item, reader));
    reader.append(readButton);
    readResource(item.uri, item, reader);
  }

  view.append(reader);
  byId('crumb-tool').textContent = title.textContent;
  renderToolList();
}

async function readResource(uri, metadata, output) {
  const button = output.querySelector('.resource-read-button, #resource-read-template');
  if (button) { button.disabled = true; button.textContent = 'Reading…'; }
  const previousOutput = output.querySelector('.resource-read-output');
  if (previousOutput) {
    revokeResourceDownload(previousOutput);
    previousOutput.remove();
  }
  const container = document.createElement('div');
  container.className = 'resource-read-output';
  container.setAttribute('aria-live', 'polite');
  output.append(container);
  try {
    const payload = await api('/api/resource-reader/read', {
      method: 'POST',
      body: JSON.stringify({ uri }),
    });
    const result = payload.result ?? payload;
    const contents = Array.isArray(result.contents) ? result.contents : [];
    const heading = document.createElement('div');
    heading.className = 'resource-read-heading';
    heading.textContent = `${contents[0]?.mimeType || metadata.mimeType || 'Resource'} · ${payload.durationMs ?? 0} ms`;
    container.append(heading);
    if (!contents.length) {
      const pre = document.createElement('pre');
      pre.className = 'output-json';
      pre.textContent = JSON.stringify(result, null, 2);
      container.append(pre);
    }
    const textParts = contents.map((content) => {
      if (typeof content.text === 'string') return content.text;
      const mimeType = (content.mimeType || metadata.mimeType || '').split(';')[0].toLowerCase();
      return isTextResourceMime(mimeType)
        ? decodeBase64Text(content.blob || '') : '';
    });
    const plainText = textParts.filter(Boolean).join('\n');
    for (const content of contents) renderResourceContent(container, { ...content, mimeType: content.mimeType || metadata.mimeType }, metadata, uri);
    const resourceUri = contents.find((content) => typeof content.uri === 'string')?.uri || uri;
    const findRow = document.createElement('div');
    findRow.className = 'resource-reader-controls';
    const find = document.createElement('input');
    find.type = 'search';
    find.id = 'resource-find';
    find.setAttribute('aria-label', 'Find in document');
    find.placeholder = 'Find in document';
    const findStatus = document.createElement('span');
    findStatus.className = 'resource-find-status';
    find.addEventListener('input', () => {
      const needle = find.value.trim().toLowerCase();
      const count = needle ? countOccurrences(plainText.toLowerCase(), needle) : 0;
      findStatus.textContent = needle ? `${count} match${count === 1 ? '' : 'es'}` : '';
      const marks = container.querySelectorAll('mark.resource-find-match');
      marks.forEach((mark) => mark.replaceWith(document.createTextNode(mark.textContent || '')));
      if (needle) highlightText(container.querySelector('.resource-document'), needle);
    });
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'copy-button';
    copy.textContent = 'Copy text ⧉';
    copy.disabled = !plainText;
    copy.addEventListener('click', () => copyText(plainText, copy, 'Copy text '));
    const copyUri = document.createElement('button');
    copyUri.type = 'button';
    copyUri.className = 'copy-button';
    copyUri.textContent = 'Copy URI ⧉';
    copyUri.addEventListener('click', () => copyText(resourceUri, copyUri, 'Copy URI '));
    findRow.append(find, findStatus, copy, copyUri);
    container.append(findRow);
    const firstContentMime = String(contents[0]?.mimeType || metadata.mimeType || '').toLowerCase().split(';')[0].trim();
    const firstIsBinaryBlob = typeof contents[0]?.blob === 'string'
      && !supportedResourceImageTypes.has(firstContentMime)
      && !isTextResourceMime(firstContentMime);
    if (contents.length && !firstIsBinaryBlob) {
      const download = document.createElement('a');
      download.id = 'resource-download';
      download.className = 'workflow-button artifact-viewer-download';
      const original = { ...contents[0], mimeType: contents[0].mimeType || metadata.mimeType };
      download.href = URL.createObjectURL(resourceBlob(original));
      download.download = resourceFilename(metadata, uri, contents[0]);
      download.textContent = 'Download original';
      download.dataset.resourceDownload = 'true';
      container.append(download);
    }
    rememberResource(metadata, uri);
    renderRecentResources();
  } catch (error) {
    const pre = document.createElement('pre');
    pre.className = 'output-text output-error';
    pre.textContent = error instanceof Error ? error.message : 'Could not read resource.';
    container.append(pre);
  } finally {
    if (button) { button.disabled = false; button.textContent = 'Read resource'; }
  }
}

function renderResourceContent(container, content, metadata, uri) {
  const mimeType = String(content.mimeType || 'text/plain').toLowerCase().split(';')[0].trim();
  if (supportedResourceImageTypes.has(mimeType) && typeof content.blob === 'string') {
    const image = document.createElement('img');
    image.className = 'resource-document resource-document-image';
    image.src = `data:${mimeType};base64,${content.blob}`;
    image.alt = 'MCP resource image';
    container.append(image);
    return;
  }

  if (typeof content.text !== 'string' && typeof content.blob === 'string' && !isTextResourceMime(mimeType)) {
    const download = document.createElement('a');
    download.className = 'workflow-button artifact-viewer-download resource-binary-download';
    download.href = URL.createObjectURL(resourceBlob(content));
    download.download = resourceFilename(metadata, uri, content);
    download.dataset.resourceDownload = 'true';
    download.textContent = `Download binary content (${mimeType})`;
    container.append(download);
    return;
  }

  const text = typeof content.text === 'string' ? content.text : typeof content.blob === 'string' ? decodeBase64Text(content.blob) : JSON.stringify(content, null, 2);
  if (mimeType === 'application/json' || mimeType.endsWith('+json')) {
    const pre = document.createElement('pre');
    pre.className = 'output-json resource-document';
    try { pre.textContent = JSON.stringify(JSON.parse(text), null, 2); }
    catch { pre.textContent = text; }
    container.append(pre);
  } else if (mimeType === 'text/markdown' || mimeType === 'text/x-markdown') {
    const markdown = document.createElement('article');
    markdown.className = 'resource-document resource-markdown';
    renderMarkdown(markdown, text);
    container.append(markdown);
  } else {
    const pre = document.createElement('pre');
    pre.className = 'output-text resource-document';
    pre.textContent = text;
    container.append(pre);
  }
}

function revokeResourceDownload(root) {
  root.querySelectorAll('[data-resource-download="true"]').forEach((download) => {
    if (download.href.startsWith('blob:')) URL.revokeObjectURL(download.href);
  });
}

const supportedResourceImageTypes = new Set([
  'image/avif', 'image/bmp', 'image/gif', 'image/jpeg', 'image/png', 'image/webp', 'image/x-icon',
]);

function isTextResourceMime(mimeType) {
  return mimeType.startsWith('text/') || mimeType === 'application/json' || mimeType.endsWith('+json') || mimeType === 'application/xml' || mimeType.endsWith('+xml');
}

function renderMarkdown(target, markdown) {
  let paragraph = [];
  let list = null;
  let code = null;
  const flushParagraph = () => {
    if (!paragraph.length) return;
    const p = document.createElement('p');
    p.textContent = paragraph.join(' ');
    target.append(p);
    paragraph = [];
  };
  const flushList = () => { if (list) { target.append(list); list = null; } };
  for (const line of markdown.split(/\r?\n/)) {
    if (line.trim().startsWith('```')) {
      flushParagraph(); flushList();
      if (code) { target.append(code); code = null; }
      else { code = document.createElement('pre'); code.className = 'markdown-code'; }
      continue;
    }
    if (code) { code.textContent += `${code.textContent ? '\n' : ''}${line}`; continue; }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      flushParagraph(); flushList();
      const element = document.createElement(`h${heading[1].length}`);
      element.textContent = heading[2];
      target.append(element);
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.+)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (bullet || ordered) {
      flushParagraph();
      const wanted = ordered ? 'ol' : 'ul';
      if (!list || list.tagName.toLowerCase() !== wanted) { flushList(); list = document.createElement(wanted); }
      const item = document.createElement('li');
      item.textContent = (bullet || ordered)[1];
      list.append(item);
      continue;
    }
    if (!line.trim()) { flushParagraph(); flushList(); }
    else { flushList(); paragraph.push(line.trim()); }
  }
  flushParagraph();
  flushList();
  if (code) target.append(code);
}

function resourceBlob(content) {
  const mimeType = content.mimeType || 'application/octet-stream';
  if (typeof content.text === 'string') return new Blob([content.text], { type: mimeType });
  if (typeof content.blob === 'string') {
    const binary = atob(content.blob);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new Blob([bytes], { type: mimeType });
  }
  return new Blob([], { type: mimeType });
}

function decodeBase64Text(value) {
  try { return new TextDecoder().decode(Uint8Array.from(atob(value), (character) => character.charCodeAt(0))); }
  catch { return value; }
}

function resourceFilename(metadata, uri, content) {
  const uriPath = (() => { try { return new URL(uri).pathname; } catch { return uri; } })();
  const candidate = metadata.name || uriPath.split('/').filter(Boolean).at(-1) || 'resource';
  const safe = candidate.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-');
  if (/\.[a-z0-9]{1,8}$/i.test(safe)) return safe;
  const mime = content.mimeType || metadata.mimeType || '';
  const extensions = { 'text/markdown': '.md', 'text/plain': '.txt', 'application/json': '.json', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };
  return `${safe}${extensions[mime] || ''}`;
}

function countOccurrences(text, needle) {
  let count = 0;
  let position = 0;
  while ((position = text.indexOf(needle, position)) !== -1) { count += 1; position += needle.length; }
  return count;
}

function highlightText(root, needle) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.textContent || '';
    const lower = text.toLowerCase();
    if (!lower.includes(needle)) continue;
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    let index;
    while ((index = lower.indexOf(needle, cursor)) !== -1) {
      fragment.append(document.createTextNode(text.slice(cursor, index)));
      const mark = document.createElement('mark');
      mark.className = 'resource-find-match';
      mark.textContent = text.slice(index, index + needle.length);
      fragment.append(mark);
      cursor = index + needle.length;
    }
    fragment.append(document.createTextNode(text.slice(cursor)));
    node.replaceWith(fragment);
  }
}

function loadRecentResources() {
  try {
    const stored = JSON.parse(localStorage.getItem('relay-recent-resources') || '[]');
    return Array.isArray(stored) ? stored.filter((item) => item && typeof item.uri === 'string').slice(0, 8) : [];
  } catch { return []; }
}

function rememberResource(metadata, uri) {
  const entry = { name: metadata.name || metadata.title || uri, uri, description: metadata.description || '', mimeType: metadata.mimeType || '' };
  recentResources = [entry, ...recentResources.filter((item) => item.uri !== uri)].slice(0, 8);
  try { localStorage.setItem('relay-recent-resources', JSON.stringify(recentResources)); } catch { /* Browser storage may be disabled. */ }
}

function renderRecentResources() {
  const target = byId('recent-resources');
  if (!target) return;
  target.replaceChildren();
  if (!recentResources.length) {
    const empty = document.createElement('span');
    empty.className = 'recent-empty';
    empty.textContent = 'Opened resources will appear here.';
    target.append(empty);
    return;
  }
  for (const item of recentResources) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'recent-resource-link';
    button.textContent = item.name;
    button.title = item.uri;
    button.addEventListener('click', () => openCatalogItem('resources', item));
    target.append(button);
  }
}

function renderCatalog(type) {
  const view = byId('catalog-view');
  view.replaceChildren();
  const entries = type === 'resources' ? [...resources, ...resourceTemplates] : prompts;
  if (type === 'prompts' && promptCatalogError) {
    const panel = document.createElement('section');
    panel.className = 'panel catalog-empty';
    panel.setAttribute('role', 'alert');
    panel.textContent = `无法列举此服务器的提示词模板。${promptCatalogError}`;
    view.append(panel);
    byId('crumb-tool').textContent = '提示词';
    return;
  }
  if (!entries.length) {
    const panel = document.createElement('section');
    panel.className = 'panel catalog-empty';
    panel.textContent = type === 'prompts'
      ? connectionActive
        ? '当前服务器没有提供提示词模板。可切换到支持 MCP prompts 的服务器后查看模板。'
        : '连接 MCP 服务器后，可在这里查看其提示词模板并填写参数。'
      : `This server has not advertised any ${type} yet.`;
    view.append(panel);
    return;
  }
  const panel = document.createElement('section');
  panel.className = 'panel catalog-empty';
  panel.textContent = type === 'prompts'
    ? '选择模板并填写必填参数后生成对话。结果按服务器返回的角色和顺序展示，可复制单条消息或完整对话，也可下载 Markdown。'
    : 'Select a resource from the left to inspect its contents.';
  view.append(panel);
  byId('crumb-tool').textContent = type === 'resources' ? 'Resources' : '提示词';
}

function renderRecentCalls() {
  const target = byId('recent-calls');
  target.replaceChildren();
  if (!recentCalls.length) {
    const empty = document.createElement('span');
    empty.className = 'recent-empty';
    empty.textContent = 'Tool calls will appear here.';
    target.append(empty);
    return;
  }
  for (const call of recentCalls) {
    const row = document.createElement('div');
    row.className = 'recent-call';
    const label = document.createElement('span');
    label.textContent = call.name;
    const duration = document.createElement('span');
    duration.textContent = `${call.durationMs} ms`;
    row.append(label, duration);
    target.append(row);
  }
}

function addRecentCall(entry) {
  recentCalls.unshift(entry);
  recentCalls = recentCalls.slice(0, 6);
  renderRecentCalls();
  if (activeProfile?.id && typeof entry.name === 'string') {
    const key = 'relay.tool-catalog.recents';
    const id = `${activeProfile.id}:${entry.name}`;
    let saved = [];
    try { saved = JSON.parse(localStorage.getItem(key) || '[]'); } catch { /* Reset an invalid local recent list. */ }
    const recentTools = Array.isArray(saved) ? saved.filter((value) => typeof value === 'string') : [];
    localStorage.setItem(key, JSON.stringify([id, ...recentTools.filter((value) => value !== id)].slice(0, 12)));
    window.dispatchEvent(new Event('tool-catalog:recents-updated'));
  }
}

function artifactProvenance(artifact) {
  const tool = artifact.toolLabel || artifact.toolName || 'MCP tool';
  const call = artifact.callId ? ` · call ${String(artifact.callId).slice(0, 8)}` : '';
  const time = artifact.createdAt ? ` · ${new Date(artifact.createdAt).toLocaleString()}` : '';
  return `${tool}${call}${time}`;
}

function renderGallery() {
  const grid = byId('artifact-gallery-grid');
  grid.replaceChildren();
  const availableIds = new Set(galleryArtifacts.map((artifact) => artifact.id));
  compareArtifactIds = new Set([...compareArtifactIds].filter((id) => availableIds.has(id)));
  byId('artifact-gallery-count').textContent = String(galleryArtifacts.length);
  byId('gallery-tab-count').textContent = String(galleryArtifacts.length);
  byId('artifact-gallery-empty').classList.toggle('hidden', galleryArtifacts.length > 0);
  for (const artifact of galleryArtifacts) {
    const name = artifact.name || 'Tool image';
    const card = document.createElement('article');
    card.className = 'artifact-card';
    card.dataset.artifactId = artifact.id;

    const preview = document.createElement('button');
    preview.type = 'button';
    preview.className = 'artifact-image-button';
    preview.setAttribute('aria-label', `Open ${name}`);
    const image = document.createElement('img');
    image.className = 'artifact-gallery-thumb';
    image.src = artifact.previewUrl;
    image.alt = name;
    image.loading = 'lazy';
    image.decoding = 'async';
    preview.append(image);
    preview.addEventListener('click', () => openArtifactDialog(artifact));

    const details = document.createElement('div');
    details.className = 'artifact-card-details';
    const title = document.createElement('h3');
    title.textContent = name;
    const provenance = document.createElement('p');
    provenance.className = 'artifact-provenance';
    provenance.textContent = artifactProvenance(artifact);
    const footer = document.createElement('div');
    footer.className = 'artifact-card-footer';
    const compareLabel = document.createElement('label');
    compareLabel.className = 'artifact-compare-label';
    const compare = document.createElement('input');
    compare.type = 'checkbox';
    compare.checked = compareArtifactIds.has(artifact.id);
    compare.setAttribute('aria-label', `Select ${name} to compare`);
    compare.addEventListener('change', () => {
      if (compare.checked && compareArtifactIds.size >= 2) {
        compare.checked = false;
        return;
      }
      if (compare.checked) compareArtifactIds.add(artifact.id);
      else compareArtifactIds.delete(artifact.id);
      updateCompareControls();
    });
    compareLabel.append(compare, document.createTextNode('Compare'));
    const download = document.createElement('a');
    download.className = 'artifact-download';
    download.href = artifact.downloadUrl;
    download.download = name;
    download.textContent = 'Download original';
    footer.append(compareLabel, download);
    details.append(title, provenance, footer);
    card.append(preview, details);
    grid.append(card);
  }
  updateCompareControls();
}

function updateCompareControls() {
  const count = compareArtifactIds.size;
  byId('compare-artifacts').disabled = count !== 2;
  byId('compare-selection-count').textContent = count === 2 ? '2 images selected' : 'Select two images to compare';
  for (const input of document.querySelectorAll('.artifact-compare-label input')) {
    const selected = compareArtifactIds.has(input.closest('.artifact-card')?.dataset.artifactId);
    if (input.checked !== selected) input.checked = selected;
  }
}

function openArtifactDialog(artifact, compare = false) {
  const dialog = byId('artifact-viewer');
  const title = byId('artifact-dialog-title');
  const provenance = byId('artifact-dialog-provenance');
  const content = byId('artifact-dialog-content');
  content.replaceChildren();
  if (compare) {
    const pair = [...compareArtifactIds].map((id) => galleryArtifacts.find((item) => item.id === id)).filter(Boolean);
    title.textContent = 'Image comparison';
    provenance.textContent = 'Side-by-side originals from this session';
    const comparison = document.createElement('div');
    comparison.className = 'artifact-comparison';
    for (const item of pair) {
      const pane = document.createElement('section');
      pane.className = 'comparison-pane';
      const heading = document.createElement('div');
      heading.className = 'comparison-pane-heading';
      const name = document.createElement('strong');
      name.textContent = item.name || 'Tool image';
      const source = document.createElement('span');
      source.textContent = artifactProvenance(item);
      heading.append(name, source);
      const image = document.createElement('img');
      image.className = 'comparison-image';
      image.src = item.previewUrl;
      image.alt = item.name || 'Compared image';
      pane.append(heading, image);
      comparison.append(pane);
    }
    content.append(comparison);
  } else if (artifact) {
    const name = artifact.name || 'Tool image';
    title.textContent = name;
    provenance.textContent = artifactProvenance(artifact);
    const controls = document.createElement('div');
    controls.className = 'artifact-zoom-controls';
    const label = document.createElement('label');
    label.textContent = 'Zoom';
    const zoom = document.createElement('input');
    zoom.type = 'range';
    zoom.className = 'artifact-zoom-slider';
    zoom.min = '50';
    zoom.max = '200';
    zoom.step = '10';
    zoom.value = '100';
    zoom.setAttribute('aria-label', 'Image zoom');
    const percent = document.createElement('span');
    percent.textContent = '100%';
    controls.append(label, zoom, percent);
    const stage = document.createElement('div');
    stage.className = 'artifact-viewer-stage';
    const image = document.createElement('img');
    image.className = 'artifact-viewer-image';
    image.src = artifact.previewUrl;
    image.alt = name;
    zoom.addEventListener('input', () => {
      percent.textContent = `${zoom.value}%`;
      image.style.transform = `scale(${Number(zoom.value) / 100})`;
    });
    stage.append(image);
    const download = document.createElement('a');
    download.className = 'workflow-button artifact-viewer-download';
    download.href = artifact.downloadUrl;
    download.download = name;
    download.textContent = 'Download original';
    content.append(controls, stage, download);
  }
  if (!dialog.open) dialog.showModal();
}

async function refreshGallery() {
  try {
    const payload = await api('/api/artifacts');
    galleryArtifacts = Array.isArray(payload.artifacts) ? payload.artifacts : [];
    galleryArtifacts.sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0));
    renderGallery();
  } catch {
    // Keep the last session listing visible if a refresh is temporarily unavailable.
  }
}

function hashString(value) {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) | 0;
  return hash;
}

function clearSelection() {
  selectedTool = null;
  byId('tool-view').classList.add('hidden');
  byId('catalog-view').classList.add('hidden');
  byId('empty-state').classList.remove('hidden');
  byId('crumb-tool').textContent = 'Connection';
  byId('save-as-recipe').disabled = true;
  byId('add-tool-to-recipe').disabled = true;
  renderToolList();
}

function selectTool(tool) {
  if (byId('gallery-tab').classList.contains('active') || byId('recipes-tab').classList.contains('active')) byId('explorer-tab').click();
  activeCall += 1;
  runButton.disabled = false;
  runButton.querySelector('span:nth-child(2)').textContent = '运行工具';
  selectedTool = tool;
  byId('save-as-recipe').disabled = false;
  byId('add-tool-to-recipe').disabled = false;
  hidePageError();
  byId('empty-state').classList.add('hidden');
  byId('catalog-view').classList.add('hidden');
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
    note.textContent = '此工具无需参数，可直接运行并查看结果。';
    fields.append(note);
  } else {
    const required = new Set(tool.inputSchema?.required ?? []);
    for (const [name, schema] of properties) fields.append(makeField(name, schema ?? {}, required.has(name)));
  }
  resetResult();
  renderToolList();
}

async function loadRecipes() {
  try {
    const payload = await api('/api/recipes');
    recipes = Array.isArray(payload.recipes) ? payload.recipes : [];
    renderRecipes();
    const connection = activeProfile?.name ? `Using selected connection · ${activeProfile.name}` : 'Connect to an MCP server in Explorer to replay a recipe.';
    byId('recipe-connection').textContent = connection;
    showRecipeNotice('');
  } catch (error) {
    recipes = [];
    renderRecipes();
    showRecipeNotice(error instanceof Error ? error.message : 'Could not load recipes.', true);
  }
}

function renderRecipes() {
  const library = byId('recipe-library');
  library.replaceChildren();
  if (!recipes.length) {
    const empty = document.createElement('div');
    empty.className = 'recipe-empty';
    const title = document.createElement('h3');
    title.textContent = 'No recipes saved yet';
    const copy = document.createElement('p');
    copy.textContent = 'Choose a tool in Explorer, enter example values, and save it as a recipe.';
    empty.append(title, copy);
    library.append(empty);
    return;
  }
  for (const recipe of recipes) library.append(makeRecipeCard(recipe));
}

function makeRecipeCard(recipe) {
  const card = document.createElement('article');
  card.className = 'recipe-card';
  card.dataset.recipeId = recipe.id;

  const heading = document.createElement('header');
  heading.className = 'recipe-card-heading';
  const titleGroup = document.createElement('div');
  const title = document.createElement('h3');
  title.textContent = recipe.name;
  const subtitle = document.createElement('p');
  subtitle.textContent = `${recipe.tool}${recipe.connection?.name ? ` · ${recipe.connection.name}` : ''}`;
  titleGroup.append(title, subtitle);
  const exportButton = document.createElement('button');
  exportButton.type = 'button';
  exportButton.className = 'workflow-button secondary recipe-export';
  exportButton.textContent = 'Export JSON';
  exportButton.addEventListener('click', () => void exportRecipe(recipe));
  heading.append(titleGroup, exportButton);

  const inputs = document.createElement('div');
  inputs.className = 'recipe-inputs';
  if (!recipe.variables?.length) {
    const note = document.createElement('p');
    note.className = 'recipe-no-inputs';
    note.textContent = 'This tool has no editable inputs.';
    inputs.append(note);
  }
  for (const variable of recipe.variables ?? []) {
    const field = document.createElement('label');
    field.className = 'recipe-input-field';
    const label = document.createElement('span');
    label.textContent = variable.name;
    const value = document.createElement('textarea');
    value.dataset.recipeInput = variable.name;
    value.rows = Array.isArray(variable.exampleValue) || isPlainObject(variable.exampleValue) ? 3 : 1;
    value.spellcheck = false;
    value.value = JSON.stringify(variable.exampleValue, null, 2);
    field.append(label, value);
    inputs.append(field);
  }

  const actions = document.createElement('div');
  actions.className = 'recipe-card-actions';
  const run = document.createElement('button');
  run.type = 'button';
  run.className = 'workflow-button recipe-run';
  run.textContent = 'Replay recipe';
  run.addEventListener('click', () => void replayRecipe(recipe, card, run));
  actions.append(run);

  const lastRun = recipe.lastRun;
  const resultSection = document.createElement('section');
  resultSection.className = 'recipe-last-run';
  const resultHeading = document.createElement('div');
  resultHeading.className = 'recipe-result-heading';
  const resultTitle = document.createElement('strong');
  resultTitle.textContent = 'Last result';
  const executed = document.createElement('time');
  executed.className = 'recipe-executed-at';
  if (lastRun?.executedAt) {
    executed.dateTime = lastRun.executedAt;
    executed.textContent = new Date(lastRun.executedAt).toLocaleString();
  } else {
    executed.textContent = 'Not run yet';
  }
  resultHeading.append(resultTitle, executed);
  const result = document.createElement('pre');
  result.className = 'recipe-last-result';
  result.textContent = lastRun ? JSON.stringify(lastRun.result, null, 2) : 'Replay this recipe to see its result.';
  resultSection.append(resultHeading, result);
  if (lastRun?.request) {
    const requestDetails = document.createElement('details');
    requestDetails.className = 'recipe-request-details';
    const summary = document.createElement('summary');
    summary.textContent = 'JSON-RPC request';
    const request = document.createElement('pre');
    request.className = 'recipe-request';
    request.textContent = JSON.stringify(lastRun.request, null, 2);
    const copyRequest = document.createElement('button');
    copyRequest.type = 'button';
    copyRequest.className = 'copy-button recipe-copy-request';
    copyRequest.textContent = 'Copy request';
    copyRequest.addEventListener('click', () => void copyText(request.textContent, copyRequest, 'Copy request'));
    requestDetails.append(summary, request, copyRequest);
    resultSection.append(requestDetails);
  }
  if (lastRun) {
    const copyResult = document.createElement('button');
    copyResult.type = 'button';
    copyResult.className = 'copy-button recipe-copy-result';
    copyResult.textContent = 'Copy result';
    copyResult.addEventListener('click', () => void copyText(result.textContent, copyResult, 'Copy result'));
    resultSection.append(copyResult);
  }
  card.append(heading, inputs, actions, resultSection);
  return card;
}

function readRecipeInputs(card, recipe) {
  const inputs = {};
  for (const variable of recipe.variables ?? []) {
    const control = [...card.querySelectorAll('[data-recipe-input]')].find((item) => item.dataset.recipeInput === variable.name);
    if (!control) continue;
    try {
      inputs[variable.name] = JSON.parse(control.value);
    } catch {
      control.focus();
      throw new Error(`Enter valid JSON for “${variable.name}”. Use double quotes around text values.`);
    }
  }
  return inputs;
}

async function replayRecipe(recipe, card, button) {
  let inputs;
  try {
    inputs = readRecipeInputs(card, recipe);
  } catch (error) {
    showRecipeNotice(error instanceof Error ? error.message : 'Check the recipe inputs.', true);
    return;
  }
  button.disabled = true;
  button.textContent = 'Replaying…';
  showRecipeNotice('');
  try {
    const payload = await api(`/api/recipes/${encodeURIComponent(recipe.id)}/replay`, {
      method: 'POST',
      body: JSON.stringify({ inputs }),
    });
    const updated = payload.recipe ?? {
      ...recipe,
      lastRun: {
        executedAt: payload.executedAt,
        arguments: payload.arguments,
        request: payload.request,
        result: payload.result,
      },
    };
    recipes = recipes.map((entry) => entry.id === recipe.id ? updated : entry);
    renderRecipes();
    showRecipeNotice(`Replayed “${recipe.name}”.`);
  } catch (error) {
    showRecipeNotice(error instanceof Error ? error.message : 'Could not replay this recipe.', true);
  } finally {
    button.disabled = false;
    button.textContent = 'Replay recipe';
  }
}

async function exportRecipe(recipe) {
  try {
    const exported = await api(`/api/recipes/${encodeURIComponent(recipe.id)}/export`);
    const blob = new Blob([`${JSON.stringify(exported, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${recipe.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'recipe'}.json`;
    link.click();
    URL.revokeObjectURL(url);
    showRecipeNotice(`Exported “${recipe.name}”.`);
  } catch (error) {
    showRecipeNotice(error instanceof Error ? error.message : 'Could not export this recipe.', true);
  }
}

function openRecipeCreateDialog() {
  if (!selectedTool) return;
  const parsed = readArguments();
  if (parsed.error) return;
  const args = parsed.arguments;
  const container = byId('recipe-create-variables');
  container.replaceChildren();
  byId('recipe-create-error').textContent = '';
  byId('recipe-create-name').value = `${selectedTool.name} recipe`;
  for (const [argument, exampleValue] of Object.entries(args)) {
    const row = document.createElement('div');
    row.className = 'recipe-variable-row';
    row.dataset.argument = argument;
    const argumentLabel = document.createElement('span');
    argumentLabel.className = 'recipe-argument-name';
    argumentLabel.textContent = argument;
    const variableName = document.createElement('label');
    variableName.className = 'workflow-field';
    variableName.append(document.createTextNode('Variable name'));
    const nameInput = document.createElement('input');
    nameInput.dataset.variableName = '';
    nameInput.value = argument;
    nameInput.required = true;
    variableName.append(nameInput);
    const example = document.createElement('label');
    example.className = 'workflow-field';
    example.append(document.createTextNode('Example value · JSON'));
    const exampleInput = document.createElement('textarea');
    exampleInput.dataset.exampleValue = '';
    exampleInput.rows = isPlainObject(exampleValue) || Array.isArray(exampleValue) ? 3 : 1;
    exampleInput.spellcheck = false;
    exampleInput.value = JSON.stringify(exampleValue, null, 2);
    example.append(exampleInput);
    row.append(argumentLabel, variableName, example);
    container.append(row);
  }
  byId('recipe-create-dialog').showModal();
}

async function saveRecipe(event) {
  event.preventDefault();
  const name = byId('recipe-create-name').value.trim();
  const rows = [...byId('recipe-create-variables').querySelectorAll('.recipe-variable-row')];
  const variables = [];
  const argumentTemplate = {};
  const names = new Set();
  try {
    if (!name) throw new Error('Enter a name for this recipe.');
    for (const row of rows) {
      const variableName = row.querySelector('[data-variable-name]').value.trim();
      if (!variableName || names.has(variableName)) throw new Error('Variable names must be unique and non-empty.');
      names.add(variableName);
      const exampleValue = JSON.parse(row.querySelector('[data-example-value]').value);
      variables.push({ name: variableName, exampleValue });
      argumentTemplate[row.dataset.argument] = { $variable: variableName };
    }
    const payload = await api('/api/recipes', {
      method: 'POST',
      body: JSON.stringify({ recipe: { name, tool: selectedTool.name, argumentTemplate, variables } }),
    });
    byId('recipe-create-dialog').close();
    activateRecipeView(false);
    await loadRecipes();
    showRecipeNotice(`Saved “${payload.recipe?.name ?? name}”.`);
  } catch (error) {
    byId('recipe-create-error').textContent = error instanceof Error ? error.message : 'Could not save this recipe.';
  }
}

async function importRecipe(file) {
  try {
    const recipe = JSON.parse(await file.text());
    const payload = await api('/api/recipes/import', {
      method: 'POST',
      body: JSON.stringify({ recipe }),
    });
    await loadRecipes();
    showRecipeNotice(`Imported “${payload.recipe?.name ?? recipe.name}”.`);
  } catch (error) {
    showRecipeNotice(error instanceof Error ? `Could not import recipe: ${error.message}` : 'Could not import this recipe.', true);
  } finally {
    byId('recipe-file').value = '';
  }
}

function activateRecipeView(refresh = true) {
  for (const tabId of ['explorer-tab', 'recipes-tab', 'workflows-tab', 'gallery-tab']) {
    const tab = byId(tabId);
    const active = tabId === 'recipes-tab';
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  for (const viewId of ['empty-state', 'tool-view', 'catalog-view', 'workflow-view', 'artifact-gallery-view']) byId(viewId).classList.add('hidden');
  document.querySelector('.connect-panel').classList.add('hidden');
  byId('discovery-summary').classList.add('hidden');
  byId('recipe-view').classList.remove('hidden');
  document.querySelector('.rail').classList.remove('workflows-mode', 'gallery-mode');
  document.querySelector('.rail').classList.add('recipes-mode');
  byId('crumb-tool').textContent = 'Recipes';
  if (refresh) void loadRecipes();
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
  for (const control of fields.querySelectorAll('[data-value-type][data-name]')) {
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
  setResultState('', '等待中');
  byId('result-kind').textContent = '暂无结果';
  byId('copy-result').classList.add('hidden');
  byId('request-details').classList.add('hidden');
  byId('result-duration').textContent = '';
  lastOutput = '';
  lastRequest = '';
  rawResult = '';
  byId('raw-result-json').textContent = '';
  byId('raw-result-details').open = false;
  byId('raw-result-details').classList.add('hidden');
  byId('result-content').innerHTML = '<div class="result-placeholder"><div class="terminal-mark">&gt;_</div><p>运行工具后将在这里显示结果。</p><span>支持文本、图片和音频</span></div>';
}

function formatMediaSize(sizeBytes) {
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

function appendMediaInfo(block, media, mimeType) {
  const info = document.createElement('div');
  info.className = 'tool-media-info';
  const size = formatMediaSize(media.sizeBytes);
  info.textContent = [media.name || '媒体文件', mimeType, size].filter(Boolean).join(' · ');
  block.append(info);

  const download = document.createElement('a');
  download.className = 'tool-media-download';
  download.href = media.downloadUrl;
  download.download = media.name || '';
  download.textContent = '下载原始文件';
  block.append(download);
}

function renderResult(result, request, durationMs, artifacts = [], mediaResults = []) {
  const content = byId('result-content');
  content.replaceChildren();
  const outputStrings = [];
  const reportedError = result?.isError === true;
  const items = Array.isArray(result?.content) ? result.content : [];
  const imageArtifacts = Array.isArray(artifacts) ? artifacts : [];
  const media = Array.isArray(mediaResults) ? mediaResults : [];
  const usedArtifactIds = new Set();
  for (let contentIndex = 0; contentIndex < items.length; contentIndex += 1) {
    const item = items[contentIndex];
    const block = document.createElement('div');
    block.className = 'output-block';
    block.dataset.contentIndex = String(contentIndex);
    const label = document.createElement('div');
    label.className = 'output-label';
    const kind = item?.type === 'text' ? (reportedError ? '工具返回错误' : '文本') : item?.type === 'image' ? '图片' : item?.type === 'audio' ? '音频' : (item?.type ? `${item.type} 内容` : '内容');
    label.textContent = kind;
    block.append(label);
    if (item?.type === 'image' || item?.type === 'audio') {
      const mediaItem = media.find((candidate) => candidate.contentIndex === contentIndex) || null;
      const mimeType = mediaItem?.mimeType || item.mimeType || (item.type === 'image' ? 'image/*' : 'audio/*');
      if (mediaItem?.previewUrl && mediaItem?.downloadUrl) {
        if (item.type === 'image') {
          const image = document.createElement('img');
          image.className = 'tool-media-image';
          image.src = mediaItem.previewUrl;
          image.alt = mediaItem.name || '工具返回的图片';
          const artifact = imageArtifacts.find((candidate) => candidate.contentIndex === contentIndex);
          if (artifact) {
            const imageButton = document.createElement('button');
            imageButton.type = 'button';
            imageButton.className = 'result-image-button';
            imageButton.setAttribute('aria-label', `放大查看${mediaItem.name || '工具返回的图片'}`);
            imageButton.append(image);
            imageButton.addEventListener('click', () => openArtifactDialog(artifact));
            block.append(imageButton);
          } else block.append(image);
        } else {
          const audio = document.createElement('audio');
          audio.className = 'tool-media-audio';
          audio.controls = true;
          audio.preload = 'metadata';
          const note = document.createElement('p');
          note.className = 'tool-media-note hidden';
          note.setAttribute('role', 'status');
          note.textContent = '当前浏览器无法播放此音频，请下载原始文件。';
          const showPlaybackNote = () => note.classList.remove('hidden');
          const source = document.createElement('source');
          source.src = mediaItem.previewUrl;
          source.type = mimeType;
          audio.addEventListener('error', showPlaybackNote);
          source.addEventListener('error', showPlaybackNote);
          if (!audio.canPlayType(mimeType)) showPlaybackNote();
          audio.append(source);
          block.append(audio, note);
        }
        appendMediaInfo(block, mediaItem, mimeType);
        outputStrings.push(`[${item.type === 'image' ? '图片' : '音频'}：${mediaItem.name || '媒体文件'}]`);
        content.append(block);
        continue;
      }
    }
    if (item?.type === 'image') {
      const contentIndexed = imageArtifacts.some((artifact) => Number.isInteger(artifact.contentIndex));
      const artifact = (contentIndexed
        ? imageArtifacts.find((candidate) => candidate.contentIndex === contentIndex && !usedArtifactIds.has(candidate.id))
        : imageArtifacts.find((candidate) => !usedArtifactIds.has(candidate.id))) || null;
      if (artifact) {
        usedArtifactIds.add(artifact.id);
        const imageButton = document.createElement('button');
        imageButton.type = 'button';
        imageButton.className = 'result-image-button';
        imageButton.setAttribute('aria-label', `放大查看${artifact.name || '工具返回的图片'}`);
        const image = document.createElement('img');
        image.className = 'result-image-thumb';
        image.src = artifact.previewUrl;
        image.alt = artifact.name || '工具返回的图片';
        imageButton.append(image);
        imageButton.addEventListener('click', () => openArtifactDialog(artifact));
        const imageDetails = document.createElement('div');
        imageDetails.className = 'result-image-details';
        const imageName = document.createElement('span');
        imageName.textContent = `${artifact.name || '工具返回的图片'} · ${artifact.mimeType || 'image'}`;
        const download = document.createElement('a');
        download.href = artifact.downloadUrl;
        download.download = artifact.name || 'tool-image';
        download.textContent = '下载原始文件';
        imageDetails.append(imageName, download);
        block.append(imageButton, imageDetails);
        outputStrings.push(`[图片：${artifact.name || '工具返回的图片'}]`);
      } else {
        const note = document.createElement('p');
        note.className = 'unsupported-image-note';
        note.textContent = `无法预览此图片${item.mimeType ? `（${item.mimeType}）` : ''}。`;
        block.append(note);
        outputStrings.push(note.textContent);
      }
      content.append(block);
      continue;
    }
    if (item?.type === 'audio') {
      const note = document.createElement('p');
      note.className = 'unsupported-image-note';
      note.textContent = `无法播放此音频${item.mimeType ? `（${item.mimeType}）` : ''}。`;
      block.append(note);
      outputStrings.push(note.textContent);
      content.append(block);
      continue;
    }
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
    label.textContent = '结构化结果';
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
    label.textContent = reportedError ? '工具返回错误' : '结果';
    const pre = document.createElement('pre');
    pre.className = `output-text${reportedError ? ' output-error' : ''}`;
    const value = JSON.stringify(result, null, 2) || '工具没有返回内容。';
    pre.textContent = value;
    outputStrings.push(value);
    block.append(label, pre);
    content.append(block);
  }
  const copyable = result && typeof result === 'object' ? { ...result } : result;
  if (copyable && Array.isArray(result?.content)) {
    copyable.content = result.content.map((item, contentIndex) => {
      if (item?.type !== 'image' && item?.type !== 'audio') return item;
      const { data: _encodedMedia, ...summary } = item;
      const hasPreview = media.some((candidate) => candidate.contentIndex === contentIndex && candidate.previewUrl)
        || (item.type === 'image' && imageArtifacts.some((artifact) => artifact.contentIndex === contentIndex));
      return { ...summary, dataOmitted: true, previewUnavailable: !hasPreview };
    });
  }
  rawResult = JSON.stringify(result, null, 2) ?? outputStrings.join('\n\n');
  lastOutput = JSON.stringify(copyable, null, 2) ?? outputStrings.join('\n\n');
  byId('raw-result-details').classList.toggle('hidden', !rawResult);
  byId('raw-result-json').textContent = byId('raw-result-details').open ? rawResult : '';
  lastRequest = JSON.stringify(request, null, 2);
  byId('result-kind').textContent = `${items.length + (result?.structuredContent !== undefined ? 1 : 0)} 个结果块`;
  byId('result-duration').textContent = `${durationMs} 毫秒`;
  byId('request-json').textContent = lastRequest;
  byId('request-details').classList.toggle('hidden', !request);
  byId('copy-result').classList.toggle('hidden', !lastOutput);
  setResultState(reportedError ? 'error' : 'success', reportedError ? '工具错误' : '已完成');
}

byId('raw-result-details').addEventListener('toggle', (event) => {
  const details = event.currentTarget;
  if (details.open) byId('raw-result-json').textContent = rawResult;
});

async function runTool(event) {
  event.preventDefault();
  if (!selectedTool) return;
  const parsed = readArguments();
  if (parsed.error) return;
  const requestId = ++activeCall;
  const toolName = selectedTool.name;
  resetResult();
  runButton.disabled = true;
  runButton.querySelector('span:nth-child(2)').textContent = '运行中…';
  setResultState('running', '运行中');
  byId('result-kind').textContent = '等待工具响应';
  byId('result-content').innerHTML = '<div class="result-placeholder"><span class="spinner"></span><p>正在调用工具…</p><span>服务器正在处理请求</span></div>';
  try {
    const payload = await api(`/api/playground/tools/${encodeURIComponent(toolName)}/call`, {
      method: 'POST',
      body: JSON.stringify({ arguments: parsed.arguments }),
    });
    if (requestId === activeCall && selectedTool?.name === toolName) {
      const callArtifacts = Array.isArray(payload.artifacts) ? payload.artifacts : [];
      const callMedia = Array.isArray(payload.media) ? payload.media : [];
      const byId = new Map(galleryArtifacts.map((artifact) => [artifact.id, artifact]));
      for (const artifact of callArtifacts) byId.set(artifact.id, artifact);
      galleryArtifacts = [...byId.values()].sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0));
      renderGallery();
      renderResult(payload.result ?? payload, payload.request, payload.durationMs ?? 0, callArtifacts, callMedia);
      addRecentCall({ name: toolName, durationMs: payload.durationMs ?? 0 });
      await refreshGallery();
    }
  } catch (error) {
    if (requestId !== activeCall || selectedTool?.name !== toolName) return;
    const content = byId('result-content');
    content.replaceChildren();
    const block = document.createElement('div');
    block.className = 'output-block';
    const label = document.createElement('div');
    label.className = 'output-label';
    label.textContent = '请求失败';
    const pre = document.createElement('pre');
    pre.className = 'output-text output-error';
    pre.textContent = error instanceof Error ? error.message : '工具请求失败。';
    block.append(label, pre);
    content.append(block);
    byId('result-kind').textContent = '调用失败';
    lastOutput = pre.textContent;
    byId('result-duration').textContent = '';
    byId('copy-result').classList.remove('hidden');
    setResultState('error', '失败');
  } finally {
    if (requestId === activeCall) {
      runButton.disabled = false;
      runButton.querySelector('span:nth-child(2)').textContent = '运行工具';
    }
  }
}

let openApiImport = { source: '', filename: '', operations: [], selected: null, tested: false, enabled: false };

function setOpenApiNotice(message = '', error = false) {
  const notice = byId('openapi-notice');
  notice.textContent = message;
  notice.classList.toggle('hidden', !message);
  notice.classList.toggle('error', error);
}

function resetOpenApiResult() {
  openApiImport.tested = false;
  byId('openapi-try-state').textContent = 'Try an operation to inspect its request and response.';
  byId('openapi-launch').disabled = true;
  byId('openapi-response-status').textContent = 'Waiting';
  const content = byId('openapi-output-content');
  content.replaceChildren();
  const placeholder = document.createElement('div');
  placeholder.className = 'workflow-result-placeholder';
  placeholder.textContent = 'Try an operation to see the generated HTTP request and API response.';
  content.append(placeholder);
}

function invalidateOpenApiPreview() {
  openApiImport.source = '';
  openApiImport.filename = '';
  openApiImport.operations = [];
  openApiImport.selected = null;
  openApiImport.enabled = false;
  byId('openapi-operation-count').textContent = 'No document';
  byId('openapi-selected-title').textContent = 'Select an operation';
  byId('openapi-selected-description').textContent = 'Generated parameters and a live request preview will appear here.';
  byId('openapi-method').classList.add('hidden');
  byId('openapi-arguments-form').replaceChildren();
  byId('openapi-try').disabled = true;
  byId('openapi-launch').textContent = 'Enable MCP bridge';
  byId('openapi-bridge-state').textContent = 'BRIDGE NOT ENABLED';
  byId('openapi-bridge-state').classList.remove('enabled');
  const sourceKind = document.querySelector('input[name="openapi-source-kind"]:checked').value;
  const selectedFile = byId('openapi-file').files?.[0];
  byId('openapi-source-name').textContent = sourceKind === 'file'
    ? (selectedFile?.name || 'Select a YAML or JSON file.')
    : (byId('openapi-url').value.trim() || 'Enter a document URL.');
  const operations = byId('openapi-operations');
  operations.replaceChildren();
  const empty = document.createElement('p');
  empty.className = 'workflow-muted';
  empty.textContent = 'Load a document to inspect its operations.';
  operations.append(empty);
  resetOpenApiResult();
}

async function readOpenApiSource() {
  const kind = document.querySelector('input[name="openapi-source-kind"]:checked').value;
  if (kind === 'url') {
    const source = byId('openapi-url').value.trim();
    if (!source) throw new Error('Enter the URL of an OpenAPI document.');
    try { new URL(source); } catch { throw new Error('Enter a valid document URL.'); }
    return { source, filename: source.split('/').pop()?.split('?')[0] || 'openapi-url' };
  }
  const file = byId('openapi-file').files?.[0];
  if (!file) throw new Error('Choose a local YAML or JSON document.');
  const source = await file.text();
  if (!source.trim()) throw new Error('The selected document is empty.');
  return { source, filename: file.name };
}

function showOpenApiView() {
  for (const id of ['explorer-tab', 'recipes-tab', 'workflows-tab', 'tool-recipes-tab', 'gallery-tab']) {
    byId(id).classList.remove('active');
    byId(id).setAttribute('aria-selected', 'false');
  }
  byId('openapi-tab').classList.add('active');
  byId('openapi-tab').setAttribute('aria-selected', 'true');
  for (const id of ['empty-state', 'tool-view', 'catalog-view', 'workflow-view', 'recipe-view', 'tool-recipe-view', 'artifact-gallery-view']) byId(id).classList.add('hidden');
  document.querySelector('.connect-panel').classList.add('hidden');
  byId('discovery-summary').classList.add('hidden');
  document.querySelector('.rail').classList.remove('gallery-mode', 'workflows-mode');
  byId('openapi-view').classList.remove('hidden');
  byId('crumb-tool').textContent = 'OpenAPI Import';
}

function renderOpenApiOperations() {
  const container = byId('openapi-operations');
  container.replaceChildren();
  const groups = new Map();
  for (const operation of openApiImport.operations) {
    const group = operation.group || 'Other operations';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(operation);
  }
  for (const [groupName, operations] of groups) {
    const group = document.createElement('section');
    group.className = 'openapi-group';
    const title = document.createElement('h4');
    title.className = 'openapi-group-title';
    title.textContent = groupName;
    group.append(title);
    for (const operation of operations) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `openapi-operation${openApiImport.selected?.name === operation.name ? ' active' : ''}`;
      button.setAttribute('aria-pressed', String(openApiImport.selected?.name === operation.name));
      const method = document.createElement('span');
      method.className = 'openapi-method';
      method.dataset.method = String(operation.method || 'GET').toUpperCase();
      method.textContent = String(operation.method || 'GET').toUpperCase();
      const copy = document.createElement('span');
      copy.className = 'openapi-operation-copy';
      const name = document.createElement('span');
      name.className = 'openapi-operation-name';
      name.textContent = operation.name;
      const path = document.createElement('span');
      path.className = 'openapi-operation-path';
      path.textContent = operation.path || '';
      copy.append(name, path);
      button.append(method, copy);
      button.addEventListener('click', () => selectOpenApiOperation(operation));
      group.append(button);
    }
    container.append(group);
  }
}

function selectOpenApiOperation(operation) {
  openApiImport.selected = operation;
  byId('openapi-selected-title').textContent = operation.name;
  byId('openapi-selected-description').textContent = operation.description || 'No description is documented for this operation.';
  const method = byId('openapi-method');
  method.textContent = String(operation.method || 'GET').toUpperCase();
  method.dataset.method = method.textContent;
  method.classList.remove('hidden');
  const form = byId('openapi-arguments-form');
  form.replaceChildren();
  const schema = operation.inputSchema || {};
  const properties = schema.properties || {};
  const required = new Set(schema.required || []);
  if (Object.keys(properties).length === 0) {
    const empty = document.createElement('p');
    empty.className = 'workflow-muted';
    empty.textContent = 'This operation takes no inputs.';
    form.append(empty);
  }
  for (const [name, property] of Object.entries(properties)) {
    form.append(makeOpenApiArgument(name, property || {}, required.has(name)));
  }
  byId('openapi-try').disabled = false;
  resetOpenApiResult();
  renderOpenApiOperations();
  setOpenApiNotice('');
}

function makeOpenApiArgument(name, schema, isRequired) {
  const label = document.createElement('label');
  label.className = 'openapi-argument';
  const title = document.createElement('span');
  title.append(document.createTextNode(name));
  if (isRequired) {
    const required = document.createElement('b');
    required.className = 'openapi-required';
    required.textContent = 'required';
    title.append(required);
  }
  if (schema.type) {
    const type = document.createElement('code');
    type.textContent = schema.type;
    title.append(type);
  }
  label.append(title);
  let control;
  if (Array.isArray(schema.enum)) {
    control = document.createElement('select');
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = 'Choose…';
    control.append(empty);
    for (const value of schema.enum) {
      const option = document.createElement('option');
      option.value = String(value);
      option.textContent = String(value);
      control.append(option);
    }
  } else if (schema.type === 'boolean') {
    control = document.createElement('select');
    for (const [value, text] of [['', 'Choose…'], ['true', 'true'], ['false', 'false']]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      control.append(option);
    }
  } else if (schema.type === 'object' || schema.type === 'array') {
    control = document.createElement('textarea');
    control.placeholder = schema.type === 'array' ? '[]' : '{}';
  } else {
    control = document.createElement('input');
    control.type = schema.type === 'integer' || schema.type === 'number' ? 'number' : 'text';
    if (schema.type === 'integer') control.step = '1';
    if (schema.format === 'date' || schema.format === 'date-time') control.placeholder = schema.format === 'date' ? 'YYYY-MM-DD' : 'ISO 8601 date and time';
  }
  control.dataset.openapiName = name;
  control.dataset.openapiType = schema.type || (Array.isArray(schema.enum) ? 'string' : 'string');
  control.required = isRequired;
  if (schema.default !== undefined) control.value = typeof schema.default === 'string' ? schema.default : JSON.stringify(schema.default);
  label.append(control);
  if (schema.description) {
    const help = document.createElement('small');
    help.className = 'openapi-help';
    help.textContent = schema.description;
    label.append(help);
  }
  return label;
}

function collectOpenApiArguments() {
  const result = {};
  for (const control of byId('openapi-arguments-form').querySelectorAll('[data-openapi-name]')) {
    const name = control.dataset.openapiName;
    const type = control.dataset.openapiType;
    const value = control.value;
    if (value === '') {
      if (control.required) throw new Error(`Enter a value for ${name}.`);
      continue;
    }
    if (type === 'boolean') result[name] = value === 'true';
    else if (type === 'integer' || type === 'number') {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || (type === 'integer' && !Number.isInteger(parsed))) throw new Error(`${name} must be a valid ${type}.`);
      result[name] = parsed;
    } else if (type === 'array' || type === 'object') {
      try { result[name] = JSON.parse(value); }
      catch { throw new Error(`${name} must be valid JSON.`); }
    } else result[name] = value;
  }
  return result;
}

function appendOpenApiOutputBlock(container, labelText, value) {
  const block = document.createElement('div');
  block.className = 'openapi-output-block';
  const label = document.createElement('div');
  label.className = 'openapi-output-label';
  label.textContent = labelText;
  const pre = document.createElement('pre');
  pre.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  block.append(label, pre);
  container.append(block);
}

async function previewOpenApi() {
  const button = byId('openapi-preview');
  button.disabled = true;
  button.textContent = 'Parsing…';
  setOpenApiNotice('');
  try {
    const { source, filename } = await readOpenApiSource();
    const payload = await api('/api/openapi/preview', { method: 'POST', body: JSON.stringify({ source, filename }) });
    openApiImport = { source, filename, operations: Array.isArray(payload.operations) ? payload.operations : [], selected: null, tested: false, enabled: false };
    byId('openapi-operation-count').textContent = `${openApiImport.operations.length} ${openApiImport.operations.length === 1 ? 'operation' : 'operations'}`;
    byId('openapi-source-name').textContent = filename;
    renderOpenApiOperations();
    byId('openapi-selected-title').textContent = 'Select an operation';
    byId('openapi-selected-description').textContent = 'Choose a generated tool to inspect its inputs and try a live request.';
    byId('openapi-arguments-form').replaceChildren();
    byId('openapi-try').disabled = true;
    byId('openapi-launch').disabled = true;
    byId('openapi-bridge-state').textContent = 'BRIDGE NOT ENABLED';
    byId('openapi-bridge-state').classList.remove('enabled');
    resetOpenApiResult();
    if (openApiImport.operations.length === 0) setOpenApiNotice('This document has no supported operations.', true);
  } catch (error) {
    invalidateOpenApiPreview();
    setOpenApiNotice(error instanceof Error ? error.message : 'Could not parse this OpenAPI document.', true);
  } finally {
    button.disabled = false;
    button.textContent = 'Preview operations';
  }
}

async function tryOpenApiOperation() {
  if (!openApiImport.selected) return;
  let argumentsObject;
  try { argumentsObject = collectOpenApiArguments(); }
  catch (error) { setOpenApiNotice(error instanceof Error ? error.message : 'Check the operation inputs.', true); return; }
  const button = byId('openapi-try');
  button.disabled = true;
  byId('openapi-try-state').textContent = 'Sending request…';
  byId('openapi-response-status').textContent = 'Running';
  setOpenApiNotice('');
  try {
    const payload = await api('/api/openapi/try', {
      method: 'POST',
      body: JSON.stringify({ source: openApiImport.source, filename: openApiImport.filename, operation: openApiImport.selected.name, arguments: argumentsObject }),
    });
    const content = byId('openapi-output-content');
    content.replaceChildren();
    appendOpenApiOutputBlock(content, 'Generated HTTP request', payload.request || {});
    appendOpenApiOutputBlock(content, `API response${payload.response?.status ? ` · HTTP ${payload.response.status}` : ''}`, payload.response ?? payload);
    const status = Number(payload.response?.status);
    const success = Number.isFinite(status) && status >= 200 && status < 400;
    openApiImport.tested = success;
    byId('openapi-response-status').textContent = Number.isFinite(status) ? `HTTP ${status}` : (success ? 'Succeeded' : 'Completed');
    byId('openapi-try-state').textContent = success ? 'Request inspected; bridge can be enabled.' : 'Inspect the response, then adjust inputs or source.';
    byId('openapi-launch').disabled = !success;
    if (!success) setOpenApiNotice('The API did not return a successful status, so bridge launch remains disabled.', true);
  } catch (error) {
    byId('openapi-response-status').textContent = 'Failed';
    byId('openapi-try-state').textContent = 'The request failed; bridge launch is disabled.';
    setOpenApiNotice(error instanceof Error ? error.message : 'The API request failed.', true);
  } finally {
    button.disabled = false;
  }
}

async function launchOpenApiBridge() {
  if (!openApiImport.tested) return;
  const button = byId('openapi-launch');
  button.disabled = true;
  button.textContent = 'Enabling…';
  setOpenApiNotice('');
  try {
    const payload = await api('/api/openapi/launch', {
      method: 'POST',
      body: JSON.stringify({ source: openApiImport.source, filename: openApiImport.filename }),
    });
    openApiImport.enabled = true;
    byId('openapi-bridge-state').textContent = 'MCP BRIDGE ENABLED';
    byId('openapi-bridge-state').classList.add('enabled');
    byId('openapi-try-state').textContent = 'Generated operations are available through the local MCP bridge.';
    button.textContent = 'Bridge enabled';
    if (Array.isArray(payload.tools)) {
      tools = payload.tools;
      byId('tool-tab-count').textContent = String(tools.length);
      byId('tool-count').textContent = String(tools.length);
      renderToolList();
    }
    setOpenApiNotice(`Enabled ${payload.tools?.length ?? openApiImport.operations.length} MCP tools. Connect an MCP client to the local /mcp endpoint.`);
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Enable MCP bridge';
    setOpenApiNotice(error instanceof Error ? error.message : 'Could not enable the MCP bridge.', true);
  }
}

byId('openapi-tab').addEventListener('click', showOpenApiView);
for (const tabId of ['explorer-tab', 'recipes-tab', 'workflows-tab', 'tool-recipes-tab', 'gallery-tab']) {
  byId(tabId).addEventListener('click', () => {
    byId('openapi-tab').classList.remove('active');
    byId('openapi-tab').setAttribute('aria-selected', 'false');
    byId('openapi-view').classList.add('hidden');
  });
}
document.querySelectorAll('input[name="openapi-source-kind"]').forEach((control) => control.addEventListener('change', () => {
  const isFile = control.value === 'file' && control.checked;
  byId('openapi-file-source').classList.toggle('hidden', !isFile);
  byId('openapi-url-source').classList.toggle('hidden', isFile);
  invalidateOpenApiPreview();
}));
byId('openapi-file').addEventListener('change', () => {
  const file = byId('openapi-file').files?.[0];
  byId('openapi-source-name').textContent = file?.name || 'Select a YAML or JSON file.';
  invalidateOpenApiPreview();
});
byId('openapi-url').addEventListener('input', invalidateOpenApiPreview);
byId('openapi-arguments-form').addEventListener('input', () => {
  if (openApiImport.tested) {
    resetOpenApiResult();
    byId('openapi-try-state').textContent = 'Inputs changed; try this operation again before enabling the bridge.';
  }
});
byId('openapi-arguments-form').addEventListener('change', () => {
  if (openApiImport.tested) {
    resetOpenApiResult();
    byId('openapi-try-state').textContent = 'Inputs changed; try this operation again before enabling the bridge.';
  }
});
byId('openapi-preview').addEventListener('click', previewOpenApi);
byId('openapi-try').addEventListener('click', tryOpenApiOperation);
byId('openapi-launch').addEventListener('click', launchOpenApiBridge);

form.addEventListener('submit', runTool);
byId('refresh-button').addEventListener('click', loadState);
byId('tool-search').addEventListener('input', () => renderToolList());
document.querySelectorAll('.rail-tab').forEach((tab) => tab.addEventListener('click', () => selectCatalog(tab.dataset.catalog)));
byId('profile-transport').addEventListener('change', updateTransportFields);
byId('saved-profile').addEventListener('change', () => {
  const profile = profiles.find((item) => item.id === byId('saved-profile').value);
  if (profile) fillProfile(profile);
  else fillProfile({ name: '', transport: 'stdio', command: '', args: [], cwd: '', url: '' });
});
byId('example-profile').addEventListener('click', () => {
  byId('saved-profile').value = '';
  fillProfile({ name: '提示词工作台示例', transport: 'stdio', command: 'node', args: ['examples/prompt-workbench/server.mjs'], cwd: '.' });
});
byId('resource-example-profile').addEventListener('click', async () => {
  hidePageError();
  try {
    const profile = await api('/api/resource-browser/demo-profile');
    fillProfile(profile);
    byId('connection-hint').textContent = '已填入资源浏览示例，提交后连接本地示例服务器。';
  } catch (error) {
    showPageError(error instanceof Error ? error.message : '无法加载资源浏览示例。');
  }
});
byId('connection-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = byId('connect-button');
  button.disabled = true;
  byId('connection-hint').textContent = 'Starting the MCP server…';
  hidePageError();
  try {
    const profile = readProfile();
    await api('/api/playground/connect', { method: 'POST', body: JSON.stringify({ profile }) });
    await loadProfiles();
    await loadState();
    byId('connection-hint').textContent = `Connected to ${profile.name}.`;
  } catch (error) {
    await loadProfiles();
    await loadState();
    setConnection('failed', 'Connection failed');
    showPageError(error instanceof Error ? error.message : 'Could not connect to the MCP server.');
    byId('connection-hint').textContent = 'Connection failed. Check the error and try again.';
  } finally {
    button.disabled = false;
  }
});
byId('save-profile').addEventListener('click', async () => {
  hidePageError();
  try {
    const profile = readProfile();
    const payload = await api('/api/playground/profiles', { method: 'POST', body: JSON.stringify({ profile }) });
    await loadProfiles();
    if (payload.profile?.id) byId('saved-profile').value = payload.profile.id;
    byId('connection-hint').textContent = `Saved “${profile.name}” locally.`;
  } catch (error) {
    showPageError(error instanceof Error ? error.message : 'Could not save this profile.');
  }
});
byId('reconnect-button').addEventListener('click', async () => {
  byId('connection-hint').textContent = 'Reconnecting…';
  hidePageError();
  try {
    await api('/api/playground/reconnect', { method: 'POST', body: '{}' });
    await loadState();
    byId('connection-hint').textContent = 'Connection refreshed; server catalogs reloaded.';
  } catch (error) {
    setConnection('failed', 'Disconnected');
    showPageError(error instanceof Error ? error.message : 'Could not reconnect.');
    byId('connection-hint').textContent = 'Reconnect failed. Check the server details.';
  }
});
byId('disconnect-button').addEventListener('click', async () => {
  try {
    await api('/api/playground/disconnect', { method: 'POST', body: '{}' });
    activeProfile = null;
    tools = [];
    resources = [];
    prompts = [];
    clearSelection();
    await loadState();
    byId('connection-hint').textContent = 'Disconnected from server.';
  } catch (error) {
    showPageError(error instanceof Error ? error.message : 'Could not disconnect.');
  }
});
byId('clear-recent').addEventListener('click', () => {
  recentCalls = [];
  renderRecentCalls();
});
byId('save-as-recipe').addEventListener('click', openRecipeCreateDialog);
byId('add-tool-to-recipe').addEventListener('click', () => {
  if (selectedTool) document.dispatchEvent(new CustomEvent('tool-recipe:add-tool', { detail: { toolName: selectedTool.name } }));
});
byId('recipe-create-form').addEventListener('submit', saveRecipe);
byId('recipe-create-cancel').addEventListener('click', () => byId('recipe-create-dialog').close());
byId('recipes-tab').addEventListener('click', activateRecipeView);
for (const tabId of ['explorer-tab', 'workflows-tab']) {
  byId(tabId).addEventListener('click', () => {
    byId('recipe-view').classList.add('hidden');
    document.querySelector('.rail').classList.remove('recipes-mode');
    byId('recipes-tab').classList.remove('active');
    byId('recipes-tab').setAttribute('aria-selected', 'false');
  });
}
byId('refresh-recipes').addEventListener('click', loadRecipes);
byId('import-recipe').addEventListener('click', () => byId('recipe-file').click());
byId('recipe-file').addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (file) void importRecipe(file);
});
byId('gallery-tab').addEventListener('click', async () => {
  byId('gallery-tab').classList.add('active');
  byId('gallery-tab').setAttribute('aria-selected', 'true');
  for (const tabId of ['explorer-tab', 'recipes-tab', 'workflows-tab']) {
    byId(tabId).classList.remove('active');
    byId(tabId).setAttribute('aria-selected', 'false');
  }
  byId('empty-state').classList.add('hidden');
  byId('tool-view').classList.add('hidden');
  byId('catalog-view').classList.add('hidden');
  byId('workflow-view').classList.add('hidden');
  byId('recipe-view').classList.add('hidden');
  document.querySelector('.connect-panel').classList.add('hidden');
  byId('discovery-summary').classList.add('hidden');
  byId('artifact-gallery-view').classList.remove('hidden');
  document.querySelector('.rail').classList.remove('recipes-mode');
  document.querySelector('.rail').classList.add('gallery-mode');
  byId('crumb-tool').textContent = 'Artifact Gallery';
  await refreshGallery();
});
byId('refresh-artifacts').addEventListener('click', refreshGallery);
byId('compare-artifacts').addEventListener('click', () => {
  if (compareArtifactIds.size === 2) openArtifactDialog(null, true);
});
byId('close-artifact-dialog').addEventListener('click', () => byId('artifact-viewer').close());
byId('copy-request').addEventListener('click', () => copyText(lastRequest, byId('copy-request'), '复制请求示例 '));
byId('copy-result').addEventListener('click', async () => {
  if (!lastOutput) return;
  await copyText(lastOutput, byId('copy-result'), '复制结果 ');
});

async function copyText(text, button, label, feedback = ['Copied ', 'Copy unavailable ']) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    button.firstChild.textContent = feedback[0];
    setTimeout(() => { button.firstChild.textContent = label; }, 1100);
  } catch {
    button.firstChild.textContent = feedback[1];
  }
}

document.addEventListener('keydown', (event) => {
  if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
    event.preventDefault();
    byId('tool-search').focus();
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && selectedTool) form.requestSubmit();
});

updateTransportFields();
renderRecentCalls();
renderRecentResources();
renderGallery();
void refreshGallery();
window.addEventListener('tool-catalog:open-in-explorer', async (event) => {
  const { serverId, toolName } = event.detail || {};
  if (!serverId || !toolName) return;
  try {
    await api(`/api/playground/select/${encodeURIComponent(serverId)}`, { method: 'POST' });
    byId('explorer-tab').click();
    await loadState();
    const tool = tools.find((entry) => entry.name === toolName);
    if (!tool) throw new Error(`${toolName} is no longer available on the selected server.`);
    selectTool(tool);
  } catch (error) {
    showPageError(error instanceof Error ? error.message : 'Could not open the tool in Explorer.');
  }
});
loadProfiles().then(loadState);
