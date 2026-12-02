/**
 * The chat service: running a conversation against the providers a
 * developer has connected.
 *
 * It is the part of Chyme that decides what actually happens to a request:
 *
 *   - which provider answers it, and which model that provider uses;
 *   - what happens when that model fails — the request moves on to the next
 *     model, and the tokens of every attempt are added together;
 *   - which tools the model may call, and what happens to the calls it makes;
 *   - which skills frame the conversation.
 */

import { buildChain, type Candidate } from './chain';
import { policyEndpoint, type ToolPolicy, StrictToolPolicy } from './endpoint';
import {
  ErrAllProvidersFailed,
  type Attempt,
  type ChatRequest,
  type ChatResponse,
  type ToolCall,
} from './types';
import { estimate as estimateCost, type Catalog } from '../pricing/catalog';
import { fetchSameHost, readBounded } from '../providers/http';
import { isProviderError } from '../providers/errors';
import {
  PartToolCall,
  type Message,
  type Part,
  type Provider,
  type Request as ProviderRequest,
  type Response as ProviderResponse,
  type Usage,
} from '../providers/types';
import type { Registry } from '../providers/registry';
import type { Credential } from '../vault/vault';
import type { Usage as CatalogUsage } from '../pricing/catalog';

/** Holds the credentials of one developer. */
export interface CredentialSource {
  /** The credentials of one developer. */
  list(userID: string): Promise<Credential[]>;
  /** The plaintext of a provider credential. */
  secretFor(userID: string, provider: string, label: string): Promise<string>;
}

/** Holds the skills of one developer. */
export interface SkillSource {
  /** The instructions of the named skills. */
  instructions(userID: string, names: string[]): Promise<string[]>;
}

/** A tool a developer has defined. */
export interface ToolDefinition {
  /** The name the model uses to call the tool. */
  name: string;
  /** Tells the model what the tool does. */
  description?: string;
  /** The JSON schema of the tool's arguments, as raw JSON. */
  parameters?: string;
  /** "http" (Chyme calls it) or "client" (the caller runs it). */
  execution: string;
  /** Where the tool runs, when Chyme runs it. */
  endpoint?: string;
  /** The HTTP method of the endpoint. */
  method?: string;
}

/** Holds the tools of one developer. */
export interface ToolSource {
  /** The named tools of one developer. */
  tools(userID: string, names: string[]): Promise<ToolDefinition[]>;
}

/** Records what a request cost. The record never holds a prompt or an answer. */
export interface UsageSink {
  record(entry: UsageEntry): Promise<void>;
}

/** One recorded request. */
export interface UsageEntry {
  /** The owner of the request. */
  userID: string;
  /** The provider that answered. */
  provider: string;
  /** The model that answered. */
  model: string;
  /** Where the request came from, such as "chat" or "api". */
  surface: string;
  /** "ok" or the normalized error code. */
  status: string;
  /** The normalized error code of a failure. */
  errorCode?: string;
  /** The input tokens of every attempt. */
  promptTokens: number;
  /** The output tokens of every attempt. */
  completionTokens: number;
  /** How long the request took, in milliseconds. */
  latencyMs: number;
  /** The estimated cost of the request. */
  estimatedCost: number;
}

export interface ServiceOptions {
  registry: Registry | null;
  credentials: CredentialSource | null;
  skills?: SkillSource | null;
  tools?: ToolSource | null;
  catalog: Catalog;
  usage?: UsageSink | null;
  clock?: () => number;
  /** Caps the tool rounds of a request that does not set its own limit. */
  defaultMaxToolRounds?: number;
  /** Which endpoints Chyme may call for a tool. */
  toolPolicy?: ToolPolicy;
}

export class Service {
  readonly registry: Registry | null;
  readonly credentials: CredentialSource | null;
  readonly skills: SkillSource | null;
  readonly tools: ToolSource | null;
  readonly catalog: Catalog;
  readonly usage: UsageSink | null;
  private readonly clock: () => number;
  readonly defaultMaxToolRounds: number;
  readonly toolPolicy: ToolPolicy;

  constructor(options: ServiceOptions) {
    this.registry = options.registry ?? null;
    this.credentials = options.credentials ?? null;
    this.skills = options.skills ?? null;
    this.tools = options.tools ?? null;
    this.catalog = options.catalog;
    this.usage = options.usage ?? null;
    this.clock = options.clock ?? (() => Date.now());
    this.defaultMaxToolRounds = options.defaultMaxToolRounds ?? 4;
    this.toolPolicy = options.toolPolicy ?? StrictToolPolicy;
  }

  now(): number {
    return this.clock();
  }

