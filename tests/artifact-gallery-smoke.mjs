import assert from "node:assert/strict";
import { ArtifactStore } from "../src/artifact_gallery/store.ts";

const store = new ArtifactStore();
const bytes = Buffer.from([0, 1, 2, 255]);
const images = store.capture("make_image", {
  content: [
    { type: "text", text: "Image pair" },
    { type: "image", mimeType: "image/png", data: bytes.toString("base64"), _meta: { filename: "../../Copper dawn.png" } },
    { type: "image", mimeType: "image/svg+xml", data: Buffer.from("<svg />").toString("base64") },
    { type: "image", mimeType: "__proto__", data: bytes.toString("base64") },
    { type: "image", mimeType: "image/jpeg", data: "invalid" },
  ],
});

assert.equal(images.length, 1, "capture accepts valid images with supported MIME types");
assert.equal(images[0].contentIndex, 1, "the descriptor retains its source content position");
assert.equal(images[0].name, "copper-dawn.png", "source filenames are reduced to safe MIME-matched filenames");
assert.equal(Buffer.compare(store.get(images[0].id).bytes, bytes), 0, "stored bytes preserve the original image");
assert.deepEqual(store.list().map(({ id }) => id), [images[0].id], "session listing omits image bytes");

const second = store.capture("make_image", { content: [{ type: "image", mimeType: "image/png", data: bytes.toString("base64") }] });
assert.notEqual(second[0].callId, images[0].callId, "each tool call has separate provenance");
assert.equal(store.list().length, 2, "the session keeps artifacts from multiple calls");
console.log("Artifact gallery capture smoke passed.");
