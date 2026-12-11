import {
  buildTableCsv,
  extractTableCandidates,
  formatTableValue,
  getTableColumns,
} from './result_data.js';

function element(tagName, className, text) {
  const node = document.createElement(tagName);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function isNumeric(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string' || value.trim() === '') return false;
  return Number.isFinite(Number(value));
}

function compareValues(left, right) {
  if (left == null && right == null) return 0;
  if (left == null) return -1;
  if (right == null) return 1;
  if (isNumeric(left) && isNumeric(right)) return Number(left) - Number(right);
  return formatTableValue(left).localeCompare(formatTableValue(right), 'zh-CN', { numeric: true, sensitivity: 'base' });
}

function valueCell(value) {
  const cell = element('td', 'tool-result-table-cell');
  if (value !== null && typeof value === 'object') {
    const details = element('details', 'tool-result-table-nested');
    const size = Array.isArray(value) ? `${value.length} 项` : `${Object.keys(value).length} 个字段`;
    details.append(element('summary', '', `${Array.isArray(value) ? '数组' : '对象'} · ${size}`));
    details.append(element('pre', '', formatTableValue(value)));
    cell.append(details);
  } else {
    cell.textContent = formatTableValue(value);
  }
  return cell;
}

/** Build the table controls for an existing MCP result, or return null if it has no object arrays. */
export function createToolResultTable(result) {
  const candidates = extractTableCandidates(result);
  if (!candidates.length) return null;

  const view = element('section', 'tool-result-table-view hidden');
  view.setAttribute('aria-label', '工具结果表格');

  const toolbar = element('div', 'tool-result-table-toolbar');
  const arrayLabel = element('label', 'tool-result-table-field', '选择数据数组');
  const arraySelect = element('select', 'tool-catalog-control');
  arraySelect.id = 'tool-result-table-array';
  candidates.forEach((candidate, index) => {
    const option = element('option', '', `${candidate.path}（${candidate.rows.length} 行）`);
    option.value = String(index);
    arraySelect.append(option);
  });
  arrayLabel.append(arraySelect);

  const filterLabel = element('label', 'tool-result-table-field', '关键词筛选');
  const filterInput = element('input', 'tool-catalog-control');
  filterInput.id = 'tool-result-table-filter';
  filterInput.type = 'search';
  filterInput.placeholder = '搜索当前数组中的内容';
  filterInput.setAttribute('aria-label', '关键词筛选');
  filterLabel.append(filterInput);

  const columnDetails = element('details', 'tool-result-table-columns');
  const columnSummary = element('summary', '', '显示列');
  const columnOptions = element('div', 'tool-result-table-column-options');
  columnDetails.append(columnSummary, columnOptions);

  const download = element('button', 'workflow-button', '下载 CSV');
  download.type = 'button';
  download.id = 'tool-result-table-download';
  toolbar.append(arrayLabel, filterLabel, columnDetails, download);

  const count = element('p', 'tool-result-table-count');
  count.setAttribute('aria-live', 'polite');
  const empty = element('p', 'tool-result-table-empty hidden', '没有符合筛选条件的行。');
  const gridWrap = element('div', 'tool-result-table-grid-wrap');
  const grid = element('table', 'tool-result-table-grid');
  const head = element('thead');
  const body = element('tbody');
  grid.append(head, body);
  gridWrap.append(grid);
  view.append(toolbar, count, empty, gridWrap);

  let currentCandidateIndex = 0;
  let columns = getTableColumns(candidates[0].rows);
  let visibleColumns = new Set(columns.map(({ key }) => key));
  let sort = { key: null, direction: 1 };

  function currentRows() {
    const candidate = candidates[currentCandidateIndex];
    const query = filterInput.value.trim().toLocaleLowerCase('zh-CN');
    const filtered = candidate.rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => !query || Object.values(row)
        .some((value) => formatTableValue(value).toLocaleLowerCase('zh-CN').includes(query)));
    if (sort.key === null) return filtered;
    return filtered.sort((left, right) => {
      const result = compareValues(left.row[sort.key], right.row[sort.key]) * sort.direction;
      return result || left.index - right.index;
    });
  }

  function renderColumns() {
    columnOptions.replaceChildren();
    columns.forEach(({ key, label }) => {
      const optionLabel = element('label', 'tool-result-table-column-option');
      const checkbox = element('input', 'tool-result-table-column');
      checkbox.type = 'checkbox';
      checkbox.checked = visibleColumns.has(key);
      checkbox.setAttribute('aria-label', label);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) visibleColumns.add(key);
        else visibleColumns.delete(key);
        renderRows();
      });
      optionLabel.append(checkbox, document.createTextNode(label));
      columnOptions.append(optionLabel);
    });
  }

  function renderRows() {
    const activeColumns = columns.filter(({ key }) => visibleColumns.has(key));
    const headerRow = element('tr');
    activeColumns.forEach(({ key, label }) => {
      const heading = element('th', '', undefined);
      heading.scope = 'col';
      const button = element('button', 'tool-result-table-sort', label);
      button.type = 'button';
      button.setAttribute('aria-label', sort.key === key
        ? `按${label}${sort.direction === 1 ? '升序' : '降序'}排列`
        : `按${label}升序排列`);
      if (sort.key === key) button.append(document.createTextNode(sort.direction === 1 ? ' ↑' : ' ↓'));
      button.addEventListener('click', () => {
        if (sort.key === key) sort.direction *= -1;
        else sort = { key, direction: 1 };
        renderRows();
      });
      heading.append(button);
      headerRow.append(heading);
    });
    head.replaceChildren(headerRow);

    const rows = currentRows();
    body.replaceChildren();
    for (const { row } of rows) {
      const tableRow = element('tr');
      activeColumns.forEach(({ key }) => tableRow.append(valueCell(row[key])));
      body.append(tableRow);
    }
    empty.classList.toggle('hidden', rows.length > 0);
    count.textContent = `显示 ${rows.length} / ${candidates[currentCandidateIndex].rows.length} 行`;
    gridWrap.classList.toggle('hidden', rows.length === 0);
  }

  arraySelect.addEventListener('change', () => {
    currentCandidateIndex = Number(arraySelect.value);
    columns = getTableColumns(candidates[currentCandidateIndex].rows);
    visibleColumns = new Set(columns.map(({ key }) => key));
    sort = { key: null, direction: 1 };
    filterInput.value = '';
    renderColumns();
    renderRows();
  });
  filterInput.addEventListener('input', renderRows);
  download.addEventListener('click', () => {
    const activeColumns = columns.filter(({ key }) => visibleColumns.has(key));
    const rows = currentRows().map(({ row }) => row);
    const csv = buildTableCsv(rows, activeColumns);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = element('a');
    link.href = url;
    link.download = '工具结果.csv';
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  renderColumns();
  renderRows();
  return view;
}
