import { extractApiKey, validateApiKey, authErrorResponse } from "../auth";
import {
  assistantMessageFromChatMessage,
  assistantMessageFromOutputItems,
} from "../assistant-message";
import { getUpstream, resolveModel, selectUpstream } from "../config";
import { getModel } from "../env";
import { fetchWithTimeout, jsonResponse, openaiAuthHeaders, passthroughResponse, SSE_HEADERS, upstreamErrorResponse, wrapProxyRequest } from "../http";
import { isResponsesApiModel, injectDecoyToolsIfNeeded, injectOpencodeFreeTierMarker, isFreeOpenCodeModel } from "../opencode-models";
import { debugLog, warnLog } from "../logger";
import { responseCache } from "../responses-cache";
import type { OpenAIMessage, OpenAIResponse, ResponsesApiRequest, ResponsesApiUsage } from "../types";
import {
  buildChatRequest,
  chatResponseToOutput,
  extractUsage,
  responsesToChatMessages,
} from "../translate/request/responses-to-chat";
import { buildResponsesRequest, streamResponsesToChatCompletion } from "../translate/request/chat-to-responses";
import { aggregateChatStreamToJson } from "../translate/stream/openai-to-anthropic";
import {
  streamChatToResponses,
  type StreamCompleteEvent,
} from "../translate/stream/chat-to-responses";

