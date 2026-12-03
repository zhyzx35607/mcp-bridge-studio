# Local MCP image tool

This stdio server returns two small, original PNG artworks from `create_image_pair`. It needs no API key or network access.

From the repository root, install dependencies and start the app:

```sh
npm install
npm run dev
```

In the browser, choose **Try example server**, replace the command arguments with the image server, and connect:

- Command: `node`
- Arguments: `examples/image-tools/server.mjs`
- Working directory: the repository root

Choose `create_image_pair` and run it. The output includes text and two images; open **Gallery** to compare them, zoom in, and download the original PNGs. You can also start the app with `npm run dev -- --help` and use any saved stdio profile configured with the same command and working directory.
