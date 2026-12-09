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
  return { title: '未命名阅读包', sections: [] };
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || payload.message || `服务器返回 HTTP ${response.status}。`);
  return payload;
}

function setDirty(value) {
  dirty = value;
  saveState.textContent = value ? '有未保存的更改' : (currentPack.id ? '已保存到本地' : '新建阅读包');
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
  if (value.includes('markdown') || value === 'text/x-markdown') return 'Markdown';
  if (value.includes('json')) return 'JSON 文本';
  if (value === 'text/plain') return '纯文本';
  if (value.startsWith('text/')) return value.slice(5).toUpperCase();
  return value ? value.toUpperCase() : '文本资源';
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
      ? '此服务器没有可读取的资源。'
      : '请从 Explorer 连接 MCP 服务器以浏览资源。');
    resourceList.append(placeholder);
    return;
  }
  if (!visible.length) {
    resourceList.append(create('div', 'list-placeholder', '没有符合搜索条件的资源。'));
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
    const button = create('button', alreadyAdded ? 'button secondary' : 'button primary', alreadyAdded ? '已添加' : '加入阅读包');
    button.type = 'button';
    button.dataset.action = 'add-resource';
    button.dataset.uri = resource.uri;
    button.setAttribute('aria-label', `${alreadyAdded ? '已添加' : '加入阅读包'}：${resource.name || resource.uri}`);
    button.disabled = alreadyAdded || !isReadable(resource);
    if (!isReadable(resource)) {
      button.textContent = '非文本';
      button.title = '阅读包目前支持文本和 Markdown 资源。';
    }
    top.append(copy, button);
    card.append(top);
    const reference = create('div', 'resource-reference');
    reference.append(create('strong', '', resource.serverName || 'MCP server'), create('span', '', resource.uri));
    card.append(reference);
    const type = create('span', `resource-type${mimeLabel(resource.mimeType) === 'Markdown' ? ' markdown' : ''}`, mimeLabel(resource.mimeType));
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
  byId('pack-word-count').textContent = `${words.toLocaleString()} 词`;
  packSections.replaceChildren();

  if (!count) {
    const empty = create('div', 'empty-pack');
    empty.append(create('div', 'empty-icon', '▤'), create('h3', '', '从这里开始整理阅读包'));
    empty.append(create('p', '', '从资源库添加文档。每份文档都会从已连接的服务器读取并在此预览。'));
    empty.append(create('span', 'empty-hint', '选择资源  →  加入阅读包'));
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
    title.setAttribute('aria-label', `第 ${index + 1} 节标题`);
    title.dataset.action = 'rename-section';
    title.dataset.uri = section.uri;
    title.addEventListener('input', () => {
      section.title = title.value;
      setDirty(true);
    });
    bar.append(title);
    bar.append(create('span', 'section-server', section.serverName || 'MCP 服务器'));
    const controls = create('div', 'section-controls');
    const up = create('button', '', '↑');
    up.type = 'button';
    up.title = '上移本节';
    up.setAttribute('aria-label', `上移“${title.value}”`);
    up.dataset.action = 'move-up';
    up.dataset.uri = section.uri;
    up.disabled = index === 0;
    const down = create('button', '', '↓');
    down.type = 'button';
    down.title = '下移本节';
    down.setAttribute('aria-label', `下移“${title.value}”`);
    down.dataset.action = 'move-down';
    down.dataset.uri = section.uri;
    down.disabled = index === count - 1;
    const remove = create('button', 'remove-section', '×');
    remove.type = 'button';
    remove.title = '移除本节';
    remove.setAttribute('aria-label', `移除“${title.value}”`);
    remove.dataset.action = 'remove-section';
    remove.dataset.uri = section.uri;
    controls.append(up, down, remove);
    bar.append(controls);
    article.append(bar);

    const reference = create('div', 'section-reference');
    reference.append(create('strong', '', section.serverName || 'MCP 服务器'), create('span', '', section.uri));
    article.append(reference);
    const preview = create('pre', 'section-preview');
    preview.textContent = section.text;
    preview.setAttribute('aria-label', `${section.title || section.name || '资源'}文档预览`);
    article.append(preview);
    packSections.append(article);
  });
}

function renderSavedPacks() {
  const select = byId('saved-packs');
  const selected = currentPack.id || '';
  select.replaceChildren(new Option('新建阅读包', ''));
  for (const pack of packs) select.append(new Option(pack.title || '未命名阅读包', pack.id));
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
      ? `已连接 · ${payload.serverName || 'MCP 服务器'}`
      : '未连接服务器';
    libraryServer.textContent = payload.connected ? `已连接到 ${payload.serverName || 'MCP 服务器'}` : '请从工具浏览器连接服务器';
    libraryServer.parentElement.classList.toggle('connected', Boolean(payload.connected));
    renderResources();
  } catch (error) {
    resources = [];
    state.classList.remove('connected');
    state.classList.add('failed');
    byId('connection-label').textContent = '无法加载资源';
    libraryServer.textContent = error instanceof Error ? error.message : '资源目录暂不可用';
    libraryServer.parentElement.classList.remove('connected');
    renderResources();
    showToast(`无法加载资源。${error instanceof Error ? error.message : ''}`.trim(), true);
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
  button.textContent = '正在读取…';
  clearNotice();
  try {
    const payload = await api('/api/resource-packs/read', {
      method: 'POST',
      body: JSON.stringify({ uri }),
    });
    if (typeof payload.text !== 'string') throw new Error('服务器没有返回文本文档。');
    currentPack.sections.push({
      uri: payload.uri || uri,
      title: payload.name || resource.name || uri,
      serverName: payload.serverName || resource.serverName || 'MCP 服务器',
      mimeType: payload.mimeType || resource.mimeType || 'text/plain',
      text: payload.text,
    });
    setDirty(true);
    renderPack();
    renderResources();
    packSections.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    showToast(`已将 ${payload.name || resource.name || '资源'}加入阅读包。`);
  } catch (error) {
    button.disabled = false;
    button.textContent = '加入阅读包';
    showNotice(`无法读取此资源。${error instanceof Error ? error.message : ''}`.trim(), true);
  }
}

async function savePack() {
  const title = byId('pack-title').value.trim();
  if (!title) {
    byId('pack-title').focus();
    showToast('保存前请先填写阅读包标题。', true);
    return false;
  }
  if (!currentPack.sections.length) {
    showToast('保存前请至少添加一项资源。', true);
    return false;
  }
  const button = byId('save-pack');
  button.disabled = true;
  saveState.textContent = '正在保存…';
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
    showToast(`已保存“${currentPack.title}”。`);
    return true;
  } catch (error) {
    saveState.textContent = '保存失败';
    saveState.classList.add('error');
    showNotice(`无法保存阅读包。${error instanceof Error ? error.message : ''}`.trim(), true);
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
      throw new Error(payload.error || `服务器返回 HTTP ${response.status}。`);
    }
    const blob = await response.blob();
    const fallback = `${currentPack.title.toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g, '-').replace(/^-|-$/g, '') || '阅读包'}.${format === 'html' ? 'html' : 'md'}`;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = parseDownloadName(response, fallback);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    showToast(`已下载${format === 'html' ? '离线 HTML 阅读器' : 'Markdown 文档集'}。`);
  } catch (error) {
    showNotice(`无法导出阅读包。${error instanceof Error ? error.message : ''}`.trim(), true);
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
  byId('pack-title').value = currentPack.title || '未命名阅读包';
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
  if (packLoad.status === 'rejected') showToast(`无法加载已保存的阅读包。${packLoad.reason instanceof Error ? packLoad.reason.message : ''}`.trim(), true);
});
