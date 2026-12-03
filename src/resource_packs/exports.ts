export type ReadingPackSection = {
  uri: string;
  title: string;
  serverName: string;
  mimeType: string;
  text: string;
};

export type ReadingPack = {
  id: string;
  title: string;
  sections: ReadingPackSection[];
};

export function renderReadingPackHtml(pack: ReadingPack): string {
  const contents = pack.sections.map((section, index) =>
    `<li><a href="#section-${index + 1}">${escapeHtml(section.title)}</a></li>`,
  ).join("\n");
  const sections = pack.sections.map((section, index) => `
      <article id="section-${index + 1}">
        <h2>${escapeHtml(section.title)}</h2>
        <p class="reference">From <strong>${escapeHtml(section.serverName)}</strong> · <code>${escapeHtml(section.uri)}</code> <span>${escapeHtml(section.mimeType)}</span></p>
        <pre>${escapeHtml(section.text)}</pre>
      </article>`).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(pack.title)}</title>
  <style>
    :root { color-scheme: light; font: 16px/1.65 system-ui, sans-serif; color: #202820; background: #f4f5ef; }
    body { max-width: 920px; margin: 0 auto; padding: 3rem 1.25rem 6rem; }
    header, nav, article { background: #fff; border: 1px solid #dce2d9; border-radius: 12px; padding: 1.5rem 2rem; margin: 1.25rem 0; }
    h1 { margin: 0; font-size: clamp(2rem, 5vw, 3rem); line-height: 1.15; }
    h2 { margin: 0 0 0.5rem; font-size: 1.55rem; }
    nav h2 { font-size: 1rem; text-transform: uppercase; letter-spacing: .08em; }
    nav ol { margin-bottom: 0; padding-left: 1.25rem; }
    a { color: #276246; }
    .reference { color: #536358; font-size: .88rem; overflow-wrap: anywhere; }
    .reference code { font-size: .82rem; }
    .reference span { margin-left: .45rem; color: #78867a; }
    pre { margin: 1.25rem 0 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 0.96rem/1.65 ui-monospace, SFMono-Regular, Menlo, monospace; }
    @media print { :root { background: #fff; } body { max-width: none; padding: 0; } header, nav, article { break-inside: avoid; border-color: #bbb; } }
  </style>
</head>
<body>
  <header><p>OFFLINE READING PACK</p><h1>${escapeHtml(pack.title)}</h1><p>${pack.sections.length} sections · Saved from connected MCP resources</p></header>
  <nav aria-label="Contents"><h2>Contents</h2><ol>
${contents}
  </ol></nav>
${sections}
</body>
</html>
`;
}

export function renderReadingPackMarkdown(pack: ReadingPack): string {
  const contents = pack.sections.map((section, index) =>
    `- [${escapeMarkdownLabel(section.title)}](#section-${index + 1})`,
  ).join("\n");
  const sections = pack.sections.map((section, index) => `
<a id="section-${index + 1}"></a>

## ${section.title}

_From ${inlineCode(section.serverName)} · ${inlineCode(section.uri)} · ${inlineCode(section.mimeType)}_

${section.text}
`).join("\n---\n");
  return `# ${pack.title}

## Contents

${contents}

---
${sections}`;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

function escapeMarkdownLabel(value: string): string {
  return value.replace(/[\\[\]]/g, "\\$&").replace(/\r?\n/g, " ");
}

function inlineCode(value: string): string {
  const longestRun = Math.max(0, ...[...value.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longestRun + 1);
  return `${fence}${value}${fence}`;
}
