import assert from "node:assert/strict";
import { renderReadingPackHtml, renderReadingPackMarkdown } from "../src/resource_packs/exports.ts";

const pack = {
  id: "order-check",
  title: 'Notes <& "guide">',
  sections: [
    { uri: "notes://z-first", title: "Third section", serverName: "Local <Notes>", mimeType: "text/plain", text: "last in source" },
    { uri: "notes://a-second", title: "First section", serverName: "Local Notes", mimeType: "text/markdown", text: "<script>alert(1)</script> & \"quotes\"" },
  ],
};

const html = renderReadingPackHtml(pack);
assert.ok(html.indexOf('id="section-1"') < html.indexOf('id="section-2"'), "HTML sections follow the saved order");
assert.match(html, /href="#section-1">Third section<\/a>/, "HTML contents link to the first section");
assert.match(html, /href="#section-2">First section<\/a>/, "HTML contents link to the second section");
assert.ok(html.indexOf("last in source") < html.indexOf("&lt;script&gt;alert(1)&lt;\/script&gt; &amp; &quot;quotes&quot;"), "HTML preserves order and escapes document text");
assert.match(html, /Local &lt;Notes&gt;/, "HTML escapes server references");

const markdown = renderReadingPackMarkdown(pack);
assert.ok(markdown.indexOf("## Third section") < markdown.indexOf("## First section"), "Markdown sections follow the saved order");
assert.match(markdown, /- \[Third section\]\(#section-1\)/, "Markdown contents link to the first section");
assert.match(markdown, /- \[First section\]\(#section-2\)/, "Markdown contents link to the second section");
assert.match(markdown, /<a id="section-1"><\/a>/, "Markdown exports include the linked section anchor");
assert.match(markdown, /notes:\/\/z-first/, "Markdown includes the MCP resource URI");

console.log("Resource pack export checks passed: saved order, escaped HTML, server/resource references, and internal links.");
