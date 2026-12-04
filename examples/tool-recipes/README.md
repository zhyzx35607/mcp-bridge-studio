# Text-file recipe example

`server.mjs` is a local stdio MCP server with three tools. A recipe can read a UTF-8 file, pass its text to `transform_text`, then pass the transformed value to `write_text_file`.

Connect it from the application with `node` as the command, `examples/tool-recipes/server.mjs` as its argument, and the repository root as its working directory. The source and output paths are supplied as recipe inputs.

Run the end-to-end check with `node scripts/smoke-tool-recipes.mjs`. It starts the application, connects the server through stdio MCP transport, runs each recipe step, and checks the output file.
