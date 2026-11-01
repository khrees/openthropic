import { extractCachedTokens, extractOutputTokens, extractUncachedInputTokens } from '../../cache';
import { warnLog } from '../../logger';
import { isDebug } from '../../env';
import { OpenAIUsage } from '../../types';

const MAX_BUFFER_SIZE = 10 * 1024 * 1024; // 10MB

interface StreamDelta {
  tool_calls?: {
    id?: string;
    function?: {
      name?: string;
      arguments?: string;
    };
  }[];
  reasoning_content?: string;
  reasoning?: string;
  content?: string;
}

interface ParsedChunk {
  usage?: OpenAIUsage;
  choices?: {
    delta?: StreamDelta;
    finish_reason?: string;
  }[];
}

export function streamOpenAIToAnthropic(openaiStream: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const messageId = "msg_" + Date.now();

  const enqueueSSE = (controller: ReadableStreamDefaultController<Uint8Array>, eventType: string, data: unknown) => {
    controller.enqueue(new TextEncoder().encode(`event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`));
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let contentBlockIndex = -1;
      let hasStartedTextBlock = false;
      let hasStartedThinkingBlock = false;
      let isToolUse = false;
      let currentToolCallId: string | null = null;
      const toolCallJsonMap = new Map<string, string>();
      let lastUsage: Record<string, number> | null = null;
      let finishReason: string | null = null;
      let messageStarted = false;

      const reader = openaiStream.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      // Parallel calls interleave deltas; route by index.
      const streamIndexToId = new Map<number, string>();

      function processStreamDelta(delta: StreamDelta, parsed: ParsedChunk) {
        // Capture usage from any chunk that has it
        if (parsed.usage) {
          lastUsage = {
            input_tokens: extractUncachedInputTokens(parsed.usage),
            output_tokens: extractOutputTokens(parsed.usage),
            cache_read_input_tokens: extractCachedTokens(parsed.usage),
            cache_creation_input_tokens: 0,
          };
        }

        // Capture finish reason
        if (parsed.choices?.[0]?.finish_reason) {
          finishReason = parsed.choices[0].finish_reason;
        }

        // Handle tool calls
        if (delta.tool_calls && delta.tool_calls.length > 0) {
          for (const toolCall of delta.tool_calls) {
            // Chunks carry `index` on every delta; route to the right call.
            const tcIndex = (toolCall as any).index as number | undefined;
            let toolCallId = toolCall.id;
            if (!toolCallId && tcIndex !== undefined && streamIndexToId.has(tcIndex)) {
              toolCallId = streamIndexToId.get(tcIndex)!;
            }

            if (toolCallId && toolCallId !== currentToolCallId) {
              if (isToolUse || hasStartedTextBlock || hasStartedThinkingBlock) {
                enqueueSSE(controller, "content_block_stop", {
                  type: "content_block_stop",
                  index: contentBlockIndex,
                });
              }

              isToolUse = true;
              hasStartedTextBlock = false;
              hasStartedThinkingBlock = false;
              currentToolCallId = toolCallId;
              contentBlockIndex++;
              toolCallJsonMap.set(toolCallId, "");
              if (tcIndex !== undefined) streamIndexToId.set(tcIndex, toolCallId);

              const toolBlock = {
                type: "tool_use",
                id: toolCallId,
                name: toolCall.function?.name,
                input: {},
              };

              // Send message_start on first content block
              if (!messageStarted) {
                enqueueSSE(controller, "message_start", {
                  type: "message_start",
                  message: {
                    id: messageId,
                    type: "message",
                    role: "assistant",
                    content: [],
                    model,
                    stop_reason: null,
                    stop_sequence: null,
                    usage: { input_tokens: 0, output_tokens: 0 },
                  },
                });
                messageStarted = true;
              }

              enqueueSSE(controller, "content_block_start", {
                type: "content_block_start",
                index: contentBlockIndex,
                content_block: toolBlock,
              });
            }

            if (toolCall.function?.arguments && currentToolCallId) {
              const currentJson = toolCallJsonMap.get(currentToolCallId) || "";
              toolCallJsonMap.set(currentToolCallId, currentJson + toolCall.function.arguments);

              enqueueSSE(controller, "content_block_delta", {
                type: "content_block_delta",
                index: contentBlockIndex,
                delta: {
                  type: "input_json_delta",
                  partial_json: toolCall.function.arguments,
                },
              });
            }
          }
        } else if (delta.reasoning_content || delta.reasoning) {
          const reasoning = delta.reasoning_content || delta.reasoning;
          if (isToolUse || hasStartedTextBlock) {
            enqueueSSE(controller, "content_block_stop", {
              type: "content_block_stop",
              index: contentBlockIndex,
            });
            isToolUse = false;
            hasStartedTextBlock = false;
            currentToolCallId = null;
            contentBlockIndex++;
          }

          if (!hasStartedThinkingBlock) {
            if (contentBlockIndex < 0) contentBlockIndex = 0;

            if (!messageStarted) {
              enqueueSSE(controller, "message_start", {
                type: "message_start",
                message: {
                  id: messageId,
                  type: "message",
                  role: "assistant",
                  content: [],
                  model,
                  stop_reason: null,
                  stop_sequence: null,
                  usage: { input_tokens: 0, output_tokens: 0 },
                },
              });
              messageStarted = true;
            }

            enqueueSSE(controller, "content_block_start", {
              type: "content_block_start",
              index: contentBlockIndex,
              content_block: { type: "thinking", thinking: "", signature: "" },
            });
            hasStartedThinkingBlock = true;
          }

          enqueueSSE(controller, "content_block_delta", {
            type: "content_block_delta",
            index: contentBlockIndex,
            delta: { type: "thinking_delta", thinking: reasoning },
          });
        } else if (delta.content) {
          if (isToolUse || hasStartedThinkingBlock) {
            enqueueSSE(controller, "content_block_stop", {
              type: "content_block_stop",
              index: contentBlockIndex,
            });
            isToolUse = false;
            hasStartedThinkingBlock = false;
            currentToolCallId = null;
            contentBlockIndex++;
          }

          if (!hasStartedTextBlock) {
            if (contentBlockIndex < 0) contentBlockIndex = 0;

            if (!messageStarted) {
              enqueueSSE(controller, "message_start", {
                type: "message_start",
                message: {
                  id: messageId,
                  type: "message",
                  role: "assistant",
                  content: [],
                  model,
                  stop_reason: null,
                  stop_sequence: null,
                  usage: { input_tokens: 0, output_tokens: 0 },
                },
              });
              messageStarted = true;
            }

            enqueueSSE(controller, "content_block_start", {
              type: "content_block_start",
              index: contentBlockIndex,
              content_block: { type: "text", text: "" },
            });
            hasStartedTextBlock = true;
          }

          enqueueSSE(controller, "content_block_delta", {
            type: "content_block_delta",
            index: contentBlockIndex,
            delta: { type: "text_delta", text: delta.content },
          });
        }
      }

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            if (buffer.trim()) {
              const lines = buffer.split('\n');
              for (const line of lines) {
                if (line.trim() && line.startsWith('data: ')) {
                  const data = line.slice(6).trim();
                  if (data === '[DONE]') continue;
                  try {
                    const parsed = JSON.parse(data) as ParsedChunk;
                    const delta = parsed.choices?.[0]?.delta;
                    if (delta) processStreamDelta(delta, parsed);
                  } catch (e) {
                    warnLog(`[stream] Failed to parse SSE data in final buffer: ${e}`);
                  }
                }
              }
            }
            break;
          }

          const chunk = decoder.decode(value, { stream: true });
          if (isDebug()) {
            console.log(`[Stream Chunk Received from Upstream]:`, chunk);
          }
          buffer += chunk;
          if (buffer.length > MAX_BUFFER_SIZE) {
            warnLog('[stream] Buffer exceeded maximum size, aborting');
            controller.error(new Error('Stream buffer overflow'));
            reader.releaseLock();
            return;
          }

          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (line.trim() && line.startsWith('data: ')) {
              const data = line.slice(6).trim();
              if (data === '[DONE]') continue;
              try {
                const parsed = JSON.parse(data) as ParsedChunk;
                const delta = parsed.choices?.[0]?.delta;
                if (delta) processStreamDelta(delta, parsed);
              } catch (e) {
                warnLog(`[stream] Failed to parse SSE chunk: ${e}`);
                continue;
              }
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

      // Close last content block
      if (isToolUse || hasStartedTextBlock || hasStartedThinkingBlock) {
        enqueueSSE(controller, "content_block_stop", {
          type: "content_block_stop",
          index: contentBlockIndex,
        });
      }

      // Map finish reason and usage
      let stopReason = "end_turn";
      if (finishReason === "tool_calls") {
        stopReason = "tool_use";
      } else if (finishReason === "length") {
        stopReason = "max_tokens";
      }

      enqueueSSE(controller, "message_delta", {
        type: "message_delta",
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: lastUsage || { input_tokens: 0, output_tokens: 0 },
      });

      enqueueSSE(controller, "message_stop", {
        type: "message_stop",
      });

      controller.close();
    },
  });
}

