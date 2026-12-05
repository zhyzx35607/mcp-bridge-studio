# MCP resource reader example

This local stdio MCP server exposes a Markdown guide, a parameterized JSON profile, a tiny GIF image, and a binary file on a second resource-list page. It has no external service or API key requirements.

From the repository root, start Studio:

```sh
npm run dev
```

Open <http://127.0.0.1:3000> and connect the example server in Explorer. Studio starts the stdio server as a child process when you select **Connect**:

| Field | Value |
| --- | --- |
| Name | Resource reader example |
| Command | `node` |
| Arguments | `examples/resource-reader/server.mjs` |
| Working directory | The repository root |

Open **Resources** and choose **Resource Reader guide** to read the Markdown document. Choose **Tiny GIF** to preview the image. The **Person profile** template asks for a name and returns JSON from a concrete resource URI such as `example://resource-reader/people/Ada`. The second page includes a binary archive to exercise downloads.

To check the empty-resource state, connect `node` with arguments `examples/resource-reader/server.mjs --empty`. The server returns empty resource and template catalogs.

Run `node scripts/smoke-resource-reader.mjs` to exercise the app, listed resources, and browser download action with the included server.
