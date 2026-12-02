/**
 * The streamed answer.
 *
 * The stream owns the whole conversation: it opens a provider stream, and
 * when the model asks for a tool Chyme can run, it runs the tool and asks
 * the provider again. A provider that fails before its stream opens moves
 * the request on to the next model in the chain.
 */

import { buildChain, type Candidate } from './chain';
import { isRecoverable, type Service } from './service';
import {
  type Attempt,
  type ChatRequest,
  ErrAllProvidersFailed,
  type ToolCall,
  type StreamEvent,
} from './types';
import { estimate as estimateCost, type Estimate } from '../pricing/catalog';
import { fetchSameHost, readBounded } from '../providers/http';
import {
  type Event,
  type FinishReason,
  type Message,
  type Part,
  type Stream as ProviderStream,
  type Tool,
  type Usage,
} from '../providers/types';

export class ChatStream {
  private service: Service;
  private userID: string;
  private request: ChatRequest;

  private chain: Candidate[];
  private system: string;
  private messages: Message[];
  private tools: Tool[] | undefined;

  private provider: ProviderStream | null = null;
  private current: Candidate | null = null;
  private candidate = 0;
  private rounds = 0;
  private closed = false;

  private attempts: Attempt[] = [];
  private usage: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  private finishReason: FinishReason | '' = '';
  private pendingTool: ToolCall | null = null;
  private toolArgs = '';
  private contentText = '';

  private constructor(
    service: Service,
    userID: string,
    request: ChatRequest,
    chain: Candidate[],
    system: string,
  ) {
    this.service = service;
    this.userID = userID;
    this.request = request;
    this.chain = chain;
    this.system = system;
    this.messages = [...request.messages];
    this.tools = request.tools;
  }

  /**
   * Open a streamed answer.
   *
   * The provider is chosen and the first call is made before this returns,
   * so a request that cannot be served fails immediately rather than
   * failing halfway through a stream.
   */
  static async open(service: Service, userID: string, request: ChatRequest): Promise<ChatStream> {
    if (!userID.trim()) {
      throw new Error('chyme: an owner is required');
    }
    if (!service.registry) {
      throw new Error('chyme: no provider registry is configured');
    }
    if (!service.credentials) {
      throw new Error('chyme: no credential store is configured');
    }

    const credentials = await service.credentials.list(userID);
    const chain = buildChain(
      { credentials, catalog: service.catalog, registry: service.registry },
      request,
    );
    const system = await service.systemPromptPublic(userID, request);

    const stream = new ChatStream(service, userID, request, chain, system);
    try {
      await stream.openNext();
    } catch (error) {
      stream.closed = true;
      throw error;
    }
    return stream;
  }

  /** The models that were tried. */
  attemptsMade(): Attempt[] {
    return this.attempts;
  }

  combinedUsage(): Usage {
    return this.usage;
  }

  /** Ask a provider for a stream, moving on when one fails. */
  private async openNext(): Promise<void> {
    while (this.candidate < this.chain.length) {
      const candidate = this.chain[this.candidate]!;
      this.candidate += 1;

      try {
        const stream = await this.tryCandidate(candidate);
        this.provider = stream;
        this.current = candidate;
        return;
      } catch (error) {
        if (!isRecoverable(error)) throw error;
      }
    }
    throw new ErrAllProvidersFailed();
  }

  /** Ask the current provider for another stream, after a tool round. */
  private async reopen(): Promise<void> {
    if (!this.current) {
      throw new Error('chyme: there is no provider to continue with');
    }
    const stream = await this.tryCandidate(this.current);
    this.provider = stream;
  }

