import type { ConnectionProfile } from "../connection_playground/router.js";
import { generateToolSnippets as generate } from "./generator.js";

export type ToolSnippets = {
  connection: string;
  python: string;
  typescript: string;
  nodejs?: string;
  nodejsUnsupportedReason?: string;
};

/** 生成不包含连接凭据的可复用代码示例。 */
export function generateToolSnippets(
  toolName: string,
  argumentsObject: Record<string, unknown>,
  profile: ConnectionProfile,
): ToolSnippets {
  const snippets = generate({ toolName, arguments: argumentsObject, profile });
  return {
    connection: snippets.connectionDescription,
    python: snippets.python,
    typescript: snippets.typescript,
    ...(snippets.nodejs !== undefined ? { nodejs: snippets.nodejs } : {}),
    ...(snippets.nodejsUnsupportedReason !== undefined
      ? { nodejsUnsupportedReason: snippets.nodejsUnsupportedReason }
      : {}),
  };
}
