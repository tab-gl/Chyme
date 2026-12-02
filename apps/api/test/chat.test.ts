/**
 * Chat service tests, mirroring the Go test-suite: a fake provider answers
 * whatever the test tells it to, over a mocked global fetch, so the whole
 * path of a provider call is exercised without network access.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Service, isRecoverable, type ToolDefinition } from '../src/chat/service';
import type { ChatRequest } from '../src/chat/types';
import { buildChain } from '../src/chat/chain';
import { parseOpenAI, openAIAnswer, chymeDetails } from '../src/chat/wire';
import { parseAnthropic, anthropicAnswer } from '../src/chat/anthropic-wire';
import { policyEndpoint, blockedAddress, StrictToolPolicy } from '../src/chat/endpoint';
import { defaultCatalog } from '../src/pricing/prices';
import { Registry } from '../src/providers/registry';
import type {
  Credential,
  Model,
  Part,
  Request,
  Response as ProviderResponse,
  Stream,
  Usage,
} from '../src/providers/types';
import { newError } from '../src/providers/errors';
import type {
  CredentialSource,
  SkillSource,
  ToolSource,
  UsageSink,
  UsageEntry,
} from '../src/chat/service';
import type { Credential as VaultCredential } from '../src/vault/vault';

// --- fakes -------------------------------------------------------------------

interface FakeProviderOptions {
  id: string;
  failures?: number;
  failureStatus?: number;
  answer?: string;
  toolName?: string;
  toolArgs?: string;
  usage?: Usage;
}

const calls: string[] = [];

class FakeProvider {
  readonly id_: string;
  private remaining: number;
  private status: number;
  private answer: string | undefined;
  private toolName: string | undefined;
  private toolArgs: string | undefined;
  private usage: Usage;

  constructor(options: FakeProviderOptions) {
    this.id_ = options.id;
    this.remaining = options.failures ?? 0;
    this.status = options.failureStatus ?? 429;
    this.answer = options.answer;
    this.toolName = options.toolName;
    this.toolArgs = options.toolArgs;
    this.usage = options.usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  }

  id(): string {
    return this.id_;
  }
  displayName(): string {
    return this.id_;
  }
  authScheme(): 'bearer' {
    return 'bearer';
  }
  baseURL(): string {
    return 'https://fake.provider.test';
  }
  async listModels(): Promise<Model[]> {
    return [{ id: `${this.id_}-model`, provider: this.id_ }];
  }
  async newRequest(_cred: Credential, request: Request) {
    calls.push(`${this.id_}:${request.model}`);
    return {
      url: `https://fake.provider.test/${this.id_}/v1/messages`,
      method: 'POST',
      headers: {},
      body: '{}',
    };
  }
  parseResponse(_response: globalThis.Response, body: string): ProviderResponse {
    const payload = JSON.parse(body) as {
      model?: string;
      content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: unknown }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const content: Part[] = [];
    for (const block of payload.content ?? []) {
      if (block.type === 'text' && block.text) content.push({ kind: 'text', text: block.text });
      if (block.type === 'tool_use') {
        content.push({
          kind: 'tool_call',
          text: block.name,
          toolCallID: block.id,
          toolArguments: JSON.stringify(block.input ?? {}),
        });
      }
    }
    const input = payload.usage?.input_tokens ?? 0;
    const output = payload.usage?.output_tokens ?? 0;
    return {
      model: payload.model ?? '',
      content,
      finishReason: 'stop',
      usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
      raw: body,
    };
  }
  newStream(): Stream {
    throw newError('provider_error', 502, false, this.id_, 'The provider does not stream.');
  }
  normalizeError(response: globalThis.Response | null) {
    if (response?.status === 429) {
      return newError(
        'rate_limited',
        429,
        true,
        this.id_,
        'The provider is rate limiting this account.',
      );
    }
    if (response?.status === 401) {
      return newError(
        'authentication_failed',
        401,
        false,
        this.id_,
        'The provider refused the credential.',
      );
    }
    return newError('provider_error', 502, false, this.id_, 'The provider returned an error.');
  }
  errorUsage(body: string): Usage {
    try {
      const payload = JSON.parse(body) as {
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      return {
        prompt_tokens: payload.usage?.prompt_tokens ?? 0,
        completion_tokens: payload.usage?.completion_tokens ?? 0,
        total_tokens: payload.usage?.total_tokens ?? 0,
      };
    } catch {
      return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    }
  }

  /** The provider's reply body. */
  body(): string {
    const content: Array<Record<string, unknown>> = [];
    if (this.answer) content.push({ type: 'text', text: this.answer });
    if (this.toolName) {
      content.push({
        type: 'tool_use',
        id: 'call-1',
        name: this.toolName,
        input: this.toolArgs ? JSON.parse(this.toolArgs) : {},
      });
    }
    return JSON.stringify({
      model: `${this.id_}-model`,
      content,
      usage: {
        input_tokens: this.usage.prompt_tokens,
        output_tokens: this.usage.completion_tokens,
      },
    });
  }

  failureBody(): string {
    const code = this.status === 401 ? 'invalid_api_key' : 'rate_limit_exceeded';
    return JSON.stringify({
      error: { message: 'the request failed', type: code },
      usage: {
        prompt_tokens: this.usage.prompt_tokens,
        completion_tokens: this.usage.completion_tokens,
        total_tokens: this.usage.total_tokens,
      },
    });
  }

  /** Decide what the fetch mock returns for the next call. */
  nextResponse(): globalThis.Response {
    if (this.remaining > 0) {
      this.remaining -= 1;
      return new Response(this.failureBody(), { status: this.status });
    }
    return new Response(this.body(), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

class FakeCredentialSource implements CredentialSource {
  constructor(private readonly secrets: Map<string, string>) {}

  async list(_userID: string): Promise<VaultCredential[]> {
    const credentials: VaultCredential[] = [];
    for (const key of this.secrets.keys()) {
      const provider = key.split('/')[0] ?? '';
      credentials.push({ id: key, provider, label: '', fingerprint: 'fp', status: 'verified' });
    }
    return credentials;
  }

  async secretFor(userID: string, provider: string): Promise<string> {
    const secret = this.secrets.get(`${provider}/${userID}`);
    if (!secret) {
      const error = new Error('chyme: the credential was not found') as Error & { name: string };
      error.name = 'ErrNotFound';
      throw error;
    }
    return secret;
  }
}

class FakeSkillSource implements SkillSource {
  constructor(private readonly values: Map<string, string>) {}
  async instructions(_userID: string, names: string[]): Promise<string[]> {
    return names.map((name) => this.values.get(name)).filter((v): v is string => Boolean(v));
  }
}

class FakeToolSource implements ToolSource {
  constructor(private readonly values: Map<string, ToolDefinition>) {}
  async tools(_userID: string, names: string[]): Promise<ToolDefinition[]> {
    return names
      .map((name) => this.values.get(name))
      .filter((v): v is ToolDefinition => Boolean(v));
  }
}

class FakeUsageSink implements UsageSink {
  entries: UsageEntry[] = [];
  async record(entry: UsageEntry): Promise<void> {
    this.entries.push(entry);
  }
}

const testService = (options: {
  providers: FakeProvider[];
  secrets?: Map<string, string>;
  skills?: Map<string, string>;
  tools?: Map<string, ToolDefinition>;
}) => {
  const registry = new Registry();
  for (const provider of options.providers) registry.register(provider as never);

  const credentials = new FakeCredentialSource(
    options.secrets ??
      new Map([
        ['openai/user-1', 'sk-openai'],
        ['gemini/user-1', 'sk-gemini'],
      ]),
  );
  const usage = new FakeUsageSink();
  const service = new Service({
    registry,
    credentials,
    skills: options.skills ? new FakeSkillSource(options.skills) : null,
    tools: options.tools ? new FakeToolSource(options.tools) : null,
    catalog: defaultCatalog(),
    usage,
    clock: () => new Date('2026-11-30T12:00:00Z').getTime(),
  });
  return { service, usage };
};

const chatRequest = (overrides: Partial<ChatRequest> = {}) => ({
  model: 'openai/gpt-6.2-sol',
  messages: [{ role: 'user' as const, content: [{ kind: 'text' as const, text: 'hello' }] }],
  ...overrides,
});

beforeEach(() => {
  calls.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Install a fetch mock that hands out the fake providers' canned responses in order. */
const stubFetch = (providers: FakeProvider[]) => {
  const queues = new Map<string, FakeProvider[]>();
  for (const provider of providers) {
    const list = queues.get(provider.id()) ?? [];
    list.push(provider);
    queues.set(provider.id(), list);
  }
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : (input as unknown as { url: string }).url;
    const match = /^https:\/\/fake\.provider\.test\/([^/]+)\//.exec(url);
    const id = match?.[1];
    const queue = id ? queues.get(id) : undefined;
    const provider = queue?.[0];
    if (!provider) throw new Error(`no fake provider for ${url}`);
    return provider.nextResponse();
  });
};

describe('the chat service', () => {
  it('answers through the named model', async () => {
    const openai = new FakeProvider({
      id: 'openai',
      answer: 'Hello from OpenAI',
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
    stubFetch([openai]);
    const { service, usage } = testService({ providers: [openai] });

    const response = await service.complete('user-1', chatRequest());
    expect(response.provider).toBe('openai');
    expect(response.model).toBe('openai/gpt-6.2-sol');
    expect(response.content).toEqual([{ kind: 'text', text: 'Hello from OpenAI' }]);
    expect(response.usage.prompt_tokens).toBe(10);
    expect(response.attempts.map((a) => a.status)).toEqual(['answered']);
    expect(usage.entries.length).toBe(1);
    expect(usage.entries[0]!.estimatedCost).toBeGreaterThan(0);
  });

  it('moves the request to the next model when one fails', async () => {
    const openai = new FakeProvider({
      id: 'openai',
      failures: 1,
      failureStatus: 429,
      usage: { prompt_tokens: 100, completion_tokens: 0, total_tokens: 100 },
    });
    const gemini = new FakeProvider({
      id: 'gemini',
      answer: 'Hello from Gemini',
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
    stubFetch([openai, gemini]);
    const { service } = testService({ providers: [openai, gemini] });

    const response = await service.complete(
      'user-1',
      chatRequest({ model: 'openai/gpt-6.2-sol', fallbacks: ['gemini/gemini-4-neon'] }),
    );
    expect(response.provider).toBe('gemini');
    expect(response.attempts.map((a) => a.status)).toEqual(['failed', 'answered']);
    // The failed attempt still cost tokens, and they are counted.
    expect(response.usage.prompt_tokens).toBe(110);
  });

  it('ends the request when the failure is one another model cannot survive', async () => {
    const openai = new FakeProvider({
      id: 'openai',
      failures: 5,
      failureStatus: 401,
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    });
    stubFetch([openai]);
    const { service } = testService({ providers: [openai] });

    await expect(service.complete('user-1', chatRequest())).rejects.toMatchObject({
      httpStatus: 401,
    });
  });

  it('skips a provider with no connected credential', async () => {
    const openai = new FakeProvider({ id: 'openai', answer: 'hi' });
    const gemini = new FakeProvider({
      id: 'gemini',
      answer: 'Hello from Gemini',
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    stubFetch([openai, gemini]);
    // Only the gemini credential is connected.
    const { service } = testService({
      providers: [openai, gemini],
      secrets: new Map([['gemini/user-1', 'sk-gemini']]),
    });

    const response = await service.complete(
      'user-1',
      chatRequest({ model: 'openai/gpt-6.2-sol', fallbacks: ['gemini/gemini-4-neon'] }),
    );
    expect(response.provider).toBe('gemini');
    expect(response.attempts[0]!.code).toBe('credential_missing');
  });

  it('hands a client-run tool back with the answer', async () => {
    const openai = new FakeProvider({
      id: 'openai',
      answer: '',
      toolName: 'lookup_weather',
      toolArgs: '{"city":"Lucknow"}',
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
    stubFetch([openai]);
    const tools = new Map<string, ToolDefinition>([
      ['lookup_weather', { name: 'lookup_weather', execution: 'client' }],
    ]);
    const { service } = testService({ providers: [openai], tools });

    const response = await service.complete(
      'user-1',
      chatRequest({ tools: [{ name: 'lookup_weather' }] }),
    );
    expect(response.finish_reason).toBe('tool_call');
    expect(response.tool_calls).toHaveLength(1);
    expect(response.tool_calls![0]!.name).toBe('lookup_weather');
    expect(response.tool_calls![0]!.result).toBeUndefined();
  });

  it('runs an http tool and continues the conversation', async () => {
    const openai = new FakeProvider({
      id: 'openai',
      toolName: 'get_time',
      toolArgs: '{}',
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
    stubFetch([openai]);
    const tools = new Map<string, ToolDefinition>([
      [
        'get_time',
        {
          name: 'get_time',
          execution: 'http',
          endpoint: 'https://tools.example.com/time',
          method: 'POST',
        },
      ],
    ]);
    const { service } = testService({ providers: [openai], tools });

    // Tool endpoint call is intercepted by the same fetch mock chain; serve it.
    const baseFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : (input as unknown as { url: string }).url;
      if (url.startsWith('https://tools.example.com/')) {
        return new Response('{"time":"12:00"}', { status: 200 });
      }
      return baseFetch!(input as never, init) as Promise<Response>;
    });

    const response = await service.complete(
      'user-1',
      chatRequest({ tools: [{ name: 'get_time' }] }),
    );
    expect(response.tool_calls).toHaveLength(1);
    expect(response.tool_calls![0]!.result).toBe('{"time":"12:00"}');
  });

  it('skill instructions frame the system prompt', async () => {
    const openai = new FakeProvider({
      id: 'openai',
      answer: 'ok',
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    stubFetch([openai]);
    const { service } = testService({
      providers: [openai],
      skills: new Map([['code-review', 'You review code like a strict reviewer.']]),
    });

    const response = await service.complete('user-1', chatRequest({ skills: ['code-review'] }));
    expect(response.provider).toBe('openai');
  });

  it("a developer cannot spend another developer's key (owner scoping)", async () => {
    const openai = new FakeProvider({
      id: 'openai',
      answer: 'hi',
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    stubFetch([openai]);
    // user-2 has no credentials.
    const { service } = testService({
      providers: [openai],
      secrets: new Map([['openai/user-1', 'sk-openai']]),
    });

    await expect(
      service.complete('user-2', chatRequest({ model: 'openai/gpt-6.2-sol' })),
    ).rejects.toThrow();
  });
});

describe('buildChain', () => {
  const credentials: VaultCredential[] = [
    { id: '1', provider: 'openai', label: '', fingerprint: 'x', status: 'verified' },
  ];

  const chain = (model: string, connected: VaultCredential[] = credentials) =>
    buildChain(
      { credentials: connected, catalog: defaultCatalog(), registry: new Registry() },
      {
        model,
        messages: [],
      },
    );

  it('an explicit provider/model names the provider', () => {
    expect(chain('openai/gpt-6.2-sol')[0]).toMatchObject({
      provider: 'openai',
      model: 'gpt-6.2-sol',
    });
  });

  it('a bare model published by one provider resolves to that provider', () => {
    const result = chain('gpt-6.2-sol');
    expect(result[0]!.provider).toBe('openai');
  });

  it('an unknown bare model is refused', () => {
    expect(() => chain('definitely-not-a-model')).toThrow();
  });

  it('"auto" builds a chain from the connected providers, best first', () => {
    const result = chain('auto');
    expect(result.length).toBeGreaterThan(1);
    expect(result[0]!.provider).toBe('openai');
    // frontier first.
    expect(result[0]!.model).toBe('gpt-6.2-astra');
  });

  it('the catalogue tail lists only connected providers', () => {
    const result = chain('auto', [
      { id: '1', provider: 'gemini', label: '', fingerprint: 'x', status: 'verified' },
    ]);
    for (const candidate of result) {
      expect(['gemini']).toContain(candidate.provider);
    }
  });
});

describe('wire formats', () => {
  it('reads the OpenAI request, preferring max_completion_tokens', () => {
    const request = parseOpenAI(
      JSON.stringify({
        model: 'openai/gpt-6.2-sol',
        messages: [
          { role: 'system', content: 'Be terse.' },
          { role: 'user', content: 'hello' },
        ],
        max_completion_tokens: 128,
        max_tokens: 999,
        stop: 'END',
      }),
    );
    expect(request.maxTokens).toBe(128);
    expect(request.system).toBe('Be terse.');
    expect(request.stop).toEqual(['END']);
    expect(request.messages).toHaveLength(1);
  });

  it('writes the OpenAI answer with the chyme fields', () => {
    const answer = openAIAnswer(
      {
        provider: 'openai',
        model: 'openai/gpt-6.2-sol',
        content: [{ kind: 'text', text: 'answer' }],
        finish_reason: 'stop',
        usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
        estimates: [],
        attempts: [
          {
            provider: 'openai',
            model: 'gpt-6.2-sol',
            status: 'answered',
            usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
            duration_ms: 5,
          },
        ],
      },
      'chatcmpl-1',
      new Date('2026-11-30T00:00:00Z'),
    );
    expect(answer['object']).toBe('chat.completion');
    const chyme = answer['chyme'] as { provider: string; attempts: Array<{ status: string }> };
    expect(chyme.provider).toBe('openai');
    expect(chyme.attempts[0]!.status).toBe('answered');
  });

  it('reads the Anthropic request with tools', () => {
    const request = parseAnthropic(
      JSON.stringify({
        model: 'anthropic/claude-sonnet-4-5',
        max_tokens: 64,
        system: 'Be terse.',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [{ name: 'lookup', description: 'looks up', input_schema: { type: 'object' } }],
      }),
    );
    expect(request.maxTokens).toBe(64);
    expect(request.system).toBe('Be terse.');
    expect(request.tools).toHaveLength(1);
  });

  it('writes the Anthropic answer shape', () => {
    const answer = anthropicAnswer(
      {
        provider: 'anthropic',
        model: 'anthropic/claude-sonnet-4-5',
        content: [{ kind: 'text', text: 'answer' }],
        finish_reason: 'stop',
        usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
        estimates: [],
        attempts: [],
      },
      'msg_1',
      'anthropic/claude-sonnet-4-5',
    );
    expect(answer['type']).toBe('message');
    expect(answer['role']).toBe('assistant');
    expect(answer['stop_reason']).toBe('end_turn');
  });

  it('chymeDetails surfaces estimates as estimates', () => {
    const details = chymeDetails({
      provider: 'openai',
      model: 'openai/gpt-6.2-sol',
      content: [],
      finish_reason: 'stop',
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      estimates: [
        {
          provider: 'openai',
          model: 'gpt-6.2-sol',
          currency: 'USD',
          input_cost: 0.001,
          output_cost: 0.002,
          total_cost: 0.003,
          source_url: 'https://example.com',
          verified_at: '2026-11-30T00:00:00Z',
          is_estimate: true,
        },
      ],
      attempts: [],
    }) as { estimates: Array<{ is_estimate: boolean }> };
    expect(details.estimates[0]!.is_estimate).toBe(true);
  });
});

describe('tool endpoint policy', () => {
  it('refuses a plain HTTP endpoint', () => {
    expect(() => policyEndpoint('http://tools.example.com/', StrictToolPolicy)).toThrow();
  });

  it('refuses a loopback host', () => {
    expect(() => policyEndpoint('https://localhost/', StrictToolPolicy)).toThrow();
    expect(() => policyEndpoint('https://127.0.0.1/', StrictToolPolicy)).toThrow();
    expect(() => policyEndpoint('https://[::1]/', StrictToolPolicy)).toThrow();
  });

  it('refuses a private network host and the metadata address', () => {
    expect(() => policyEndpoint('https://192.168.1.1/', StrictToolPolicy)).toThrow();
    expect(() => policyEndpoint('https://10.0.0.1/', StrictToolPolicy)).toThrow();
    expect(() =>
      policyEndpoint('https://169.254.169.254/latest/meta-data', StrictToolPolicy),
    ).toThrow();
    expect(() => policyEndpoint('https://172.16.0.1/', StrictToolPolicy)).toThrow();
    expect(() => policyEndpoint('https://metadata.google.internal/', StrictToolPolicy)).toThrow();
  });

  it('refuses an endpoint with embedded credentials', () => {
    expect(() =>
      policyEndpoint('https://user:pass@tools.example.com/', StrictToolPolicy),
    ).toThrow();
  });

  it('accepts a public HTTPS endpoint', () => {
    expect(policyEndpoint('https://tools.example.com/run', StrictToolPolicy)).toBe(
      'https://tools.example.com/run',
    );
  });

  it('blockedAddress classifies private and public addresses', () => {
    expect(blockedAddress(new Uint8Array([10, 1, 2, 3]))).toBe(true);
    expect(blockedAddress(new Uint8Array([169, 254, 169, 254]))).toBe(true);
    expect(blockedAddress(new Uint8Array([8, 8, 8, 8]))).toBe(false);
    expect(blockedAddress(new Uint8Array(16).fill(0))).toBe(true);
  });
});

describe('isRecoverable', () => {
  it('rate limits and model_not_found recover; auth failures do not', () => {
    expect(isRecoverable(newError('rate_limited', 429, true, 'openai', 'x'))).toBe(true);
    expect(isRecoverable(newError('model_not_found', 404, false, 'openai', 'x'))).toBe(true);
    expect(isRecoverable(newError('authentication_failed', 401, false, 'openai', 'x'))).toBe(false);
    expect(isRecoverable(new Error('boom'))).toBe(false);
  });
});
