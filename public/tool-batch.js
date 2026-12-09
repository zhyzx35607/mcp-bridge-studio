const api = async (path, options = {}) => {
  const response = await fetch(path, {
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...options,
  });
  if (path.endsWith('/export.csv')) {
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `服务器返回了 HTTP 状态码 ${response.status}。`);
    }
    return response;
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `服务器返回了 HTTP 状态码 ${response.status}。`);
  return payload;
};

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => String(value ?? '');
const fieldType = (schema = {}) => Array.isArray(schema.type)
  ? schema.type.filter((type) => type !== 'null')[0] || 'string'
  : schema.type || (schema.properties ? 'object' : schema.items ? 'array' : 'string');
function parseDelimited(source) {
  const firstLine = source.split(/\r?\n/, 1)[0] || '';
  const delimiter = firstLine.includes('\t') ? '\t' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += char;
  }
  row.push(cell.replace(/\r$/, ''));
  rows.push(row);
  while (rows.length && rows.at(-1).every((value) => value.trim() === '')) rows.pop();
  if (rows.length < 2) throw new Error('请提供标题行和至少一行参数。');
  const headers = rows.shift().map((header, index) => header.trim() || `列 ${index + 1}`);
  if (new Set(headers).size !== headers.length) throw new Error('标题列名称不能重复，请调整 CSV/TSV 第一行。');
  return { headers, rows: rows.map((values) => headers.map((_, index) => values[index] ?? '')) };
}

function convertValue(value, schema, name, rowNumber) {
  const type = fieldType(schema);
  const trimmed = value.trim();
  if (!trimmed) {
    if (schema.default !== undefined) return schema.default;
    return undefined;
  }
  let parsed = value;
  if (type === 'integer' || type === 'number') {
    parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || (type === 'integer' && !Number.isInteger(parsed))) {
      throw new Error(`第 ${rowNumber} 行「${name}」必须是${type === 'integer' ? '整数' : '数字'}。`);
    }
  } else if (type === 'boolean') {
    const normalized = trimmed.toLowerCase();
    if (['true', '1', 'yes', '是'].includes(normalized)) parsed = true;
    else if (['false', '0', 'no', '否'].includes(normalized)) parsed = false;
    else throw new Error(`第 ${rowNumber} 行「${name}」必须是 true/false。`);
  } else if (type === 'object' || type === 'array') {
    try { parsed = JSON.parse(trimmed); }
    catch { throw new Error(`第 ${rowNumber} 行「${name}」必须是有效 JSON。`); }
    if (type === 'object' && !isRecord(parsed)) throw new Error(`第 ${rowNumber} 行「${name}」必须是 JSON 对象。`);
    if (type === 'array' && !Array.isArray(parsed)) throw new Error(`第 ${rowNumber} 行「${name}」必须是 JSON 数组。`);
  }
  if (Array.isArray(schema.enum)) {
    const enumValue = schema.enum.find((item) => String(item) === String(parsed));
    if (enumValue === undefined) throw new Error(`第 ${rowNumber} 行「${name}」须为以下值之一：${schema.enum.join('、')}。`);
    parsed = enumValue;
  }
  if (schema.minimum !== undefined && typeof parsed === 'number' && parsed < schema.minimum) throw new Error(`第 ${rowNumber} 行「${name}」不能小于 ${schema.minimum}。`);
  if (schema.maximum !== undefined && typeof parsed === 'number' && parsed > schema.maximum) throw new Error(`第 ${rowNumber} 行「${name}」不能大于 ${schema.maximum}。`);
  return parsed;
}

function needsSideEffectConfirmation(tool) {
  const annotations = tool.annotations || {};
  if (annotations.destructiveHint === true || annotations.readOnlyHint === false) return true;
  if (annotations.destructiveHint === false || annotations.readOnlyHint === true) return false;
  return /\b(write|create|update|delete|remove|move|copy|save|send|post|purchase|commit|edit|append|replace|upload|install|execute)\b|写入|创建|更新|删除|移除|发送|修改|安装|提交/.test(`${tool.name} ${tool.description || ''}`.toLowerCase());
}