function createResponseId(): string {
  // ~6 chars of Math.random is collision-prone; prefer CSPRNG entropy.
  let suffix = "";
  try {
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {}
  if (!suffix) {
    suffix = Math.random().toString(36).substring(2, 14) + Math.random().toString(36).substring(2, 14);
  }
  return `resp_${Date.now()}_${suffix}`;
}

async function aggregateStreamToResponseParts(
  raw: ReadableStream<Uint8Array>,
  resolvedModel: string,
  upstreamIsResponses: boolean,
): Promise<{ output: unknown; usage: ResponsesApiUsage }> {
  const src = upstreamIsResponses
    ? streamResponsesToChatCompletion(raw, resolvedModel)
    : raw;
  const chatRes = await aggregateChatStreamToJson(src, resolvedModel);
  const message = chatRes.choices?.[0]?.message || { role: "assistant" as const };
  return {
    output: chatResponseToOutput(message),
    usage: extractUsage(chatRes),
  };
}

function cacheTurn(
  responseId: string,
  model: string,
  originalModel: string,
  fullMessages: unknown[],
  usage: ResponsesApiUsage,
  complete = true,
): void {
  responseCache.set(responseId, {
    responseId,
    model,
    originalModel,
    fullMessages,
    usage,
    complete,
  });
}

function logResponsesTranslation(
  reqId: string,
  req: ResponsesApiRequest,
  chatReq: { messages?: unknown[]; tools?: unknown[]; stream?: boolean },
): void {
  const inputItemCount = Array.isArray(req.input) ? req.input.length : 0;
  const messageCount = chatReq.messages?.length || 0;

  debugLog(
    `[${reqId}] Responses → Chat: ${inputItemCount} input items → ${messageCount} messages, ${chatReq.tools?.length || 0} tools, stream=${chatReq.stream}`,
  );

  if (inputItemCount > 0 && messageCount < inputItemCount / 2) {
    const types = (req.input || []).map(
      (item) => item.type || item.role || "?",
    );
    warnLog(
      `[${reqId}] Possible input conversion loss. Input types: ${types.join(", ")}`,
    );
  }
}

export async function handleResponsesRequest(
  request: Request,
  routeUpstream: string,
  reqId: string,
): Promise<Response> {
  return wrapProxyRequest(reqId, async () => {
    const requestKey = extractApiKey(request.headers);

    // Substitute the proxy key when Codex sends none / the OpenAI-native key;
    // never clobber a plausibly-valid provider credential.
    let key = requestKey;
    const proxyConfiguredKey =
      (typeof process !== "undefined" && process?.env?.PONTIS_API_KEY) ||
      (typeof process !== "undefined" && process?.env?.OPENCODE_API_KEY) ||
      null;
    if (!key) {
      key = proxyConfiguredKey ?? requestKey;
    } else if (proxyConfiguredKey && key === process?.env?.OPENAI_API_KEY) {
      key = proxyConfiguredKey;
    }

    const req = (await request.json()) as ResponsesApiRequest;
    const originalModel = req.model || "gpt-5.4-mini";

    // Strip provider prefix from model name (e.g. "pontis/hy3-free" → "hy3-free")
    // Codex passes the model as <provider>/<model> when using a custom model_provider.
    let resolvedModel = originalModel;
    const slashIdx = resolvedModel.lastIndexOf("/");
    if (slashIdx > 0) {
      resolvedModel = resolvedModel.slice(slashIdx + 1);
    }
    const baseUpstream = getUpstream(routeUpstream);
    if (baseUpstream.includes("opencode.ai")) {
      resolvedModel = resolveModel(resolvedModel);
    } else {
      const lower = resolvedModel.toLowerCase();
      if (
        lower.startsWith("gpt-") ||
        lower.startsWith("o1") ||
        lower.startsWith("o3") ||
        lower.startsWith("claude-")
      ) {
        const configuredModel = getModel();
        if (configuredModel) {
          resolvedModel = configuredModel;
        }
      }
    }
    req.model = resolvedModel;

    const upstream = selectUpstream(request, routeUpstream, resolvedModel);
    const isFree = isFreeOpenCodeModel(resolvedModel);
    const isDummy = !key || key === "pontis" || key === "dummy";
    const authErr = upstream.includes("opencode.ai")
      ? !isDummy
        ? validateApiKey(key)
        : !isFree
          ? validateApiKey(key)
          : null
      : null;
    if (authErr) return authErrorResponse(authErr);

    debugLog(
      `[${reqId}] POST /v1/responses → ${upstream} (model=${resolvedModel})`,
    );

    const cachedRaw = req.previous_response_id
      ? responseCache.get(req.previous_response_id)
      : undefined;
    // Cached history is only reusable for the same upstream model — a mid-
    // session model switch means the stored transcript belongs elsewhere.
    const cachedPrevious =
      cachedRaw && cachedRaw.model === resolvedModel ? cachedRaw : undefined;

    if (req.previous_response_id && !cachedRaw) {
      warnLog(
        `[${reqId}] Unknown previous_response_id=${req.previous_response_id}; relying on request input for context`,
      );
    } else if (cachedRaw && !cachedPrevious) {
      warnLog(
        `[${reqId}] previous_response_id cached under different model (${cachedRaw.model != null ? cachedRaw.model : "?"} ≠ ${resolvedModel}); using request input`,
      );
    }

    const acceptHeader = request.headers.get("Accept") || "";
    const shouldStream =
      req.stream !== undefined
        ? req.stream
        : acceptHeader.includes("text/event-stream");

    if (upstream.includes("opencode.ai") && isResponsesApiModel(resolvedModel)) {
      const nativeBody: Record<string, unknown> = {
        model: resolvedModel,
        stream: shouldStream || isFree,
      };
      if (cachedPrevious?.fullMessages) {
        const { messages: prevMessages } = responsesToChatMessages(
          { ...req, previous_response_id: undefined },
          resolvedModel,
          cachedPrevious.fullMessages as OpenAIMessage[],
        );
        const rebuilt = buildResponsesRequest(resolvedModel, prevMessages, {
          tools: undefined,
          stream: shouldStream,
        });
        nativeBody.input = rebuilt.input;
        if (rebuilt.instructions) nativeBody.instructions = rebuilt.instructions;
      } else {
        if (req.instructions) nativeBody.instructions = req.instructions;
        if (req.input) nativeBody.input = req.input;
        if (req.previous_response_id) nativeBody.previous_response_id = req.previous_response_id;
      }
      if (req.tools) nativeBody.tools = req.tools;
      const rawTokens = req.max_output_tokens ?? req.max_tokens;
      if (rawTokens !== undefined) {
        nativeBody.max_output_tokens = Math.max(16, rawTokens);
      }
      delete nativeBody.max_tokens;
      if (req.temperature !== undefined) nativeBody.temperature = req.temperature;
      if (req.top_p !== undefined) nativeBody.top_p = req.top_p;
      injectDecoyToolsIfNeeded(nativeBody, resolvedModel, true);
      debugLog(
        `[${reqId}] POST /v1/responses → ${upstream}/responses native (model=${resolvedModel})`,
      );
      const res = await fetchWithTimeout(`${upstream}/responses`, {
        method: "POST",
        headers: { ...openaiAuthHeaders(key, upstream, request, resolvedModel), "X-Request-Id": reqId },
        body: JSON.stringify(nativeBody),
      });
      if (!res.ok) return upstreamErrorResponse(res, await res.text(), reqId);
      if (shouldStream) return passthroughResponse(res);
      const contentType = res.headers.get("content-type") || "";
      if (isFree && contentType.includes("text/event-stream")) {
        const { output, usage } = await aggregateStreamToResponseParts(
          (res.body || new ReadableStream()) as ReadableStream<Uint8Array>,
          resolvedModel,
          true,
        );
        return jsonResponse({
          id: createResponseId(),
          object: "response",
          model: originalModel,
          status: "completed",
          usage,
          output,
        });
      }
      return passthroughResponse(res);
    }

    const { messages } = responsesToChatMessages(
      req,
      resolvedModel,
      cachedPrevious?.fullMessages as OpenAIMessage[] | undefined,
    );

    const chatReq = buildChatRequest(req, req.model, messages);
    chatReq.stream = shouldStream || isFree;
    if (chatReq.stream) {
      chatReq.stream_options = { include_usage: true };
    } else {
      delete chatReq.stream_options;
    }

    logResponsesTranslation(reqId, req, chatReq);

    if (upstream.includes("opencode.ai")) injectDecoyToolsIfNeeded(chatReq, resolvedModel);
    injectOpencodeFreeTierMarker(chatReq, upstream, resolvedModel);
    const res = await fetchWithTimeout(`${upstream}/chat/completions`, {
      method: "POST",
      headers: { ...openaiAuthHeaders(key, upstream, request, resolvedModel), "X-Request-Id": reqId },
      body: JSON.stringify(chatReq),
    });
    if (!res.ok) return upstreamErrorResponse(res, await res.text(), reqId);

    const responseId = createResponseId();

    if (chatReq.stream && shouldStream) {
      // Placeholder until the stream finishes; incomplete turns are never served.
      cacheTurn(responseId, resolvedModel, originalModel, chatReq.messages, {
        input_tokens: 0,
        output_tokens: 0,
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      }, false);

      return new Response(
        streamChatToResponses(
          (res.body || new ReadableStream()) as ReadableStream<Uint8Array>,
          originalModel,
          req.previous_response_id,
          responseId,
          (completeEvt: StreamCompleteEvent) => {
            const assistantMsg = assistantMessageFromOutputItems(completeEvt.output);
            cacheTurn(
              responseId,
              resolvedModel,
              originalModel,
              [...chatReq.messages, assistantMsg],
              completeEvt.usage,
              true,
            );
          },
        ),
        { headers: SSE_HEADERS },
      );
    }

    const contentType = res.headers.get("content-type") || "";
    const chatRes = (chatReq.stream && contentType.includes("text/event-stream")
      ? await aggregateChatStreamToJson(
          (res.body || new ReadableStream()) as ReadableStream<Uint8Array>,
          resolvedModel,
        )
      : ((await res.json()) as OpenAIResponse)) as OpenAIResponse;
    const message = chatRes.choices?.[0]?.message || { role: "assistant" as const };
    const { output } = chatResponseToOutput(message);
    const usage = extractUsage(chatRes);

    cacheTurn(
      responseId,
      resolvedModel,
      originalModel,
      [...chatReq.messages, assistantMessageFromChatMessage(message)],
      usage,
    );

    return jsonResponse({
      id: responseId,
      object: "response",
      model: originalModel,
      ...(req.previous_response_id
        ? { previous_response_id: req.previous_response_id }
        : {}),
      status: "completed",
      usage,
      output,
    });
  });
}
