const byId = (id) => document.getElementById(id);
const resourceList = byId('resource-list');
const packSections = byId('pack-sections');
const saveState = byId('save-state');

let resources = [];
let packs = [];
let currentPack = newPack();
let dirty = false;
let toastTimer;

function newPack() {
  return { title: 'Untitled reading pack', sections: [] };
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || payload.message || `The server returned HTTP ${response.status}.`);
  return payload;
}

function setDirty(value) {
  dirty = value;
  saveState.textContent = value ? 'Unsaved changes' : (currentPack.id ? 'Saved locally' : 'New pack');
  saveState.classList.toggle('saved', !value && Boolean(currentPack.id));
  saveState.classList.remove('error');
}

function showToast(message, error = false) {
  const toast = byId('toast');
  toast.textContent = message;
  toast.classList.toggle('error', error);
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
}

function showNotice(message, error = false) {
  const notice = byId('pack-notice');
  notice.textContent = message;
  notice.classList.toggle('error', error);
  notice.classList.remove('hidden');
}

function clearNotice() {
  byId('pack-notice').classList.add('hidden');
}

function isReadable(resource) {
  const mimeType = (resource.mimeType || '').split(';', 1)[0].trim().toLowerCase();
  return !mimeType || mimeType.startsWith('text/') || [
    'application/json', 'application/xml', 'application/yaml', 'application/x-yaml',
    'application/toml', 'application/javascript', 'application/x-javascript',
    'application/sql', 'application/graphql', 'application/ld+json',
  ].includes(mimeType);
}

function mimeLabel(mimeType = '') {
  const value = mimeType.toLowerCase();
  if (value.includes('markdown') || value === 'text/x-markdown') return 'MARKDOWN';
  if (value.includes('json')) return 'JSON TEXT';
  if (value.startsWith('text/')) return value.slice(5).toUpperCase();
  return value ? value.toUpperCase() : 'TEXT RESOURCE';
}