  /** Run a conversation request. */
  async complete(userID: string, request: ChatRequest): Promise<ChatResponse> {
    if (!userID.trim()) {
      throw new Error('chyme: an owner is required');
    }
    if (!this.registry) {
      throw new Error('chyme: no provider registry is configured');
    }
    if (!this.credentials) {
      throw new Error('chyme: no credential store is configured');
    }

    const started = this.now();
    const credentials = await this.credentials.list(userID);
    const chain = buildChain(
      { credentials, catalog: this.catalog, registry: this.registry },
      request,
    );
    const system = await this.systemPrompt(userID, request);

    let maxRounds = request.maxToolRounds ?? this.defaultMaxToolRounds;
    if (maxRounds <= 0) maxRounds = 1;

    const messages: Message[] = [...request.messages];
    const tools = request.tools;

    const response: ChatResponse = {
      provider: '',
      model: '',
      content: [],
      finish_reason: 'stop',
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      estimates: [],
      attempts: [],
    };
    let lastFailure: unknown = null;

    for (let round = 0; round < maxRounds; round++) {
      const answered = await this.attempt(userID, chain, {
        model: chain[0]!.model,
        messages,
        system,
        tools,
        stream: request.stream,
        temperature: request.temperature,
        topP: request.topP,
        maxTokens: request.maxTokens,
        stop: request.stop,
      });
      response.attempts.push(...answered.attempts);

      if (answered.error) {
        lastFailure = answered.error;
        if (!isRecoverable(answered.error)) {
          await this.record(userID, response, request, this.now() - started);
          throw answered.error;
        }
        continue;
      }
      lastFailure = null;

      const answer = answered.answer as ChatResponse;
      response.provider = answer.provider;
      response.model = answer.model;
      response.provider_model = answer.provider_model;
      response.content = answer.content;
      response.finish_reason = answer.finish_reason;
      response.usage = answer.usage;
      response.estimates = answer.estimates;
      response.tool_calls = answer.tool_calls;

      // The model may have asked for tools. A tool Chyme can run is run
      // here; a tool the client runs is handed back with the answer.
      const { executed, pending } = await this.runTools(userID, answer.tool_calls ?? []);
      if (executed.length > 0) {
        response.tool_calls = executed;
        messages.push({ role: 'assistant', content: toolCallParts(answer.tool_calls ?? []) });
        for (const call of executed) {
          messages.push({
            role: 'tool',
            content: [
              { kind: 'tool_result' as const, toolCallID: call.id, text: call.result ?? '' },
            ],
          });
        }
        continue;
      }
      if (pending.length > 0) {
        response.tool_calls = pending;
        response.finish_reason = 'tool_call';
      }

      await this.record(userID, response, request, this.now() - started);
      return response;
    }

    if (lastFailure) {
      await this.record(userID, response, request, this.now() - started);
      throw lastFailure;
    }
    return response;
  }

  // --- internals ---------------------------------------------------------

  /** Try every model in the chain until one answers. */
  private async attempt(
    userID: string,
    chain: Candidate[],
    request: ProviderRequest,
  ): Promise<{ attempts: Attempt[]; answer?: ChatResponse; error?: unknown }> {
    const attempts: Attempt[] = [];
    const combined: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    const estimates: ChatResponse['estimates'] = [];

    for (const candidate of chain) {
      const adapter = this.registry!.get(candidate.provider);
      if (!adapter) {
        attempts.push({
          provider: candidate.provider,
          model: candidate.model,
          status: 'failed',
          code: 'provider_unsupported',
          message: `The provider ${JSON.stringify(candidate.provider)} is not supported.`,
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          duration_ms: 0,
        });
        continue;
      }

      let secret: string;
      try {
        secret = await this.credentials!.secretFor(
          userID,
          candidate.provider,
          candidate.label ?? '',
        );
      } catch (error) {
        if (isNotFound(error)) {
          attempts.push({
            provider: candidate.provider,
            model: candidate.model,
            status: 'failed',
            code: 'credential_missing',
            message: `No credential is connected for ${candidate.displayName}.`,
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            duration_ms: 0,
          });
          continue;
        }
        return { attempts, error };
      }

      const started = this.now();
      const call = await this.call(
        adapter,
        { provider: candidate.provider, value: secret },
        {
          ...request,
          model: candidate.model,
        },
      );
      const attempt: Attempt = {
        ...call.attempt,
        provider: candidate.provider,
        model: candidate.model,
        duration_ms: this.now() - started,
      };
      attempts.push(attempt);

      combined.prompt_tokens += attempt.usage.prompt_tokens;
      combined.completion_tokens += attempt.usage.completion_tokens;
      combined.total_tokens += attempt.usage.total_tokens;
      combined.cached_tokens = (combined.cached_tokens ?? 0) + (attempt.usage.cached_tokens ?? 0);

      if (call.error) {
        if (!isRecoverable(call.error)) {
          return { attempts, error: call.error };
        }
        continue;
      }

      const parsed = call.response as ProviderResponse;
      const answer: ChatResponse = {
        provider: candidate.provider,
        model: `${candidate.provider}/${candidate.model}`,
        provider_model: parsed.model,
        content: parsed.content,
        finish_reason: parsed.finishReason,
        usage: combined,
        estimates,
        attempts,
      };
      const usageForEstimate: CatalogUsage = {
        prompt_tokens: attempt.usage.prompt_tokens,
        completion_tokens: attempt.usage.completion_tokens,
        cached_prompt_tokens: attempt.usage.cached_tokens ?? 0,
      };
      const estimate = estimateCost(
        this.catalog,
        candidate.provider,
        candidate.model,
        usageForEstimate,
        new Date(this.now()),
      );
      if (estimate) {
        estimates.push(estimate);
        answer.estimates = estimates;
      }
      answer.tool_calls = toolCallsOf(parsed);
      return { attempts, answer };
    }

    return { attempts, error: new ErrAllProvidersFailed() };
  }

