/**
 * Core protocol types for Pontis.
 * Ensures type safety across provider translations.
 */

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  top_p?: number;
  n?: number;
  stream?: boolean;
  stop?: string | string[];
  max_tokens?: number;
  presence_penalty?: number;
  frequency_penalty?: number;
  user?: string;
  tools?: Tool[];
  tool_choice?: string | ToolChoice;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | Part[];
  name?: string;
  tool_call_id?: string;
}

export interface Part {
  type: 'text' | 'image_url';
  text?: string;
  image_url?: {
    url: string;
  };
}

export interface Tool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: any; // JSON Schema
  };
}

export interface ToolChoice {
  type: 'function';
  function: {
    name: string;
  };
}

export interface PontisRequest {
  rawRequest: Request;
  resolvedModel: string;
  upstreamUrl: string;
  provider: string;
  apiKey: string | null;
  options: {
    hasVision: boolean;
    isCodex: boolean;
  };
}

export interface ProviderResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    index: number;
    message: {
      role: string;
      content: string | null;
      tool_calls?: any[];
    };
    finish_reason: string;
  }[];
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}
