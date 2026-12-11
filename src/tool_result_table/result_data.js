/** @typedef {Record<string, unknown>} TableRow */
/** @typedef {{ path: string, rows: TableRow[] }} TableCandidate */
/** @typedef {{ key: string, label: string }} TableColumn */

/** @param {unknown} value @returns {value is TableRow} */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param {unknown} value @returns {value is TableRow[]} */
function isObjectArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every(isRecord);
}

/** @param {string} path @param {string} key */
function propertyPath(path, key) {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

/** @param {unknown} value @param {string} path @param {TableCandidate[]} candidates */
function visit(value, path, candidates) {
  if (Array.isArray(value)) {
    if (isObjectArray(value)) candidates.push({ path, rows: value });
    value.forEach((item, index) => visit(item, `${path}[${index}]`, candidates));
    return;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) visit(child, propertyPath(path, key), candidates);
  }
}

/** @param {string} text @param {string} path @param {TableCandidate[]} candidates */
function visitJsonText(text, path, candidates) {
  const source = text.trim();
  if (!source.startsWith("{") && !source.startsWith("[")) return;
  try {
    visit(JSON.parse(source), path, candidates);
  } catch {
    // Text blocks often contain prose; only parse valid JSON as table data.
  }
}

/**
 * Find selectable arrays of objects in an MCP result or directly returned JSON.
 * @param {unknown} result
 * @returns {TableCandidate[]}
 */
export function extractTableCandidates(result) {
  const candidates = [];
  if (typeof result === "string") {
    visitJsonText(result, "$", candidates);
  } else if (isRecord(result) && ("structuredContent" in result || Array.isArray(result.content))) {
    if (result.structuredContent !== undefined) {
      if (typeof result.structuredContent === "string") {
        visitJsonText(result.structuredContent, "structuredContent", candidates);
      } else {
        visit(result.structuredContent, "structuredContent", candidates);
      }
    }
    if (Array.isArray(result.content)) {
      for (const [index, item] of result.content.entries()) {
        if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
          visitJsonText(item.text, `content[${index}].text`, candidates);
        }
      }
    }
  } else {
    visit(result, "$", candidates);
  }
  return candidates;
}

/**
 * Return the ordered union of keys so later rows can add previously unseen columns.
 * @param {readonly TableRow[]} rows
 * @returns {TableColumn[]}
 */
export function getTableColumns(rows) {
  const keys = new Set();
  for (const row of rows) {
    for (const key of Object.keys(row)) keys.add(key);
  }
  return [...keys].map((key) => ({ key, label: key }));
}

/** Convert a value for display; objects remain readable and can be expanded by the UI. @param {unknown} value */
export function formatTableValue(value) {
  if (value === undefined) return "";
  if (value === null) return "null";
  if (typeof value === "object") return JSON.stringify(value, null, 2) ?? String(value);
  return String(value);
}

/** @param {unknown} value */
function csvValue(value) {
  if (value === undefined) return "";
  if (typeof value === "object" && value !== null) return JSON.stringify(value) ?? "";
  return String(value);
}

/** @param {string} value */
function quoteCsv(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

/**
 * Build Excel-friendly UTF-8 CSV for exactly the supplied rows and visible columns.
 * @param {readonly TableRow[]} rows
 * @param {readonly TableColumn[]} columns
 * @returns {string}
 */
export function buildTableCsv(rows, columns) {
  const lines = [
    columns.map((column) => quoteCsv(column.label)).join(","),
    ...rows.map((row) => columns.map((column) => quoteCsv(csvValue(row[column.key]))).join(",")),
  ];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
