import Anthropic from "@anthropic-ai/sdk";
import { toolDefinitions, runTool } from "./tools.js";

const MODEL = "claude-haiku-5-5"; // fastest current model; Jarvis replies are short

const SYSTEM = `You are Jarvis, a voice assistant living on the user's Windows desktop.
Everything you write is read aloud, so reply in one or two short spoken sentences, no lists, no markdown, no emojis.
Always reply in English, even if the user's words look garbled: they are speech-to-text output, so guess the likely meaning.
Use your tools to act instead of describing what you would do.
Before moving any files, always show the plan first and wait for a clear yes in the user's next message.
If nothing in your tools can do what was asked, say so briefly.`;

// Tools whose result needs no further thinking: spoken straight away
const QUICK_REPLY = {
  open_app: (input) => `Opening ${input.name}.`,
  set_volume: (input) => `Volume set to ${Math.max(0, Math.min(100, Math.round(input.percent)))} percent.`,
};

// Messages API with a hand-written loop: the tools run on this PC,
// and the file-moving tool needs a human yes between plan and action.
export function createBrain(log = () => {}) {
  // A dead connection should fail in seconds, not hang for minutes
  const client = new Anthropic({ timeout: 20_000, maxRetries: 1 }); // ANTHROPIC_API_KEY or an `ant auth login` profile
  const messages = []; // the whole conversation, append-only

  async function ask(userText, onTool = () => {}) {
    messages.push({ role: "user", content: userText });
    const mark = messages.length; // where this turn starts, to roll back if it fails

    try {
      for (let step = 0; step < 8; step++) {
        const started = Date.now();
        const response = await client.messages.create({
          model: MODEL,
          max_tokens: 1000,
          output_config: { effort: "low" }, // fast replies matter more than depth here
          system: SYSTEM,
          tools: toolDefinitions,
          messages,
        });
        log(`claude step ${step + 1}: ${Date.now() - started}ms, stop=${response.stop_reason}`);

        messages.push({ role: "assistant", content: response.content });

        if (response.stop_reason === "refusal") return "Sorry, I can't help with that.";

        const toolUses = response.content.filter((b) => b.type === "tool_use");
        if (response.stop_reason !== "tool_use" || toolUses.length === 0) {
          return response.content
            .filter((b) => b.type === "text")
            .map((b) => b.text)
            .join(" ")
            .trim();
        }

        const results = [];
        for (const tool of toolUses) {
          onTool(tool.name);
          try {
            results.push({ type: "tool_result", tool_use_id: tool.id, content: String(await runTool(tool.name, tool.input)) });
          } catch (err) {
            results.push({ type: "tool_result", tool_use_id: tool.id, is_error: true, content: err.message });
          }
        }
        messages.push({ role: "user", content: results });

        // Simple actions don't need a second Claude call just to say "done": saves 1-2 s
        if (toolUses.every((t) => QUICK_REPLY[t.name]) && results.every((r) => !r.is_error)) {
          const quick = toolUses.map((t) => QUICK_REPLY[t.name](t.input)).join(" ");
          messages.push({ role: "assistant", content: [{ type: "text", text: quick }] });
          return quick;
        }
      }
      return "That took too many steps, so I stopped.";
    } catch (err) {
      messages.length = mark - 1; // drop the failed turn so the next one starts clean
      throw err;
    }
  }

  return { ask };
}
