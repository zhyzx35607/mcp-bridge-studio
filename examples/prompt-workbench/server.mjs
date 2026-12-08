import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const referenceUri = "example://prompt-workbench/reference-note";
const referenceNote = "Follow-up guidance: keep the email concise, name each action owner, and include the agreed due date.";

const server = new Server(
  { name: "prompt-workbench-example", version: "1.0.0" },
  { capabilities: { prompts: {}, resources: {} } },
);

server.setRequestHandler(ListPromptsRequestSchema, async () => ({
  prompts: [
    {
      name: "meeting_follow_up",
      description: "根据会议记录为指定收件人起草简洁的会后跟进邮件。返回的是供模型使用的提示消息。",
      arguments: [
        { name: "recipient", description: "邮件收件人的姓名或称呼。", required: true },
        { name: "meeting_notes", description: "需要总结并跟进的会议记录。", required: true },
      ],
    },
    {
      name: "reference_note",
      description: "返回一条可在资源阅读器中打开的邮件撰写参考资料。",
      arguments: [],
    },
  ],
}));

server.setRequestHandler(GetPromptRequestSchema, async (request) => {
  if (request.params.name !== "meeting_follow_up") {
    if (request.params.name === "reference_note") {
      return {
        description: "邮件撰写参考资料资源入口",
        messages: [{
          role: "user",
          content: {
            type: "resource_link",
            name: "会后邮件撰写要点",
            title: "会后邮件撰写要点",
            uri: referenceUri,
            mimeType: "text/plain",
          },
        }],
      };
    }
    throw new Error(`Unknown prompt: ${request.params.name}`);
  }

  const recipient = request.params.arguments?.recipient?.trim();
  const meetingNotes = request.params.arguments?.meeting_notes?.trim();
  if (!recipient || !meetingNotes) {
    throw new Error("recipient and meeting_notes are required.");
  }

  return {
    description: `为 ${recipient} 起草会后跟进邮件的提示消息`,
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: `请根据以下会议记录，为 ${recipient} 起草一封简洁、清晰的会后跟进邮件。保留明确的行动事项，不要补充记录中没有的信息。\n\n会议记录：\n${meetingNotes}`,
        },
      },
      {
        role: "assistant",
        content: {
          type: "text",
          text: `邮件收件人：${recipient}\n主题：会后跟进\n邮件正文：`,
        },
      },
    ],
  };
});

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [{
    uri: referenceUri,
    name: "会后邮件撰写要点",
    description: "简短的会后邮件撰写建议，供 reference_note 提示词引用。",
    mimeType: "text/plain",
  }],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== referenceUri) {
    throw new Error(`Unknown resource: ${request.params.uri}`);
  }
  return { contents: [{ uri: referenceUri, mimeType: "text/plain", text: referenceNote }] };
});

await server.connect(new StdioServerTransport());