  /** Ask one provider for a stream. */
  private async tryCandidate(candidate: Candidate): Promise<ProviderStream> {
    const adapter = this.service.registry!.get(candidate.provider);
    const fail = (code: string, message: string): void => {
      this.attempts.push({
        provider: candidate.provider,
        model: candidate.model,
        status: 'failed',
        code,
        message,
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        duration_ms: 0,
      });
    };
    if (!adapter) {
      fail(
        'provider_unsupported',
        `The provider ${JSON.stringify(candidate.provider)} is not supported.`,
      );
      throw providerError(
        candidate.provider,
        `The provider ${JSON.stringify(candidate.provider)} is not supported.`,
        503,
        true,
      );
    }

    let secret: string;
    try {
      secret = await this.service.credentials!.secretFor(
        this.userID,
        candidate.provider,
        candidate.label ?? '',
      );
    } catch {
      fail('credential_missing', `No credential is connected for ${candidate.displayName}.`);
      throw providerError(
        candidate.provider,
        `No credential is connected for ${candidate.displayName}.`,
        401,
        true,
      );
    }

    let init: RequestInit & { url: string };
    try {
      init = await adapter.newRequest(
        { provider: candidate.provider, value: secret },
        {
          model: candidate.model,
          messages: this.messages,
          system: this.system,
          tools: this.tools,
          stream: true,
          temperature: this.request.temperature,
          topP: this.request.topP,
          maxTokens: this.request.maxTokens,
          stop: this.request.stop,
        },
      );
    } catch {
      fail('request_invalid', 'The request could not be built.');
      throw providerError(candidate.provider, 'The request could not be built.', 400, false);
    }

    let response: globalThis.Response;
    try {
      response = await fetchSameHost(init.url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
      });
    } catch {
      fail('provider_unavailable', 'The provider could not be reached.');
      throw providerError(candidate.provider, 'The provider could not be reached.', 503, true);
    }

    if (response.status !== 200) {
      const { body } = await readBounded(response, 8 << 20);
      const normalized = adapter.normalizeError(response, body);
      this.attempts.push({
        provider: candidate.provider,
        model: candidate.model,
        status: 'failed',
        code: normalized.code,
        message: normalized.message,
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        duration_ms: 0,
      });
      throw normalized;
    }

