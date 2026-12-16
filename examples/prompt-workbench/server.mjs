import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const referenceUri = "example://prompt-workbench/reference-note";
const emptyUri = "example://prompt-workbench/empty-result";
const failingUri = "example://prompt-workbench/read-failure";
const referenceNote = "会后邮件建议：内容简洁，逐项列出负责人，并写明已确认的截止日期。";

const prompts = [
  {
    name: "meeting_follow_up",
    description: "根据会议记录起草会后跟进邮件，适合整理负责人、行动项和截止日期。",
    arguments: [
      { name: "recipient", description: "收件人的姓名或称呼。", required: true },
      { name: "meeting_notes", description: "需要整理的会议记录。", required: true },
      { name: "tone", description: "邮件语气，例如简洁、正式或友好。", required: false },
    ],
  },
  {
    name: "project_update",
    description: "根据进展和风险，为指定受众整理项目状态更新。",
    arguments: [
      { name: "project_name", description: "项目名称。", required: true },
      { name: "audience", description: "状态更新的读者，例如项目赞助人或团队。", required: true },
      { name: "progress", description: "本阶段已完成或正在推进的事项。", required: true },
      { name: "blockers", description: "当前阻碍或待协调事项，可留空。", required: false },
    ],
  },
  {
    name: "reference_note",
    description: "提供一条可在资源阅读器中打开的会后邮件参考资料。",
    arguments: [],
  },
];

const server = new Server(
  { name: "prompt-templates-example", version: "1.0.0" },
  { capabilities: { prompts: {}, resources: {} } },
);

server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts }));

server.setRequestHandler(GetPromptRequestSchema, async (request) => {
  const { name, arguments: supplied = {} } = request.params;

  if (name === "meeting_follow_up") {
    const recipient = requiredArgument(supplied, "recipient");
    const meetingNotes = requiredArgument(supplied, "meeting_notes");
    const tone = optionalArgument(supplied, "tone", "简洁、友好");
    return {
      description: `为 ${recipient} 起草会后跟进邮件`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `请根据以下会议记录，为 ${recipient} 起草会后跟进邮件。采用${tone}的语气，只保留记录中明确的行动事项。\n\n会议记录：\n${meetingNotes}`,
          },
        },
        {
          role: "assistant",
          content: {
            type: "text",
            text: `邮件收件人：${recipient}\n邮件语气：${tone}\n请列出负责人和已确认的截止日期。`,
          },
        },
      ],
    };
  }

  if (name === "project_update") {
    const projectName = requiredArgument(supplied, "project_name");
    const audience = requiredArgument(supplied, "audience");
    const progress = requiredArgument(supplied, "progress");
    const blockers = optionalArgument(supplied, "blockers", "暂无已知阻碍");
    return {
      description: `为 ${audience} 整理 ${projectName} 的状态更新`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `请为 ${audience} 撰写 ${projectName} 的项目状态更新。区分已完成事项、当前进展和需要协调的风险，不要推测未提供的信息。\n\n当前进展：\n${progress}\n\n阻碍与风险：\n${blockers}`,
          },
        },
        {
          role: "assistant",
          content: {
            type: "text",
            text: `项目：${projectName}\n读者：${audience}\n请在结尾明确下一步和需要读者作出的决定。`,
          },
        },
      ],
    };
  }

  if (name === "reference_note") {
    return {
      description: "会后邮件撰写参考资料",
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

  throw new Error(`未知提示词模板：${name}`);
});

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: referenceUri,
      name: "会后邮件撰写要点",
      description: "简短的会后邮件撰写建议，供提示词模板引用。",
      mimeType: "text/plain",
    },
    {
      uri: emptyUri,
      name: "空内容资源",
      description: "用于验证服务器返回空资源时的预览反馈。",
      mimeType: "text/plain",
    },
    {
      uri: failingUri,
      name: "读取失败资源",
      description: "用于验证服务器拒绝读取资源时的错误反馈。",
      mimeType: "text/plain",
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri === emptyUri) return { contents: [] };
  if (request.params.uri === failingUri) throw new Error("示例资源读取失败");
  if (request.params.uri !== referenceUri) {
    throw new Error(`未知资源：${request.params.uri}`);
  }
  return { contents: [{ uri: referenceUri, mimeType: "text/plain", text: referenceNote }] };
});

function requiredArgument(argumentsObject, name) {
  const value = argumentsObject[name]?.trim();
  if (!value) throw new Error(`必填参数不能为空：${name}`);
  return value;
}

function optionalArgument(argumentsObject, name, fallback) {
  return argumentsObject[name]?.trim() || fallback;
}

await server.connect(new StdioServerTransport());