  /** Run one provider request and record what it cost. */
  private async call(
    adapter: Provider,
    credential: { provider: string; value: string },
    request: ProviderRequest,
  ): Promise<{ attempt: Attempt; response?: ProviderResponse; error?: unknown }> {
    const attempt: Attempt = {
      provider: adapter.id(),
      model: request.model,
      status: 'answered',
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      duration_ms: 0,
    };

    let init: RequestInit & { url: string };
    try {
      init = await adapter.newRequest(credential, request);
    } catch (error) {
      attempt.status = 'failed';
      attempt.code = 'request_invalid';
      attempt.message = 'The request could not be built.';
      return { attempt, error };
    }

    let response: globalThis.Response;
    try {
      response = await fetchSameHost(init.url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
      });
    } catch {
      attempt.status = 'failed';
      attempt.code = 'provider_unavailable';
      attempt.message = 'The provider could not be reached.';
      return { attempt, error: providerUnavailable(adapter.id()) };
    }

    const { body, truncated } = await readBounded(response, 8 << 20);
    if (truncated) {
      attempt.status = 'failed';
      attempt.code = 'provider_error';
      attempt.message = 'The provider response was too large.';
      return {
        attempt,
        error: providerError(adapter.id(), 'The provider response was too large.'),
      };
    }

    if (response.status !== 200) {
      const normalized = adapter.normalizeError(response, body);
      attempt.status = 'failed';
      attempt.code = normalized.code;
      attempt.message = normalized.message;
      // A failed request can still have cost tokens, and the provider
      // sometimes says how many. They are counted, so the developer sees
      // the whole cost of the request.
      const reporter = adapter as Provider & { errorUsage?: (body: string) => Usage };
      if (typeof reporter.errorUsage === 'function') {
        attempt.usage = reporter.errorUsage(body);
      }
      return { attempt, error: normalized };
    }

    let parsed: ProviderResponse;
    try {
      parsed = adapter.parseResponse(response, body);
    } catch (error) {
      attempt.status = 'failed';
      attempt.code = 'provider_error';
      attempt.message = 'The provider returned an answer Chyme could not read.';
      return { attempt, error };
    }