function create(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function renderResources() {
  const query = byId('resource-search').value.trim().toLowerCase();
  const visible = resources.filter((resource) => [resource.name, resource.description, resource.uri, resource.serverName]
    .some((part) => String(part ?? '').toLowerCase().includes(query)));
  resourceList.replaceChildren();
  byId('resource-count').textContent = String(resources.length);

  if (!resources.length) {
    const placeholder = create('div', 'list-placeholder', byId('connection-state').classList.contains('connected')
      ? 'This server has no readable resources.'
      : 'Connect an MCP server from Explorer to browse its resources.');
    resourceList.append(placeholder);
    return;
  }
  if (!visible.length) {
    resourceList.append(create('div', 'list-placeholder', 'No resources match your search.'));
    return;
  }

  for (const resource of visible) {
    const card = create('article', 'resource-card');
    const alreadyAdded = currentPack.sections.some((section) => section.uri === resource.uri);
    if (alreadyAdded) card.classList.add('is-added');
    const top = create('div', 'resource-card-top');
    const copy = create('div', 'resource-copy');
    copy.append(create('h3', 'resource-name', resource.name || resource.uri));
    if (resource.description) copy.append(create('p', 'resource-description', resource.description));
    const button = create('button', alreadyAdded ? 'button secondary' : 'button primary', alreadyAdded ? 'Added' : 'Add to pack');
    button.type = 'button';
    button.dataset.action = 'add-resource';
    button.dataset.uri = resource.uri;
    button.setAttribute('aria-label', `${alreadyAdded ? 'Already added' : 'Add to pack'}: ${resource.name || resource.uri}`);
    button.disabled = alreadyAdded || !isReadable(resource);
    if (!isReadable(resource)) {
      button.textContent = 'Not text';
      button.title = 'Reading packs currently support text and Markdown resources.';
    }
    top.append(copy, button);
    card.append(top);
    const reference = create('div', 'resource-reference');
    reference.append(create('strong', '', resource.serverName || 'MCP server'), create('span', '', resource.uri));
    card.append(reference);
    const type = create('span', `resource-type${mimeLabel(resource.mimeType).includes('MARKDOWN') ? ' markdown' : ''}`, mimeLabel(resource.mimeType));
    card.append(type);
    resourceList.append(card);
  }
}

function renderPack() {
  const count = currentPack.sections.length;
  byId('section-count').textContent = String(count);
  byId('download-html').disabled = count === 0;
  byId('download-markdown').disabled = count === 0;
  const words = currentPack.sections.reduce((total, section) => total + (section.text.trim().match(/\S+/g)?.length ?? 0), 0);
  byId('pack-word-count').textContent = `${words.toLocaleString()} ${words === 1 ? 'word' : 'words'}`;
  packSections.replaceChildren();

  if (!count) {
    const empty = create('div', 'empty-pack');
    empty.append(create('div', 'empty-icon', '▤'), create('h3', '', 'Your reading pack starts here'));
    empty.append(create('p', '', 'Add documents from the library. Each one is read from the connected server and previewed here.'));
    empty.append(create('span', 'empty-hint', 'Choose a resource  →  Add to pack'));
    packSections.append(empty);
    return;
  }

  currentPack.sections.forEach((section, index) => {
    const article = create('article', 'pack-section');
    article.dataset.uri = section.uri;
    article.dataset.index = String(index);
    const bar = create('div', 'section-bar');
    bar.append(create('span', 'section-number', String(index + 1).padStart(2, '0')));
    const title = create('input', 'section-title');
    title.type = 'text';
    title.value = section.title || section.name || section.uri;
    title.maxLength = 160;
    title.setAttribute('aria-label', `Section ${index + 1} title`);
    title.dataset.action = 'rename-section';
    title.dataset.uri = section.uri;
    title.addEventListener('input', () => {
      section.title = title.value;
      setDirty(true);
    });
    bar.append(title);
    bar.append(create('span', 'section-server', section.serverName || 'MCP server'));
    const controls = create('div', 'section-controls');
    const up = create('button', '', '↑');
    up.type = 'button';
    up.title = 'Move section up';
    up.setAttribute('aria-label', `Move ${title.value} up`);
    up.dataset.action = 'move-up';
    up.dataset.uri = section.uri;
    up.disabled = index === 0;
    const down = create('button', '', '↓');
    down.type = 'button';
    down.title = 'Move section down';
    down.setAttribute('aria-label', `Move ${title.value} down`);
    down.dataset.action = 'move-down';
    down.dataset.uri = section.uri;
    down.disabled = index === count - 1;
    const remove = create('button', 'remove-section', '×');
    remove.type = 'button';
    remove.title = 'Remove section';
    remove.setAttribute('aria-label', `Remove ${title.value}`);
    remove.dataset.action = 'remove-section';
    remove.dataset.uri = section.uri;
    controls.append(up, down, remove);
    bar.append(controls);
    article.append(bar);

    const reference = create('div', 'section-reference');
    reference.append(create('strong', '', section.serverName || 'MCP server'), create('span', '', section.uri));
    article.append(reference);
    const preview = create('pre', 'section-preview');
    preview.textContent = section.text;
    preview.setAttribute('aria-label', `${section.title || section.name || 'Resource'} document preview`);
    article.append(preview);
    packSections.append(article);
  });
}

function renderSavedPacks() {
  const select = byId('saved-packs');
  const selected = currentPack.id || '';
  select.replaceChildren(new Option('New pack', ''));
  for (const pack of packs) select.append(new Option(pack.title || 'Untitled reading pack', pack.id));
  if (packs.some((pack) => pack.id === selected)) select.value = selected;
}

async function loadCatalog() {
  const state = byId('connection-state');
  const libraryServer = byId('library-server');
  byId('refresh-resources').disabled = true;
  try {
    const payload = await api('/api/resource-packs/catalog');
    resources = Array.isArray(payload.resources) ? payload.resources : [];
    state.classList.toggle('connected', Boolean(payload.connected));
    state.classList.toggle('failed', false);
    byId('connection-label').textContent = payload.connected
      ? `Connected · ${payload.serverName || 'MCP server'}`
      : 'No connected server';
    libraryServer.textContent = payload.connected ? `Connected to ${payload.serverName || 'MCP server'}` : 'Connect a server from Explorer';
    libraryServer.parentElement.classList.toggle('connected', Boolean(payload.connected));
    renderResources();
  } catch (error) {
    resources = [];
    state.classList.remove('connected');
    state.classList.add('failed');
    byId('connection-label').textContent = 'Could not load resources';
    libraryServer.textContent = error instanceof Error ? error.message : 'Resource catalog unavailable';
    libraryServer.parentElement.classList.remove('connected');
    renderResources();
    showToast(`Could not load resources. ${error instanceof Error ? error.message : ''}`.trim(), true);
  } finally {
    byId('refresh-resources').disabled = false;
  }
}

async function loadPacks() {
  const payload = await api('/api/resource-packs');
  packs = Array.isArray(payload.packs) ? payload.packs : [];
  renderSavedPacks();
}

async function addResource(uri, button) {
  if (currentPack.sections.some((section) => section.uri === uri)) return;
  const resource = resources.find((item) => item.uri === uri);
  if (!resource || !isReadable(resource)) return;
  button.disabled = true;
  button.textContent = 'Reading…';
  clearNotice();
  try {
    const payload = await api('/api/resource-packs/read', {
      method: 'POST',
      body: JSON.stringify({ uri }),
    });
    if (typeof payload.text !== 'string') throw new Error('The server did not return a text document.');
    currentPack.sections.push({
      uri: payload.uri || uri,
      title: payload.name || resource.name || uri,
      serverName: payload.serverName || resource.serverName || 'MCP server',
      mimeType: payload.mimeType || resource.mimeType || 'text/plain',
      text: payload.text,
    });
    setDirty(true);
    renderPack();
    renderResources();
    packSections.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    showToast(`Added ${payload.name || resource.name || 'resource'} to your pack.`);
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Add to pack';
    showNotice(`Could not read this resource. ${error instanceof Error ? error.message : ''}`.trim(), true);
  }
}

async function savePack() {
  const title = byId('pack-title').value.trim();
  if (!title) {
    byId('pack-title').focus();
    showToast('Give this reading pack a title before saving.', true);
    return false;
  }
  if (!currentPack.sections.length) {
    showToast('Add at least one resource before saving.', true);
    return false;
  }
  const button = byId('save-pack');
  button.disabled = true;
  saveState.textContent = 'Saving…';
  clearNotice();
  try {
    const pack = { ...currentPack, title };
    const payload = await api('/api/resource-packs', {
      method: 'POST',
      body: JSON.stringify({ pack }),
    });
    currentPack = payload.pack;
    byId('pack-title').value = currentPack.title;
    packs = [currentPack, ...packs.filter((item) => item.id !== currentPack.id)];
    renderSavedPacks();
    renderResources();
    setDirty(false);
    showToast(`Saved “${currentPack.title}”.`);
    return true;
  } catch (error) {
    saveState.textContent = 'Save failed';
    saveState.classList.add('error');
    showNotice(`Could not save the reading pack. ${error instanceof Error ? error.message : ''}`.trim(), true);
    return false;
  } finally {
    button.disabled = false;
  }
}

function parseDownloadName(response, fallback) {
  const disposition = response.headers.get('content-disposition') || '';
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plain = disposition.match(/filename="?([^";]+)"?/i);
  const value = encoded?.[1] || plain?.[1];
  if (!value) return fallback;
  try { return decodeURIComponent(value); } catch { return value; }
}