function button(label, className = 'workflow-button secondary') {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.textContent = label;
  return element;
}

function jsonText(value) {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

/**
 * 在 MCP 工具详情中追加批量运行面板。
 * 保存批次、运行与重跑均走 /api/tool-batches，结果由服务器持久化并导出。
 */
export function renderToolBatch(container, tool) {
  const schema = tool.inputSchema || {};
  const properties = schema.properties && isRecord(schema.properties) ? schema.properties : {};
  const required = new Set(schema.required || []);
  const fields = Object.entries(properties);
  const section = document.createElement('section');
  section.className = 'tool-batch';
  const toggle = button('▦ 批量运行', 'workflow-button secondary tool-batch-toggle');
  toggle.setAttribute('aria-expanded', 'false');
  const panel = document.createElement('div');
  panel.className = 'tool-batch-panel hidden';
  const intro = document.createElement('div');
  intro.className = 'tool-batch-intro';
  intro.innerHTML = '<div><div class="section-kicker">批量处理</div><h4>用参数表运行同一个工具</h4><p>导入内容只会生成预览；检查映射并确认后才会调用 MCP 工具。</p></div>';
  const importRow = document.createElement('div');
  importRow.className = 'tool-batch-import-row';
  const fileLabel = document.createElement('label');
  fileLabel.className = 'workflow-button secondary tool-batch-file-label';
  fileLabel.textContent = '导入 CSV';
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.csv,.tsv,text/csv,text/tab-separated-values';
  fileInput.setAttribute('aria-label', '导入 CSV 或 TSV 参数表');
  fileLabel.append(fileInput);
  const clearButton = button('清空');
  importRow.append(fileLabel, clearButton);
  const pasteLabel = document.createElement('label');
  pasteLabel.className = 'tool-batch-paste-label';
  pasteLabel.innerHTML = '<span>粘贴 CSV 或制表符分隔内容（第一行为列名）</span>';
  const paste = document.createElement('textarea');
  paste.className = 'tool-batch-paste';
  paste.rows = 5;
  paste.placeholder = fields.map(([name]) => name).join(',') || '列名1,列名2';
  paste.spellcheck = false;
  pasteLabel.append(paste);
  const message = document.createElement('div');
  message.className = 'tool-batch-message hidden';
  message.setAttribute('role', 'status');
  const mappingSection = document.createElement('section');
  mappingSection.className = 'tool-batch-mapping hidden';
  const mappingTitle = document.createElement('div');
  mappingTitle.className = 'tool-batch-section-heading';
  mappingTitle.innerHTML = '<span>列映射与默认值</span><small>可将任意导入列映射到工具参数</small>';
  const mappingRows = document.createElement('div');
  mappingRows.className = 'tool-batch-mapping-rows';
  const previewSection = document.createElement('section');
  previewSection.className = 'tool-batch-preview hidden';
  const previewHeading = document.createElement('div');
  previewHeading.className = 'tool-batch-section-heading';
  previewHeading.innerHTML = '<span>执行预览</span><small></small>';
  const previewTable = document.createElement('div');
  previewTable.className = 'tool-batch-preview-table';
  previewSection.append(previewHeading, previewTable);
  const actions = document.createElement('div');
  actions.className = 'tool-batch-actions';
  const createButton = button('保存批次并查看确认', 'workflow-button');
  createButton.disabled = true;
  actions.append(createButton);
  const confirmBox = document.createElement('div');
  confirmBox.className = 'tool-batch-confirm hidden';
  const confirmSummary = document.createElement('p');
  const sideEffectLabel = document.createElement('label');
  sideEffectLabel.className = 'tool-batch-side-effect hidden';
  const sideEffectCheck = document.createElement('input');
  sideEffectCheck.type = 'checkbox';
  sideEffectLabel.append(sideEffectCheck, document.createTextNode('我已确认该工具可能产生副作用，允许逐行执行以上参数。'));
  const confirmActions = document.createElement('div');
  confirmActions.className = 'tool-batch-actions';
  const cancelConfirm = button('返回修改');
  const confirmRun = button('确认并执行', 'workflow-button');
  confirmActions.append(cancelConfirm, confirmRun);
  confirmBox.append(confirmSummary, sideEffectLabel, confirmActions);
  const resultSection = document.createElement('section');
  resultSection.className = 'tool-batch-results hidden';
  const resultHeading = document.createElement('div');
  resultHeading.className = 'tool-batch-section-heading';
  resultHeading.innerHTML = '<span>逐行执行结果</span><small></small>';
  const resultActions = document.createElement('div');
  resultActions.className = 'tool-batch-result-actions';
  const rerunSideEffectLabel = document.createElement('label');
  rerunSideEffectLabel.className = 'tool-batch-side-effect tool-batch-rerun-confirm hidden';
  const rerunSideEffectCheck = document.createElement('input');
  rerunSideEffectCheck.type = 'checkbox';
  rerunSideEffectLabel.append(rerunSideEffectCheck, document.createTextNode('确认所选失败行重跑时可能产生副作用'));
  const rerunButton = button('重跑所选失败行');
  rerunButton.disabled = true;
  const download = document.createElement('a');
  download.className = 'workflow-button secondary tool-batch-download';
  download.textContent = '下载完整 CSV';
  download.hidden = true;
  resultActions.append(rerunSideEffectLabel, rerunButton, download);
  const rowsContainer = document.createElement('div');
  rowsContainer.className = 'tool-batch-result-rows';
  resultSection.append(resultHeading, resultActions, rowsContainer);
  panel.append(intro, importRow, pasteLabel, message, mappingSection, previewSection, actions, confirmBox, resultSection);
  section.append(toggle, panel);
  container.append(section);

  let parsed = null;
  let batch = null;
  let rowArguments = [];
  let busy = false;
  let sideEffect = needsSideEffectConfirmation(tool);
  const callBatchPath = '/api/tool-batches';
  const setMessage = (value, isError = false) => {
    message.textContent = value;
    message.classList.toggle('hidden', !value);
    message.classList.toggle('error', isError);
  };

  function drawMappings() {
    mappingRows.replaceChildren();
    if (!parsed) return;
    fields.forEach(([name, fieldSchema]) => {
      const row = document.createElement('div');
      row.className = 'tool-batch-mapping-row';
      const title = document.createElement('label');
      title.textContent = name;
      const controls = document.createElement('div');
      controls.className = 'tool-batch-mapping-controls';
      const select = document.createElement('select');
      select.className = 'workflow-select';
      select.dataset.parameter = name;
      select.append(new Option('使用默认值', ''));
      parsed.headers.forEach((header, index) => select.append(new Option(`${header}（第 ${index + 1} 列）`, String(index))));
      const sameName = parsed.headers.findIndex((header) => header.toLowerCase() === name.toLowerCase());
      if (sameName >= 0) select.value = String(sameName);
      const defaultInput = fieldType(fieldSchema) === 'boolean' ? document.createElement('select') : document.createElement('input');
      defaultInput.className = 'workflow-select tool-batch-default';
      defaultInput.dataset.defaultFor = name;
      defaultInput.setAttribute('aria-label', `${name} 默认值`);
      if (defaultInput.tagName === 'SELECT') {
        defaultInput.append(new Option('不设置默认值', ''), new Option('是', 'true'), new Option('否', 'false'));
        if (fieldSchema.default !== undefined) defaultInput.value = String(fieldSchema.default);
      } else {
        defaultInput.type = fieldType(fieldSchema) === 'number' || fieldType(fieldSchema) === 'integer' ? 'number' : 'text';
        defaultInput.placeholder = fieldSchema.default !== undefined ? `默认：${text(fieldSchema.default)}` : '默认值（可留空）';
        if (fieldSchema.default !== undefined) defaultInput.value = typeof fieldSchema.default === 'object' ? JSON.stringify(fieldSchema.default) : String(fieldSchema.default);
        if (fieldSchema.enum) defaultInput.placeholder = `可选：${fieldSchema.enum.join(' / ')}`;
      }
      if (required.has(name)) title.append(document.createTextNode(' *'));
      controls.append(select, defaultInput);
      row.append(title, controls);
      mappingRows.append(row);
    });
    mappingSection.append(mappingTitle, mappingRows);
    mappingSection.classList.remove('hidden');
  }

  function buildRows() {
    if (!parsed) return [];
    const mappings = Object.fromEntries([...mappingRows.querySelectorAll('[data-parameter]')].map((input) => [input.dataset.parameter, input.value]));
    const defaults = Object.fromEntries([...mappingRows.querySelectorAll('[data-default-for]')].map((input) => [input.dataset.defaultFor, input.value]));
    return parsed.rows.map((sourceRow, rowIndex) => {
      const args = Object.create(null);
      for (const [name, fieldSchema] of fields) {
        const sourceColumn = mappings[name];
        const sourceValue = sourceColumn === '' ? '' : sourceRow[Number(sourceColumn)] ?? '';
        const defaultValue = defaults[name];
        const selected = sourceValue.trim() !== '' ? sourceValue : defaultValue;
        try {
          const converted = convertValue(selected ?? '', fieldSchema, name, rowIndex + 2);
          if (converted !== undefined) args[name] = converted;
        } catch (error) {
          throw error;
        }
        if (required.has(name) && args[name] === undefined) throw new Error(`第 ${rowIndex + 2} 行缺少必填参数「${name}」。`);
      }
      return args;
    });
  }

  function drawPreview() {
    try {
      rowArguments = buildRows();
      previewSection.classList.toggle('hidden', !rowArguments.length);
      previewHeading.querySelector('small').textContent = `${rowArguments.length} 行待处理`;
      previewTable.replaceChildren();
      rowArguments.slice(0, 20).forEach((args, index) => {
        const item = document.createElement('article');
        item.className = 'tool-batch-preview-row';
        const label = document.createElement('strong');
        label.textContent = `第 ${index + 1} 行`;
        const code = document.createElement('pre');
        code.textContent = JSON.stringify(args, null, 2);
        item.append(label, code);
        previewTable.append(item);
      });
      if (rowArguments.length > 20) {
        const note = document.createElement('p');
        note.className = 'tool-batch-muted';
        note.textContent = `另有 ${rowArguments.length - 20} 行，执行时会包含全部数据。`;
        previewTable.append(note);
      }
      createButton.disabled = busy || !rowArguments.length;
      setMessage('');
    } catch (error) {
      rowArguments = [];
      previewSection.classList.add('hidden');
      createButton.disabled = true;
      setMessage(error instanceof Error ? error.message : '请检查列映射和参数值。', true);
    }
  }

  function drawResults() {
    if (!batch) return;
    resultSection.classList.remove('hidden');
    rowsContainer.replaceChildren();
    const rows = Array.isArray(batch.rows) ? batch.rows : [];
    const failed = rows.filter((row) => row.status === 'failed');
    const done = rows.filter((row) => row.status === 'success' || row.status === 'failed').length;
    resultHeading.querySelector('small').textContent = `${done}/${rows.length} 行已执行 · ${rows.filter((row) => row.status === 'success').length} 成功 · ${failed.length} 失败`;
    rerunSideEffectLabel.classList.toggle('hidden', !sideEffect);
    rerunButton.disabled = busy || failed.length === 0 || !rowsContainer.querySelectorAll('[data-rerun-index]:checked').length || (sideEffect && !rerunSideEffectCheck.checked);
    download.hidden = false;
    download.href = `${callBatchPath}/${encodeURIComponent(batch.id)}/export.csv`;
    rows.forEach((row) => {
      const article = document.createElement('article');
      article.className = `tool-batch-result-row ${row.status}`;
      const top = document.createElement('div');
      top.className = 'tool-batch-result-row-top';
      const title = document.createElement('strong');
      title.textContent = `第 ${row.index + 1} 行`;
      const status = document.createElement('span');
      status.className = `tool-batch-status ${row.status}`;
      status.textContent = row.status === 'success' ? '成功' : row.status === 'failed' ? '失败' : '等待执行';
      top.append(title, status);
      if (row.status === 'failed') {
        const label = document.createElement('label');
        label.className = 'tool-batch-rerun-select';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.rerunIndex = String(row.index);
        checkbox.addEventListener('change', () => { rerunButton.disabled = busy || !rowsContainer.querySelectorAll('[data-rerun-index]:checked').length || (sideEffect && !rerunSideEffectCheck.checked); });
        label.append(checkbox, document.createTextNode('选择重跑'));
        top.append(label);
        const editLabel = document.createElement('label');
        editLabel.className = 'tool-batch-edit-label';
        editLabel.textContent = '参数（可修改）';
        const editor = document.createElement('textarea');
        editor.className = 'tool-batch-row-editor';
        editor.rows = 4;
        editor.dataset.editIndex = String(row.index);
        editor.value = JSON.stringify(row.arguments || {}, null, 2);
        editLabel.append(editor);
        article.append(editLabel);
      }
      article.prepend(top);
      if (row.status !== 'failed') {
        const args = document.createElement('pre');
        args.className = 'tool-batch-result-arguments';
        args.textContent = `参数：${JSON.stringify(row.arguments || {}, null, 2)}`;
        article.append(args);
      }
      if (row.textResult) {
        const output = document.createElement('pre');
        output.className = 'tool-batch-result-output';
        output.textContent = row.textResult;
        article.append(output);
      }
      if (row.error) {
        const error = document.createElement('p');
        error.className = 'tool-batch-row-error';
        error.textContent = row.error;
        article.append(error);
      }
      if (row.result && !row.textResult) {
        const output = document.createElement('pre');
        output.className = 'tool-batch-result-output';
        output.textContent = jsonText(row.result);
        article.append(output);
      }
      rowsContainer.append(article);
    });
    rerunButton.disabled = busy || !rowsContainer.querySelectorAll('[data-rerun-index]:checked').length || (sideEffect && !rerunSideEffectCheck.checked);
  }

  async function run(indices, updates = [], sideEffectConfirmed = false) {
    if (!batch || busy) return;
    busy = true;
    rerunButton.disabled = true;
    confirmRun.disabled = true;
    try {
      const payload = await api(`${callBatchPath}/${encodeURIComponent(batch.id)}/run`, {
        method: 'POST',
        body: JSON.stringify({ ...(indices ? { indices } : {}), ...(updates.length ? { updates } : {}), confirmed: true, sideEffectConfirmed }),
      });
      batch = payload.batch;
      drawResults();
      setMessage(indices ? `已重跑所选 ${indices.length} 行。` : `已完成 ${batch.rows.length} 行批量调用。`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '批量调用失败。', true);
      try { const payload = await api(`${callBatchPath}/${encodeURIComponent(batch.id)}`); batch = payload.batch; drawResults(); } catch { /* Keep the last visible rows. */ }
    } finally {
      busy = false;
      confirmRun.disabled = false;
      if (indices && sideEffect) rerunSideEffectCheck.checked = false;
      drawResults();
    }
  }

  toggle.addEventListener('click', () => {
    const open = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !open);
    toggle.setAttribute('aria-expanded', String(open));
  });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try { paste.value = await file.text(); paste.dispatchEvent(new Event('input')); }
    catch { setMessage('无法读取所选文件。', true); }
  });
  paste.addEventListener('input', () => {
    mappingSection.classList.add('hidden');
    previewSection.classList.add('hidden');
    confirmBox.classList.add('hidden');
    resultSection.classList.add('hidden');
    batch = null;
    download.hidden = true;
    if (!paste.value.trim()) { createButton.disabled = true; setMessage(''); return; }
    try {
      parsed = parseDelimited(paste.value);
      drawMappings();
      drawPreview();
      setMessage(`已读取 ${parsed.rows.length} 行，请检查参数映射和执行预览。`);
    } catch (error) {
      parsed = null;
      createButton.disabled = true;
      setMessage(error instanceof Error ? error.message : '无法解析参数表。', true);
    }
  });
  const mappingChanged = () => {
    if (batch) {
      batch = null;
      confirmBox.classList.add('hidden');
      resultSection.classList.add('hidden');
      download.hidden = true;
      sideEffect = needsSideEffectConfirmation(tool);
    }
    drawPreview();
  };
  mappingRows.addEventListener('input', mappingChanged);
  mappingRows.addEventListener('change', mappingChanged);
  clearButton.addEventListener('click', () => {
    paste.value = '';
    fileInput.value = '';
    paste.dispatchEvent(new Event('input'));
  });
  createButton.addEventListener('click', async () => {
    try {
      rowArguments = buildRows();
      if (!rowArguments.length) throw new Error('没有可执行的参数行。');
      createButton.disabled = true;
      busy = true;
      const payload = await api(callBatchPath, {
        method: 'POST',
        body: JSON.stringify({ serverId: tool.serverId, tool: tool.name, rows: rowArguments.map((args) => ({ arguments: args })) }),
      });
      batch = payload.batch;
      sideEffect ||= batch.confirmationRequired === true;
      resultSection.classList.add('hidden');
      confirmBox.classList.remove('hidden');
      const server = tool.server || batch.serverName || tool.serverId;
      confirmSummary.textContent = `即将调用工具「${tool.name}」，目标服务器「${server}」，共 ${rowArguments.length} 行。确认后会逐行执行；失败行可单独重跑。`;
      sideEffectLabel.classList.toggle('hidden', !sideEffect);
      sideEffectCheck.checked = false;
      confirmRun.disabled = sideEffect;
      setMessage('批次已保存。导入数据不会自动执行，请核对以上摘要后再确认。');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '无法保存批次。', true);
    } finally {
      busy = false;
      createButton.disabled = false;
    }
  });
  sideEffectCheck.addEventListener('change', () => { confirmRun.disabled = sideEffect && !sideEffectCheck.checked; });
  rerunSideEffectCheck.addEventListener('change', () => { rerunButton.disabled = busy || !rowsContainer.querySelectorAll('[data-rerun-index]:checked').length || (sideEffect && !rerunSideEffectCheck.checked); });
  cancelConfirm.addEventListener('click', () => { confirmBox.classList.add('hidden'); });
  confirmRun.addEventListener('click', () => {
    if (sideEffect && !sideEffectCheck.checked) return;
    confirmBox.classList.add('hidden');
    void run(undefined, [], sideEffectCheck.checked);
  });
  rerunButton.addEventListener('click', () => {
    const indices = [...rowsContainer.querySelectorAll('[data-rerun-index]:checked')].map((input) => Number(input.dataset.rerunIndex));
    if (!indices.length) return;
    try {
      const updates = indices.map((index) => {
        const editor = rowsContainer.querySelector(`[data-edit-index="${index}"]`);
        const argumentsValue = JSON.parse(editor?.value || '{}');
        if (!isRecord(argumentsValue)) throw new Error(`第 ${index + 1} 行参数必须是 JSON 对象。`);
        return { index, arguments: argumentsValue };
      });
      void run(indices, updates, rerunSideEffectCheck.checked);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '请检查失败行的参数。', true);
    }
  });

  return section;
}

export { parseDelimited as parseToolBatchTable };
