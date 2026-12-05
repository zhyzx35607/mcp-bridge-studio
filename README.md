# MCP Connection Playground

Connect to a local stdio or Streamable HTTP MCP server, inspect its tools and resources, and try a tool from a generated argument form. Calls show the JSON-RPC request, response, and duration so you can understand what the server accepts before using it in a workflow.

## Browser walkthrough

Requires Node.js 22 or newer. After installing dependencies, start the app with one command:

```sh
npm ci
npm run playground:demo
```

Open <http://127.0.0.1:3000> and click **Try example server** to fill in the included stdio server. You can also enter these values manually:

| Field | Value |
| --- | --- |
| Name | Greeting example |
| Command | `node` |
| Arguments | `examples/connection-playground-server.mjs` |
| Working directory | The repository root |

Choose **Connect** to discover the `greet` tool and the welcome resource. Select `greet`, enter a name, choose a tone, and run it. The result panel includes the returned payload and a JSON-RPC request you can copy. Select the welcome resource and choose **Read resource** to inspect its contents. Save the connection to keep it in the local profiles list for next time.

The example server runs over stdio and needs no external service. Its `greet` tool demonstrates required strings, optional booleans, and enums; it also exposes a readable text resource.

## Connected tool catalog

Save connection profiles in Explorer, then open **Tool catalog** and connect additional saved profiles without closing the current session. The catalog combines their live tools, searches names, descriptions, input fields, and tags, and keeps favorites and recent calls in this browser. Select a tool to review required and optional inputs, example values, and copyable JSON or TypeScript calls. **Run tool** calls the selected server through the bridge; **Open in Explorer** hands that server and tool to the existing argument form and result view.

Run the focused model test and two-server browser flow with `npm run test:tool-catalog` and `npm run smoke:tool-catalog`.

## Reading packs

Connect any MCP server in Explorer, then choose **Reading packs** in the workspace navigation. Add readable text or Markdown resources to preview their actual contents, rename and reorder sections, and save the pack locally. Export it as a self-contained HTML reader or a Markdown bundle; both formats include a clickable contents list and the originating server and resource URI for each document.

The included notes library is backed by files in `examples/resource-packs/library/`. Connect it from Explorer with command `node` and argument `examples/resource-packs/server.mjs`, or run `npm run smoke:resource-packs` to exercise the complete browser workflow.

## Resource reader

In Explorer, connect an MCP server and open **Resources** to browse its listed resources and resource templates. The catalog shows each entry's name, description, and MIME type; use **Refresh** to reload the server's catalogs. Open a listed resource to read it, or choose a template and fill in its URI parameters. The reader uses the returned MIME type to display text, Markdown, JSON, and supported images. Find text within a document, copy the text or resolved resource URI, or download the original content. Other binary content is offered as a download. Recently opened resources remain available as links in the workspace.

The CLI uses the last connection profile saved by Studio in `.tmp/connection-playground-profiles.json`. Start Studio from the repository root, connect to a server, then use the workspace CLI to list or read its resources:

```sh
npm run build
PATH="$PWD/bin:$PATH" mcp-bridge resources list
mcp-bridge resources read 'example://resource-reader/people/Ada'
```

Add `--json` to either command for JSON output. `resources list` includes resources and templates, following each page advertised by the server.

To try the included resource server, start the app with `npm run dev`, then enter these values in the connection form:

| Field | Value |
| --- | --- |
| Name | Resource Reader example |
| Command | `node` |
| Arguments | `examples/resource-reader/server.mjs` |
| Working directory | The repository root |

After connecting, select the **Resource Reader guide** to open the Markdown document. The **Person profile** template accepts a name such as `Ada` and returns a JSON resource. The smoke script exercises both reads, URI copying, paginated binary downloads, empty catalogs, and the saved-profile CLI read:

```sh
node scripts/smoke-resource-reader.mjs
```

## Connect another server

For stdio servers, enter the executable, one argument per line, and an optional working directory. For Streamable HTTP servers, select **HTTP** and provide the endpoint URL. Connection profiles are local to this workspace and can be saved and reconnected from the browser.

The existing bridge mode remains available for exposing one stdio server to MCP clients over Streamable HTTP. For example, the filesystem demo is restricted to the selected directory:

```sh
npm run dev -- --demo examples/sample-files
```

Open <http://127.0.0.1:3000>. To select another directory, pass an absolute path after `--demo`:

```sh
npm run dev -- --demo /absolute/path/to/sample-files
```

