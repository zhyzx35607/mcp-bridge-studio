const byId = (id) => document.getElementById(id);

const state = {
  catalogServers: [],
  selectedResource: null,
  lastRead: null,
  downloadUrls: [],
  requestedResourceOpened: false,
};

const listElement = byId("resource-list");
const searchElement = byId("resource-search");

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { Accept: "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}) },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || payload.message || `请求失败（${response.status}）`);
  }
  return payload;
}

function text(value) {
  return value === undefined || value === null ? "" : String(value);
}

function resourceLabel(item) {
  return text(item.title || item.name || item.uri || item.uriTemplate || "未命名资源");
}

function resourceAddress(item) {
  return text(item.uri || item.uriTemplate || "");
}

function resourceMimeType(item) {
  return text(item.mimeType || "服务器未提供 MIME 类型");
}

function resourceDescription(item) {
  return text(item.description || item.title || "服务器未提供说明");
}

function isTemplate(item) {
  return typeof item.uriTemplate === "string" && item.uriTemplate.length > 0;
}

function matchesSearch(item, server, query) {
  if (!query) return true;
  const haystack = [
    resourceLabel(item),
    resourceDescription(item),
    resourceAddress(item),
    server.name,
    item.mimeType,
  ].join(" ").toLowerCase();
  return haystack.includes(query);
}

async function loadCatalog() {
  const refresh = byId("resource-refresh");
  refresh.disabled = true;
  setStatus("catalog-status", "正在发现已连接服务器的资源…");
  byId("catalog-status").classList.remove("error");
  try {
    const payload = await api("/api/resource-browser/catalog");
    state.catalogServers = Array.isArray(payload.servers) ? payload.servers : [];
    renderCatalog();
    const count = state.catalogServers.reduce((total, server) => total + (server.resources?.length || 0) + (server.resourceTemplates?.length || 0), 0);
    const hasErrors = state.catalogServers.some((server) => server.error);
    setStatus("catalog-status", !state.catalogServers.length
      ? "暂未连接 MCP 服务器。"
      : count
        ? `已发现 ${count} 项资源。${hasErrors ? "部分资源列表暂不可用。" : ""}`
        : hasErrors
          ? "资源列表暂不可用，请检查服务器连接后刷新。"
          : "已连接服务器暂未提供可浏览的资源。");
    openRequestedResource();
  } catch (error) {
    state.catalogServers = [];
    renderCatalog();
    const message = error instanceof Error ? error.message : "资源列表读取失败。";
    setStatus("catalog-status", `资源列表读取失败：${message}`, true);
  } finally {
    refresh.disabled = false;
  }
}

function openRequestedResource() {
  if (state.requestedResourceOpened) return;
  const query = new URLSearchParams(window.location.search);
  const serverId = query.get("serverId");
  const uri = query.get("uri");
  if (!serverId || !uri) return;
  const server = state.catalogServers.find((entry) => entry.id === serverId);
  if (!server) {
    setStatus("catalog-status", "无法打开链接资源，请确认对应的 MCP 服务器仍已连接。", true);
    return;
  }
  const item = server.resources?.find((resource) => resource.uri === uri) || {
    uri,
    name: query.get("name") || uri,
    description: query.get("description") || "提示词模板链接的资源",
    ...(query.get("mimeType") ? { mimeType: query.get("mimeType") } : {}),
  };
  state.requestedResourceOpened = true;
  selectResource(server, item, false);
}

function setStatus(id, message, error = false) {
  const element = byId(id);
  element.textContent = message;
  element.classList.toggle("error", error);
}

function renderCatalog() {
  const query = searchElement.value.trim().toLowerCase();
  listElement.replaceChildren();
  if (!state.catalogServers.length) {
    const empty = document.createElement("p");
    empty.className = "server-empty";
    empty.textContent = "连接服务器后，这里会显示它提供的资源。";
    listElement.append(empty);
    return;
  }
  for (const server of state.catalogServers) {
    const resources = Array.isArray(server.resources) ? server.resources : [];
    const templates = Array.isArray(server.resourceTemplates) ? server.resourceTemplates : [];
    const entries = [...resources.map((item) => ({ item, template: false })), ...templates.map((item) => ({ item, template: true }))]
      .filter(({ item }) => matchesSearch(item, server, query));
    if (!entries.length && !server.error && query) continue;

    const group = document.createElement("section");
    group.className = "server-group";
    const heading = document.createElement("h2");
    heading.className = "server-heading";
    heading.textContent = text(server.name || server.id || "MCP 服务器");
    group.append(heading);
    if (server.error) {
      const error = document.createElement("p");
      error.className = "server-error";
      error.textContent = server.error;
      group.append(error);
    }
    if (!entries.length) {
      const empty = document.createElement("p");
      empty.className = "server-empty";
      empty.textContent = server.error ? "该服务器的资源列表暂不可用。" : "服务器暂未提供可浏览的资源。";
      group.append(empty);
    } else {
      for (const entry of entries) group.append(createResourceItem(server, entry.item, entry.template));
    }
    listElement.append(group);
  }
  if (!listElement.children.length) {
    const empty = document.createElement("p");
    empty.className = "server-empty";
    empty.textContent = query ? "没有匹配的资源。" : "服务器暂未提供可浏览的资源。";
    listElement.append(empty);
  }
}

