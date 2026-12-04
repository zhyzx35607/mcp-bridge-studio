import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "prompt-composer-example", version: "1.0.0" },
  { capabilities: { prompts: {} } },
);

server.setRequestHandler(ListPromptsRequestSchema, async () => ({
  prompts: [
    {
      name: "draft_email",
      description: "Draft a concise email using the recipient, topic, and preferred tone.",
      arguments: [
        { name: "recipient", description: "Who will receive the email.", required: true },
        { name: "topic", description: "The update or request to cover.", required: true },
        { name: "tone", description: "Optional voice for the draft.", required: false },
      ],
    },
    {
      name: "content_block_sample",
      description: "Preview text, image, audio, embedded resource, and resource-link prompt content.",
      arguments: [],
    },
  ],
}));

server.setRequestHandler(GetPromptRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;
  if (name === "draft_email") {
    const recipient = args.recipient?.trim();
    const topic = args.topic?.trim();
    if (!recipient || !topic) throw new Error("recipient and topic are required.");
    const tone = args.tone?.trim() || "clear and friendly";
    return {
      description: `Email draft for ${recipient}`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Draft a concise email to ${recipient} about ${topic}. Use a ${tone} tone.`,
          },
        },
        {
          role: "assistant",
          content: {
            type: "text",
            text: `Subject: ${topic}\n\nHi ${recipient},\n\nHere is a brief update about ${topic}.\n\nBest,`,
          },
        },
      ],
    };
  }

  if (name === "content_block_sample") {
    const audio = makeSilentWave();
    return {
      description: "One example of each content type supported in prompt messages.",
      messages: [
        { role: "user", content: { type: "text", text: "Review the attached preview and reference." } },
        {
          role: "assistant",
          content: {
            type: "image",
            mimeType: "image/gif",
            data: "R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=",
          },
        },
        {
          role: "user",
          content: { type: "audio", mimeType: "audio/wav", data: audio.toString("base64") },
        },
        {
          role: "assistant",
          content: {
            type: "resource",
            resource: { uri: "example://prompt-composer/brief", mimeType: "text/plain", text: "A short embedded reference note." },
          },
        },
        {
          role: "user",
          content: {
            type: "resource",
            resource: {
              uri: "example://prompt-composer/sample.bin",
              mimeType: "application/octet-stream",
              blob: Buffer.from("example prompt resource").toString("base64"),
            },
          },
        },
        {
          role: "assistant",
          content: {
            type: "resource_link",
            name: "Reference image",
            title: "Reference image",
            uri: "example://prompt-composer/reference-image",
            mimeType: "image/gif",
          },
        },
      ],
    };
  }

  throw new Error(`Unknown prompt: ${name}`);
});

await server.connect(new StdioServerTransport());

function makeSilentWave() {
  const wave = Buffer.alloc(46);
  wave.write("RIFF", 0);
  wave.writeUInt32LE(38, 4);
  wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(8000, 24);
  wave.writeUInt32LE(8000, 28);
  wave.writeUInt16LE(1, 32);
  wave.writeUInt16LE(8, 34);
  wave.write("data", 36);
  wave.writeUInt32LE(2, 40);
  wave[44] = 128;
  wave[45] = 128;
  return wave;
}