The bridge's Streamable HTTP endpoint is <http://127.0.0.1:3000/mcp>. Set `PORT` to change the local app port. The server binds to `127.0.0.1` by default.

## Import an OpenAPI description

The importer turns an OpenAPI 3.x document into MCP tools, grouped by tag. Start the included Pet Store fixture in one terminal:

```sh
node examples/petstore-server.mjs
```

In another terminal, build the workspace CLI and start the bridge:

```sh
npm ci
npm run build
PATH="$PWD/bin:$PATH" mcp-bridge import-openapi examples/petstore.yaml --serve --port 7331
```

The CLI accepts a local YAML or JSON file, or an OpenAPI document URL. The Pet Store document exposes `list_pets`, `get_pet`, and `create_pet`; their generated schemas include the documented query, path, header, and JSON-body inputs. The bridge endpoint is <http://127.0.0.1:7331/mcp>.

To preview before enabling a bridge, run `npm run dev`, open **OpenAPI**, choose a local document or URL, and select **Preview operations**. Choose an operation to inspect its generated inputs, try it against the API, and review the HTTP request and response. **Enable MCP bridge** becomes available after a successful try.

You can verify the upstream fixture directly with curl:

```sh
curl 'http://127.0.0.1:7332/pets?limit=1' -H 'X-Request-Id: smoke-1'
curl 'http://127.0.0.1:7332/pets/1'
curl 'http://127.0.0.1:7332/pets' -X POST -H 'Content-Type: application/json' -d '{"name":"Rex","status":"available"}'
```

Then verify the generated MCP tools over the bridge with Streamable HTTP. The `tools/list` response should include `list_pets`; the final request invokes it with the generated `limit` argument:

```sh
curl http://127.0.0.1:7331/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl-smoke","version":"1.0"}}}'
curl http://127.0.0.1:7331/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -H 'MCP-Protocol-Version: 2025-03-26' -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
curl http://127.0.0.1:7331/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -H 'MCP-Protocol-Version: 2025-03-26' -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_pets","arguments":{"limit":1,"X-Request-Id":"smoke-2"}}}'
```

## Workflows

Open **Workflows** in the browser to save reusable sequences of MCP tools. Add steps in order, declare workflow inputs, and map arguments with JSON references such as `{ "$input": "filePath" }` or `{ "$step": "read", "path": "structuredContent.content" }`. Run the workflow to see each step's resolved arguments and result; any step can be rerun with earlier results retained. Workflows are stored in this browser's local storage and can be exported or imported as JSON. The export includes a readable step summary.

The browser runs one step at a time through `POST /api/workflows/run-step`, which resolves input and earlier-step references before forwarding the call to the connected MCP server.

## Tool recipes

Open **Recipes** in the app to create a saved sequence from tools discovered through the active connection. Add named inputs, then choose literal values, inputs, or returned fields from earlier steps. Each call shows its resolved arguments for confirmation and displays the actual request and result. Recipes can be reopened, duplicated, and exported. Copy or download the final result after a run.

The included stdio example reads a text file, adds a prefix, and writes the transformed file. Connect it with command `node`, argument `examples/tool-recipes/server.mjs`, and the repository root as its working directory. Run `node scripts/smoke-tool-recipes.mjs` to exercise the complete browser and MCP transport flow and verify the output file.

## Development checks

```sh
npm run typecheck
npm run test:tool-catalog
npm run smoke:tool-catalog
npm run test:tool-recipes
node scripts/smoke-tool-recipes.mjs
npm run test:workflow
npm run test:playground
npm run test:protocol
npm run test:resource-packs-exports
npm run smoke:resource-packs
npm run build
npm run test:openapi
```

The resource-pack export check covers section order, HTML escaping, and internal links. The browser smoke uses Playwright Chromium to connect to the file-backed notes library, arrange three resources, export both formats, and read the HTML with networking disabled. Install the browser with `PLAYWRIGHT_BROWSERS_PATH=.cache/playwright npm_config_cache=.cache/npm-cache npx playwright install chromium` when running that smoke locally. The connection-playground smoke connects to the included stdio MCP server and a real Streamable HTTP bridge, inspects a live schema and resource, invokes tools, and verifies the returned results and JSON-RPC request examples. The workflow smoke covers input and prior-result mappings; the protocol smoke covers the standalone Streamable HTTP bridge; the OpenAPI smoke parses the fixture, previews and tries requests, lists generated tools, and invokes all generated request shapes.