function createResourceItem(server, item, template) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "resource-item";
  button.dataset.serverId = text(server.id);
  button.dataset.resourceUri = template ? "" : text(item.uri);
  button.dataset.resourceTemplate = template ? text(item.uriTemplate) : "";
  button.dataset.template = template ? "true" : "false";
  button.setAttribute("aria-pressed", "false");

  const name = document.createElement("span");
  name.className = "resource-name";
  name.textContent = resourceLabel(item);
  const description = document.createElement("span");
  description.className = "resource-description";
  description.textContent = resourceDescription(item);
  const address = document.createElement("code");
  address.className = "resource-address";
  address.textContent = resourceAddress(item);
  const mime = document.createElement("span");
  mime.className = "resource-mime-label";
  mime.textContent = `MIME 类型：${resourceMimeType(item)}`;
  button.append(name, description, address, mime);
  if (template) {
    const label = document.createElement("span");
    label.className = "template-label";
    label.textContent = "参数化资源";
    button.append(label);
  }
  button.addEventListener("click", () => selectResource(server, item, template));
  return button;
}

function selectResource(server, item, template) {
  state.selectedResource = { serverId: server.id, serverName: server.name, item, isTemplate: template };
  document.querySelectorAll(".resource-item").forEach((element) => {
    const selected = element.dataset.serverId === text(server.id)
      && (template ? element.dataset.resourceTemplate === text(item.uriTemplate) : element.dataset.resourceUri === text(item.uri));
    element.setAttribute("aria-pressed", String(selected));
  });
  byId("resource-empty").hidden = true;
  byId("resource-detail").hidden = false;
  byId("resource-server").textContent = text(server.name || server.id);
  byId("resource-title").textContent = resourceLabel(item);
  byId("resource-description").textContent = resourceDescription(item);
  byId("resource-uri").textContent = resourceAddress(item);
  byId("resource-mime-type").textContent = `MIME 类型：${resourceMimeType(item)}`;
  byId("resource-content").replaceChildren();
  byId("resource-status").textContent = "";
  state.lastRead = null;
  clearDownloadUrls();
  byId("resource-copy").disabled = true;
  const form = byId("resource-template-form");
  form.hidden = !template;
  if (template) {
    renderTemplateParameters(item);
  } else {
    readResource();
  }
}

function renderTemplateParameters(item) {
  const container = byId("resource-parameters");
  container.replaceChildren();
  const parameters = Array.isArray(item.parameters) ? item.parameters : [];
  for (const parameter of parameters) {
    const field = document.createElement("label");
    field.className = "parameter-field";
    const label = document.createElement("span");
    label.textContent = `${parameter.name}${parameter.required ? "（必填）" : "（可选）"}`;
    const input = document.createElement("input");
    input.className = "parameter-input";
    input.name = parameter.name;
    input.type = "text";
    input.autocomplete = "off";
    input.required = Boolean(parameter.required);
    input.placeholder = `填写 ${parameter.name}`;
    field.append(label, input);
    container.append(field);
  }
}

function templateParametersFromForm() {
  const values = {};
  new FormData(byId("resource-template-form")).forEach((value, key) => { values[key] = String(value); });
  return values;
}

async function readResource() {
  const selected = state.selectedResource;
  if (!selected) return;
  const readButton = byId("resource-read-template");
  const reloadButton = byId("resource-reload");
  const copyButton = byId("resource-copy");
  readButton.disabled = true;
  reloadButton.disabled = true;
  copyButton.disabled = true;
  byId("resource-content").setAttribute("aria-busy", "true");
  setStatus("resource-status", "正在读取资源…");
  try {
    const body = selected.isTemplate
      ? { serverId: selected.serverId, uriTemplate: selected.item.uriTemplate, parameters: templateParametersFromForm() }
      : { serverId: selected.serverId, uri: selected.item.uri };
    const payload = await api("/api/resource-browser/read", { method: "POST", body: JSON.stringify(body) });
    state.lastRead = { uri: payload.uri || body.uri || body.uriTemplate, contents: payload.result?.contents || [], text: "" };
    byId("resource-uri").textContent = text(state.lastRead.uri);
    const rendered = renderContents(state.lastRead.contents);
    setStatus("resource-status", rendered.empty
      ? "资源内容为空：服务器未返回内容。"
      : rendered.unsupported
        ? "资源已读取，但包含暂不支持预览的二进制内容；可下载原始文件。"
        : "资源读取完成。");
  } catch (error) {
    state.lastRead = null;
    byId("resource-content").replaceChildren();
    const message = error instanceof Error ? error.message : "服务器暂不可用，请检查连接后重试。";
    setStatus("resource-status", message.includes("资源读取失败") ? message : `资源读取失败：${message}`, true);
  } finally {
    readButton.disabled = false;
    reloadButton.disabled = false;
    byId("resource-content").setAttribute("aria-busy", "false");
    copyButton.disabled = !state.lastRead?.text;
  }
}

