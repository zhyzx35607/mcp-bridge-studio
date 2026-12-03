import { randomUUID } from "node:crypto";

const extensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

export type ArtifactDescriptor = {
  id: string;
  callId: string;
  toolName: string;
  toolLabel: string;
  mimeType: string;
  contentIndex: number;
  name: string;
  createdAt: string;
  previewUrl: string;
  downloadUrl: string;
};

type StoredArtifact = ArtifactDescriptor & { bytes: Buffer };

export class ArtifactStore {
  private readonly entries = new Map<string, StoredArtifact>();

  capture(toolName: string, result: unknown): ArtifactDescriptor[] {
    if (!isRecord(result) || !Array.isArray(result.content)) return [];
    const callId = randomUUID();
    const artifacts: ArtifactDescriptor[] = [];
    for (const [contentIndex, block] of result.content.entries()) {
      if (!isRecord(block) || block.type !== "image" || typeof block.mimeType !== "string" || !Object.hasOwn(extensions, block.mimeType)) continue;
      if (typeof block.data !== "string" || !isBase64(block.data)) continue;
      const bytes = Buffer.from(block.data, "base64");
      if (bytes.length === 0) continue;
      const id = randomUUID();
      const sourceName = isRecord(block._meta) && typeof block._meta.filename === "string" ? block._meta.filename : undefined;
      const name = sourceName
        ? safeFilename(sourceName, extensions[block.mimeType]!)
        : `${safeName(toolName)}-${id.slice(0, 8)}.${extensions[block.mimeType]}`;
      const descriptor: ArtifactDescriptor = {
        id,
        callId,
        toolName,
        toolLabel: toolName,
        mimeType: block.mimeType,
        contentIndex,
        name,
        createdAt: new Date().toISOString(),
        previewUrl: `/api/artifacts/${id}/preview`,
        downloadUrl: `/api/artifacts/${id}/download`,
      };
      this.entries.set(id, { ...descriptor, bytes });
      artifacts.push(descriptor);
    }
    return artifacts;
  }

  list(): ArtifactDescriptor[] {
    return [...this.entries.values()].map(({ bytes: _bytes, ...descriptor }) => descriptor);
  }

  get(id: string): StoredArtifact | undefined {
    return this.entries.get(id);
  }
}

function isBase64(value: string): boolean {
  return value.length > 0 && value.length % 4 === 0
    && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
    && Buffer.from(value, "base64").toString("base64") === value;
}

function safeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "image";
}

function safeFilename(value: string, extension: string): string {
  const basename = value.split(/[\\/]/).pop() ?? "";
  const stem = basename.replace(/\.[^.]*$/, "");
  return `${safeName(stem)}.${extension}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
