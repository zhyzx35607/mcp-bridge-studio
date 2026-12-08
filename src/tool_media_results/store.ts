import { randomUUID } from "node:crypto";

export type ToolMediaType = "image" | "audio";

export type ToolMediaDescriptor = {
  id: string;
  contentIndex: number;
  type: ToolMediaType;
  mimeType: string;
  sizeBytes: number;
  name: string;
  previewUrl: string;
  downloadUrl: string;
};

export type StoredToolMedia = ToolMediaDescriptor & { bytes: Buffer };

const extensions: Record<string, string> = {
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/svg+xml": "svg",
  "image/tiff": "tif",
  "image/webp": "webp",
  "audio/aac": "aac",
  "audio/flac": "flac",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/webm": "webm",
  "audio/x-aac": "aac",
  "audio/x-caf": "caf",
  "audio/x-flac": "flac",
  "audio/x-m4a": "m4a",
  "audio/x-wav": "wav",
};

export class ToolMediaResultStore {
  private readonly entries = new Map<string, StoredToolMedia>();

  capture(toolName: string, result: unknown): ToolMediaDescriptor[] {
    if (!isRecord(result) || !Array.isArray(result.content)) return [];

    const media: ToolMediaDescriptor[] = [];
    for (const [contentIndex, block] of result.content.entries()) {
      if (!isRecord(block) || (block.type !== "image" && block.type !== "audio")) continue;
      if (typeof block.mimeType !== "string" || !isMediaMimeType(block.mimeType, block.type)) continue;
      if (typeof block.data !== "string" || !isBase64(block.data)) continue;

      const bytes = Buffer.from(block.data, "base64");
      const id = randomUUID();
      const mimeType = block.mimeType;
      const name = mediaFilename(toolName, block, mimeType, id);
      const descriptor: ToolMediaDescriptor = {
        id,
        contentIndex,
        type: block.type,
        mimeType,
        sizeBytes: bytes.length,
        name,
        previewUrl: `/api/tool-media-results/${id}/preview`,
        downloadUrl: `/api/tool-media-results/${id}/download`,
      };
      this.entries.set(id, { ...descriptor, bytes });
      media.push(descriptor);
    }
    return media;
  }

  get(id: string): StoredToolMedia | undefined {
    return this.entries.get(id);
  }
}

function isMediaMimeType(value: string, type: ToolMediaType): boolean {
  if (!/^[\x20-\x7e]+$/.test(value)) return false;
  const mimeType = value.split(";", 1)[0]!.trim().toLowerCase();
  return new RegExp(`^${type}/[a-z0-9!#$&^_.+-]+$`).test(mimeType);
}

function isBase64(value: string): boolean {
  if (!value) return false;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?$/.test(value)) return false;
  const unpadded = value.replace(/=+$/, "");
  return Buffer.from(value, "base64").toString("base64").replace(/=+$/, "") === unpadded;
}

function mediaFilename(toolName: string, block: Record<string, unknown>, mimeType: string, id: string): string {
  const sourceName = isRecord(block._meta) && typeof block._meta.filename === "string" ? block._meta.filename : undefined;
  const baseMimeType = mimeType.split(";", 1)[0]!.trim().toLowerCase();
  const extension = extensions[baseMimeType] ?? baseMimeType.split("/")[1]!.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const sourceStem = safeName((sourceName ?? toolName).split(/[\\/]/).pop()!.replace(/\.[^.]*$/, ""));
  return `${sourceStem || (block.type === "audio" ? "audio" : "image")}-${id.slice(0, 8)}.${extension || (block.type === "audio" ? "audio" : "image")}`;
}

function safeName(value: string): string {
  return value.normalize("NFC").replace(/[\p{Cc}\p{Cf}<>:"|?*\\/]/gu, "").replace(/^[.\s]+|[.\s]+$/g, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