async function download(format) {
  if (!currentPack.sections.length) return;
  const saved = await savePack();
  if (!saved) return;
  const button = byId(format === 'html' ? 'download-html' : 'download-markdown');
  button.disabled = true;
  try {
    const response = await fetch(`/api/resource-packs/export/${encodeURIComponent(currentPack.id)}?format=${format}`, {
      headers: { Accept: format === 'html' ? 'text/html' : 'text/markdown, text/plain' },
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `The server returned HTTP ${response.status}.`);
    }
    const blob = await response.blob();
    const fallback = `${currentPack.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'reading-pack'}.${format === 'html' ? 'html' : 'md'}`;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = parseDownloadName(response, fallback);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    showToast(`Downloaded ${format === 'html' ? 'offline HTML reader' : 'Markdown bundle'}.`);
  } catch (error) {
    showNotice(`Could not export this pack. ${error instanceof Error ? error.message : ''}`.trim(), true);
  } finally {
    button.disabled = false;
  }
}

function moveSection(uri, offset) {
  const index = currentPack.sections.findIndex((section) => section.uri === uri);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= currentPack.sections.length) return;
  [currentPack.sections[index], currentPack.sections[target]] = [currentPack.sections[target], currentPack.sections[index]];
  setDirty(true);
  renderPack();
}

function selectPack(id) {
  currentPack = id ? structuredClone(packs.find((pack) => pack.id === id) || newPack()) : newPack();
  byId('pack-title').value = currentPack.title || 'Untitled reading pack';
  clearNotice();
  setDirty(false);
  renderPack();
  renderResources();
}

function startNewPack() {
  currentPack = newPack();
  byId('pack-title').value = currentPack.title;
  clearNotice();
  setDirty(false);
  renderSavedPacks();
  renderPack();
  renderResources();
}

resourceList.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action="add-resource"]');
  if (button) void addResource(button.dataset.uri, button);
});

packSections.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  if (button.dataset.action === 'move-up') moveSection(button.dataset.uri, -1);
  else if (button.dataset.action === 'move-down') moveSection(button.dataset.uri, 1);
  else if (button.dataset.action === 'remove-section') {
    currentPack.sections = currentPack.sections.filter((section) => section.uri !== button.dataset.uri);
    setDirty(true);
    renderPack();
    renderResources();
  }
});

byId('resource-search').addEventListener('input', renderResources);
byId('refresh-resources').addEventListener('click', () => void loadCatalog());
byId('pack-title').addEventListener('input', () => setDirty(true));
byId('saved-packs').addEventListener('change', (event) => selectPack(event.target.value));
byId('new-pack').addEventListener('click', startNewPack);
byId('save-pack').addEventListener('click', () => void savePack());
byId('download-html').addEventListener('click', () => void download('html'));
byId('download-markdown').addEventListener('click', () => void download('markdown'));

document.addEventListener('keydown', (event) => {
  if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
    event.preventDefault();
    byId('resource-search').focus();
  }
});

renderPack();
Promise.allSettled([loadCatalog(), loadPacks()]).then((results) => {
  const packLoad = results[1];
  if (packLoad.status === 'rejected') showToast(`Could not load saved packs. ${packLoad.reason instanceof Error ? packLoad.reason.message : ''}`.trim(), true);
});