    try {
      return adapter.newStream(response);
    } catch {
      fail('provider_error', 'The provider refused the stream.');
      throw providerError(candidate.provider, 'The provider refused the stream.', 502, true);
    }
  }

  /** The next event of the answer. */
  async next(): Promise<StreamEvent | null> {
    for (;;) {
      if (this.closed) {
        throw new Error('chyme: the stream is closed');
      }

      if (this.provider === null) {
        try {
          await this.reopen();
        } catch (error) {
          this.closed = true;
          throw error;
        }
      }

      const provider = this.provider;
      if (!provider) {
        this.closed = true;
        throw new Error('chyme: there is no provider to continue with');
      }
      const event = await provider.next();
      if (event === null) {
        return this.finish();
      }

      switch (event.kind) {
        case 'text_delta':
          this.contentText += event.text ?? '';
          return { kind: 'text', text: event.text ?? '' };
        case 'tool_call_delta': {
          const call = this.toolDelta(event);
          return { kind: 'tool_call', toolCall: call };
        }
        case 'usage':
          if (event.usage) {
            this.usage.prompt_tokens += event.usage.prompt_tokens;
            this.usage.completion_tokens += event.usage.completion_tokens;
            this.usage.total_tokens += event.usage.total_tokens;
            this.usage.cached_tokens =
              (this.usage.cached_tokens ?? 0) + (event.usage.cached_tokens ?? 0);
          }
          return { kind: 'usage', usage: { ...this.usage } };
        case 'finish':
          this.finishReason = event.finishReason ?? 'stop';
          break;
        case 'error':
          this.closed = true;
          return { kind: 'error', text: 'The provider ended the stream with an error.' };
      }
    }
  }

  /** Collect a tool call out of the provider's deltas. */
  private toolDelta(event: Event): ToolCall {
    const id = event.toolCallID ?? '';
    if (!this.pendingTool || (id && this.pendingTool.id !== id)) {
      this.pendingTool = { id, name: event.text ?? '', arguments: '' };
      this.toolArgs = '';
    }
    if (event.text && this.pendingTool.name === '') {
      this.pendingTool.name = event.text;
    }
    if (event.toolArguments) {
      this.toolArgs += event.toolArguments;
      this.pendingTool.arguments = this.toolArgs;
    }
    return { ...this.pendingTool };
  }

  /** Close the provider stream and hand back the result of the request. */
  private async finish(): Promise<StreamEvent | null> {
    if (this.provider) {
      await this.provider.close();
      this.provider = null;
    }

    if (this.pendingTool) {
      const call = this.pendingTool;
      this.pendingTool = null;
      this.toolArgs = '';

      const { executed, pending } = await this.service.runTools(this.userID, [call]);
      if (executed.length > 0) {
        const executedCall = executed[0]!;
        this.messages.push({ role: 'assistant', content: toolCallParts([executedCall]) });
        this.messages.push({
          role: 'tool',
          content: [
            {
              kind: 'tool_result' as const,
              toolCallID: executedCall.id,
              text: executedCall.result ?? '',
            },
          ],
        });

        this.rounds += 1;
        if (this.rounds >= this.maxRounds()) {
          this.closed = true;
          return { kind: 'finish', finishReason: 'tool_call' };
        }
        return { kind: 'tool_call', toolCall: executedCall };
      }
      if (pending.length > 0) {
        this.closed = true;
        return { kind: 'tool_call', toolCall: pending[0] };
      }
    }

    this.closed = true;
    const reason = this.finishReason || 'stop';
    return { kind: 'finish', finishReason: reason };
  }

  private maxRounds(): number {
    let rounds = this.request.maxToolRounds ?? this.service.defaultMaxToolRounds;
    if (rounds <= 0) rounds = 1;
    return rounds;
  }

  /** Close releases the stream and records usage. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.provider) {
      const provider = this.provider;
      this.provider = null;
      await provider.close();
    }
    await this.recordUsage();
  }

  private async recordUsage(): Promise<void> {
    if (!this.service.usage) return;

    const estimates: Estimate[] = [];
    let cost = 0;
    if (this.current) {
      const estimate = estimateCost(
        this.service.catalog,
        this.current.provider,
        this.current.model,
        {
          prompt_tokens: this.usage.prompt_tokens,
          completion_tokens: this.usage.completion_tokens,
          cached_prompt_tokens: this.usage.cached_tokens ?? 0,
        },
        new Date(this.service.now()),
      );
      if (estimate) {
        estimates.push(estimate);
        cost += estimate.total_cost;
      }
    }

    const status = this.finishReason === 'error' ? 'failed' : 'ok';
    try {
      await this.service.usage.record({
        userID: this.userID,
        provider: this.current?.provider ?? '',
        model: this.current ? `${this.current.provider}/${this.current.model}` : '',
        surface: 'chat',
        status,
        promptTokens: this.usage.prompt_tokens,
        completionTokens: this.usage.completion_tokens,
        latencyMs: 0,
        estimatedCost: cost,
      });
    } catch {
      // The usage record must never fail a request.
    }
  }

  /** The answer accumulated so far — used by non-streaming callers of the stream. */
  text(): string {
    return this.contentText;
  }
}

function toolCallParts(calls: ToolCall[]): Part[] {
  return calls.map((call) => ({
    kind: 'tool_call' as const,
    text: call.name,
    toolCallID: call.id,
    toolArguments: call.arguments,
  }));
}

function providerError(
  provider: string,
  message: string,
  httpStatus: number,
  retryable: boolean,
): Error {
  const err = new Error(`provider_error: ${message}`) as Error & {
    code: string;
    httpStatus: number;
    retryable: boolean;
    provider: string;
  };
  err.name = 'ProviderError';
  err.code =
    httpStatus === 503
      ? 'provider_unavailable'
      : httpStatus === 401
        ? 'authentication_failed'
        : 'provider_error';
  err.httpStatus = httpStatus;
  err.retryable = retryable;
  err.provider = provider;
  return err;
}
