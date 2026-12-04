# MCP resource reader example

This local stdio MCP server exposes a Markdown guide, a parameterized JSON profile, and a tiny GIF image. It has no external service or API key requirements.

Start the app from the repository root with `npm run dev`, then connect the example server in Explorer:

| Field | Value |
| --- | --- |
| Name | Resource reader example |
| Command | `node` |
| Arguments | `examples/resource-reader/server.mjs` |
| Working directory | The repository root |

Open **Resources** and choose **Resource Reader guide** to read the Markdown document. The **Person profile** template asks for a name and returns JSON from a concrete resource URI such as `example://resource-reader/people/Ada`.

Run `node scripts/smoke-resource-reader.mjs` to exercise the app, both resources, and the browser download action with the included server.