export async function aggregateChatStreamToJson(
  openaiStream: ReadableStream<Uint8Array>,
  model: string,
): Promise<import('../../types').OpenAIResponse> {
  const reader = openaiStream.getReader();
  const decoder = new TextDecoder();
  let content = "";
  let buffer = "";
  let finishReason: "stop" | "length" | "tool_calls" | "content_filter" | null = "stop";
  let promptTokens = 0;
  let completionTokens = 0;
  let cachedTokens = 0;
  // tool_calls streamed by index → joined arguments
  const toolCallsByIndex = new Map<
    number,
    { id: string; name: string; arguments: string }
  >();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith("data:")) continue;
        const dataStr = trimmed.slice(5).trim();
        if (dataStr === "[DONE]") continue;
        try {
          const parsed = JSON.parse(dataStr);
          const choice = parsed.choices?.[0];
          const delta = choice?.delta;
          if (delta?.content) content += delta.content;
          if (Array.isArray(delta?.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const entry = toolCallsByIndex.get(idx) || {
                id: "",
                name: "",
                arguments: "",
              };
              if (tc.id) entry.id = tc.id;
              if (tc.function?.name) entry.name += tc.function.name;
              if (tc.function?.arguments) entry.arguments += tc.function.arguments;
              toolCallsByIndex.set(idx, entry);
            }
          }
          if (choice?.finish_reason) {
            finishReason = choice.finish_reason;
          }
          if (parsed.usage) {
            promptTokens = parsed.usage.prompt_tokens || parsed.usage.input_tokens || 0;
            completionTokens = parsed.usage.completion_tokens || parsed.usage.output_tokens || 0;
            cachedTokens =
              parsed.usage.cache_read_input_tokens ||
              parsed.usage.prompt_tokens_details?.cached_tokens ||
              parsed.usage.input_tokens_details?.cached_tokens ||
              0;
          }
        } catch {}
      }
    }
  } finally {
    reader.releaseLock();
  }

  const toolCalls = [...toolCallsByIndex.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, tc]) => ({
      id: tc.id || `call_${Date.now()}_${tc.name}`,
      type: "function" as const,
      function: { name: tc.name, arguments: tc.arguments },
    }));
  if (toolCalls.length > 0 && finishReason === "stop") finishReason = "tool_calls";

  return {
    id: `chatcmpl_${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: content || (toolCalls.length > 0 ? null : ""),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls as any } : {}),
        },
        finish_reason: finishReason,
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      ...(cachedTokens ? { cache_read_input_tokens: cachedTokens } : {}),
    } as any,
  };
}