    attempt.usage = parsed.usage;
    return { attempt, response: parsed };
  }

  /** The instruction that frames the conversation, exposed for the streaming path. */
  async systemPromptPublic(userID: string, request: ChatRequest): Promise<string> {
    return this.systemPrompt(userID, request);
  }

  /** The instruction that frames the conversation: system plus skills. */
  private async systemPrompt(userID: string, request: ChatRequest): Promise<string> {
    const parts: string[] = [];
    const system = (request.system ?? '').trim();
    if (system) parts.push(system);

    if (request.skills && request.skills.length > 0 && this.skills) {
      const instructions = await this.skills.instructions(userID, request.skills);
      for (const instruction of instructions) {
        const trimmed = instruction.trim();
        if (trimmed) parts.push(trimmed);
      }
    }

    return parts.join('\n\n');
  }

  /** Write the usage of a request. */
  private async record(
    userID: string,
    response: ChatResponse,
    request: ChatRequest,
    latencyMs: number,
  ): Promise<void> {
    if (!this.usage || !response) return;

    let cost = 0;
    for (const estimate of response.estimates) cost += estimate.total_cost;

    const entry: UsageEntry = {
      userID,
      provider: response.provider,
      model: response.model,
      surface: 'chat',
      status: 'ok',
      promptTokens: response.usage.prompt_tokens,
      completionTokens: response.usage.completion_tokens,
      latencyMs,
      estimatedCost: cost,
    };
    if (response.finish_reason === 'error') entry.status = 'failed';
    try {
      await this.usage.record(entry);
    } catch {
      // The usage record must never fail a request.
    }
  }

  /** Run the tools Chyme can run; hand the rest back with the answer. */
  async runTools(
    userID: string,
    calls: ToolCall[],
  ): Promise<{ executed: ToolCall[]; pending: ToolCall[] }> {
    if (calls.length === 0) return { executed: [], pending: [] };

    let stored: Map<string, ToolDefinition>;
    try {
      stored = await this.storedTools(userID, calls);
    } catch {
      return { executed: [], pending: calls };
    }

    const executed: ToolCall[] = [];
    const pending: ToolCall[] = [];

    for (const call of calls) {
      const tool = stored.get(call.name);
      if (!tool || tool.execution !== 'http') {
        pending.push(call);
        continue;
      }

      try {
        const result = await this.runTool(tool, call);
        executed.push({ ...call, result });
      } catch (error) {
        executed.push({
          ...call,
          failed: true,
          result: `The tool ${JSON.stringify(call.name)} could not be run: ${errorMessage(error)}`,
        });
      }
    }

    return { executed, pending };
  }

  private async storedTools(
    userID: string,
    calls: ToolCall[],
  ): Promise<Map<string, ToolDefinition>> {
    if (!this.tools) {
      throw new Error('chyme: no tool store is configured');
    }
    const names = calls.map((call) => call.name);
    const tools = await this.tools.tools(userID, names);
    const byName = new Map<string, ToolDefinition>();
    for (const tool of tools) byName.set(tool.name, tool);
    return byName;
  }

  /**
   * Call a tool endpoint.
   *
   * The endpoint is one the developer owns, so Chyme still has to be careful
   * with it: it must be an HTTPS address outside the network Chyme runs in,
   * and the answer is bounded.
   */
  private async runTool(tool: ToolDefinition, call: ToolCall): Promise<string> {
    const endpoint = policyEndpoint(tool.endpoint ?? '', this.toolPolicy);

    let method = (tool.method ?? '').trim().toUpperCase();
    if (!method) method = 'POST';

    let args: unknown;
    try {
      args = call.arguments.trim() ? JSON.parse(call.arguments) : {};
    } catch {
      throw new Error('chyme: the tool arguments are not valid JSON');
    }
    const payload = JSON.stringify({ tool: tool.name, arguments: args });

    const response = await fetchSameHost(endpoint, {
      method,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: payload,
      signal: AbortSignal.timeout(30_000),
    });

    const { body, truncated } = await readBounded(response, 1 << 20);
    if (truncated) {
      throw new Error('chyme: the tool answer was too large');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`chyme: the tool answered with status ${response.status}`);
    }

    return body;
  }
}

function isNotFound(error: unknown): boolean {
  if (!error) return false;
  // The vault surfaces "credential not found" as ErrNotFound; the store throws it as a shared Error.
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('not found') || (error instanceof Error && error.name === 'ErrNotFound');
}

/** A failure another model could survive. */
export function isRecoverable(error: unknown): boolean {
  if (!error) return false;
  if (isProviderError(error)) {
    return error.retryable || error.code === 'model_not_found';
  }
  if (error instanceof ErrAllProvidersFailed) return true;
  return false;
}

function providerUnavailable(provider: string): Error {
  const err = new Error(
    'provider_unavailable: The provider could not be reached.',
  ) as ProviderErrorShape;
  err.name = 'ProviderError';
  err.code = 'provider_unavailable';
  err.httpStatus = 503;
  err.retryable = true;
  err.provider = provider;
  return err;
}

function providerError(provider: string, message: string): Error {
  const err = new Error(`provider_error: ${message}`) as ProviderErrorShape;
  err.name = 'ProviderError';
  err.code = 'provider_error';
  err.httpStatus = 502;
  err.retryable = false;
  err.provider = provider;
  return err;
}

interface ProviderErrorShape extends Error {
  code: string;
  httpStatus: number;
  retryable: boolean;
  provider: string;
}

function toolCallsOf(answer: ProviderResponse): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const part of answer.content) {
    if (part.kind !== PartToolCall) continue;
    calls.push({
      id: part.toolCallID ?? '',
      name: part.text ?? '',
      arguments: part.toolArguments ?? '',
    });
  }
  return calls;
}

function toolCallParts(calls: ToolCall[]): Part[] {
  return calls.map((call) => ({
    kind: 'tool_call' as const,
    text: call.name,
    toolCallID: call.id,
    toolArguments: call.arguments,
  }));
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