function renderContents(contents) {
  clearDownloadUrls();
  const container = byId("resource-content");
  container.replaceChildren();
  const textParts = [];
  if (!Array.isArray(contents) || !contents.length) {
    const empty = document.createElement("p");
    empty.className = "unsupported";
    empty.textContent = "服务器未返回资源内容。";
    container.append(empty);
    state.lastRead.text = "";
    return { empty: true, unsupported: false };
  }
  const mimeTypes = [...new Set(contents.map((content) => text(content.mimeType)).filter(Boolean))];
  byId("resource-mime-type").textContent = `MIME 类型：${mimeTypes.length ? mimeTypes.join("、") : resourceMimeType(state.selectedResource?.item || {})}`;
  contents.forEach((content, index) => {
    const block = document.createElement("article");
    block.className = "resource-block";
    const heading = document.createElement("div");
    heading.className = "resource-block-heading";
    const mime = document.createElement("span");
    mime.className = "resource-mime";
    const mimeLabel = text(content.mimeType || (content.type === "text" ? "text/plain" : "application/octet-stream"));
    mime.textContent = mimeLabel;
    mime.dataset.mime = mimeLabel;
    mime.setAttribute("aria-label", mimeLabel);
    heading.append(mime);
    const file = document.createElement("a");
    file.dataset.resourceDownload = "true";
    file.className = "button secondary";
    file.textContent = "下载原始文件";
    file.setAttribute("aria-label", "下载原始文件");
    const download = contentDownload(content, mime.textContent, index);
    file.href = download.url;
    file.download = download.name;
    state.downloadUrls.push(download.url);
    heading.append(file);
    block.append(heading);

    if (content.type === "text" || typeof content.text === "string") {
      const rendered = formatTextContent(content.text, content.mimeType);
      const documentElement = document.createElement("pre");
      documentElement.className = "resource-document";
      documentElement.textContent = rendered;
      block.append(documentElement);
      textParts.push(rendered);
    } else if (content.type === "blob" || typeof content.blob === "string") {
      const unsupported = document.createElement("p");
      unsupported.className = "unsupported";
      unsupported.textContent = "此内容为二进制数据，暂不支持在线预览；可下载原始文件。";
      block.append(unsupported);
    } else {
      const unsupported = document.createElement("p");
      unsupported.className = "unsupported";
      unsupported.textContent = "此内容格式暂不支持在线预览；可下载原始文件。";
      block.append(unsupported);
    }
    container.append(block);
  });
  state.lastRead.text = textParts.join("\n\n");
  return {
    empty: false,
    unsupported: contents.some((content) => content.type === "blob" || typeof content.blob === "string" || (content.type !== "text" && typeof content.text !== "string")),
  };
}

function formatTextContent(value, mimeType = "") {
  const source = text(value);
  const looksJson = mimeType.includes("json") || /^\s*[\[{]/.test(source);
  if (looksJson) {
    try { return JSON.stringify(JSON.parse(source), null, 2); } catch { /* keep original text */ }
  }
  return source;
}

function contentDownload(content, mimeType, index) {
  let blob;
  if (content.type === "blob" || typeof content.blob === "string") {
    try {
      const binary = atob(content.blob || "");
      const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      blob = new Blob([bytes], { type: mimeType });
    } catch {
      blob = new Blob([text(content.blob)], { type: mimeType });
    }
  } else {
    blob = new Blob([text(content.text)], { type: mimeType || "text/plain" });
  }
  return { url: URL.createObjectURL(blob), name: downloadName(state.lastRead?.uri, index, mimeType) };
}

function downloadName(uri, index, mimeType) {
  const base = text(uri).split("/").filter(Boolean).pop() || "resource";
  const safe = base.replace(/[^a-zA-Z0-9._-]+/g, "-") || "resource";
  if (index === 0) return safe.includes(".") ? safe : `${safe}${mimeType.includes("json") ? ".json" : ".txt"}`;
  return `${safe}-${index + 1}`;
}

function clearDownloadUrls() {
  state.downloadUrls.splice(0).forEach((url) => URL.revokeObjectURL(url));
}

async function copyContent() {
  if (!state.lastRead?.text) return;
  try {
    await navigator.clipboard.writeText(state.lastRead.text);
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = state.lastRead.text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
  }
  setStatus("resource-status", "内容已复制");
}

byId("resource-refresh").addEventListener("click", loadCatalog);
searchElement.addEventListener("input", renderCatalog);
byId("resource-reload").addEventListener("click", readResource);
byId("resource-copy").addEventListener("click", copyContent);
byId("resource-template-form").addEventListener("submit", (event) => {
  event.preventDefault();
  readResource();
});

loadCatalog();
