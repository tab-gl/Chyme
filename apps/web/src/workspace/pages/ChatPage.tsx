/**
 * Chyme Chat.
 *
 * One conversation across every provider the developer has connected. The
 * model picker lists what the registry publishes; the answer arrives either
 * as a stream (text only, live) or as one response (with the full Chyme
 * accounting: which provider answered, what the failed attempts cost, and
 * what it cost, as an estimate).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { HStack, VStack } from '@astryxdesign/core/Stack';

import { ChatDotsIcon } from '@solar-icons/react/bold/chat-dots';
import { ArrowUpIcon } from '@solar-icons/react/bold/arrow-up';
import { TrashBinTrashIcon } from '@solar-icons/react/bold/trash-bin-trash';
import { AltArrowDownIcon } from '@solar-icons/react/bold/alt-arrow-down';

import {
  ApiError,
  type ChatCompletionRequest,
  type ChatMessage,
  type ChymeAttempt,
  type ChymeEstimate,
  type ChymeDetails,
  type ModelsResponse,
  type Skill,
} from '@chyme/shared';

import { chatCompletion, getModels, listSkills, streamChatCompletion } from '../../lib/api';
import { PageHeader } from '../PageHeader';
import { RequireAuth } from '../RequireAuth';
import type { AppRoute } from '../../app/router';

const STORAGE_KEY = 'chyme.chat.v1';
const SETTINGS_KEY = 'chyme.chat.settings.v1';

/** Generation settings, persisted in the browser. */
interface GenerationSettings {
  systemPrompt: string;
  temperature: string;
  maxTokens: string;
  skills: string[];
}

function loadSettings(): GenerationSettings {
  const fallback: GenerationSettings = {
    systemPrompt: '',
    temperature: '',
    maxTokens: '',
    skills: [],
  };
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<GenerationSettings>;
    return {
      systemPrompt: typeof parsed.systemPrompt === 'string' ? parsed.systemPrompt : '',
      temperature: typeof parsed.temperature === 'string' ? parsed.temperature : '',
      maxTokens: typeof parsed.maxTokens === 'string' ? parsed.maxTokens : '',
      skills: Array.isArray(parsed.skills)
        ? parsed.skills.filter((name) => typeof name === 'string')
        : [],
    };
  } catch {
    return fallback;
  }
}

/** A turn of the conversation, as persisted in the browser. */
interface Turn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** How the answer was produced, when Chyme reported it. */
  meta?: {
    provider?: string;
    attempts?: ChymeAttempt[];
    estimates?: ChymeEstimate[];
    durationMs?: number;
    streamed?: boolean;
  };
  /** Tools the assistant asked for, if any. */
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
  /** Error attached to this turn, when the request failed. */
  error?: string;
}

interface ChatPageProps {
  onNavigate: (path: AppRoute) => void;
}

/**
 * ChatPage is the conversation surface.
 */
export function ChatPage({ onNavigate }: ChatPageProps) {
  return (
    <RequireAuth purpose="the conversation">
      {(token) => <ChatPanel token={token} onNavigate={onNavigate} />}
    </RequireAuth>
  );
}

function ChatPanel({ token, onNavigate }: { token: string } & ChatPageProps) {
  const [turns, setTurns] = useState<Turn[]>(() => loadTurns());
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState('auto');
  const [streaming, setStreaming] = useState(true);
  const [registry, setRegistry] = useState<ModelsResponse | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [settings, setSettings] = useState<GenerationSettings>(() => loadSettings());
  const [availableSkills, setAvailableSkills] = useState<Skill[] | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getModels({ signal: controller.signal }).then(
      (payload) => setRegistry(payload),
      () => setRegistry(null),
    );
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void listSkills(token, { signal: controller.signal }).then(
      (skills) => setAvailableSkills(skills),
      () => setAvailableSkills([]),
    );
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Settings are optional; ignore storage failures.
    }
  }, [settings]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(turns.slice(-40)));
    } catch {
      // Storage full or unavailable: the conversation simply is not persisted.
    }
  }, [turns]);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [turns]);

  const modelOptions = useMemo(() => {
    const options: Array<{ value: string; label: string }> = [
      { value: 'auto', label: 'auto — best available' },
    ];
    const seen = new Set<string>();
    for (const price of registry?.models ?? []) {
      const value = `${price.provider}/${price.model}`;
      if (!seen.has(value) && price.modality === 'text') {
        seen.add(value);
        options.push({ value, label: value });
      }
    }
    return options;
  }, [registry]);

  const buildRequest = useCallback(
    (history: ChatMessage[]): ChatCompletionRequest => {
      const body: ChatCompletionRequest = {
        model: model === 'auto' ? 'auto' : model,
        messages: history,
      };
      const system = settings.systemPrompt.trim();
      if (system) {
        body.system = system;
      }
      const temperature = Number(settings.temperature);
      if (settings.temperature.trim() !== '' && Number.isFinite(temperature)) {
        body.temperature = Math.min(2, Math.max(0, temperature));
      }
      const maxTokens = Number(settings.maxTokens);
      if (settings.maxTokens.trim() !== '' && Number.isFinite(maxTokens) && maxTokens > 0) {
        body.max_tokens = Math.trunc(maxTokens);
      }
      if (settings.skills.length > 0) {
        body.skills = settings.skills;
      }
      return body;
    },
    [model, settings],
  );

  const send = useCallback(
    async (text: string) => {
      const prompt = text.trim();
      if (prompt.length === 0 || busy) {
        return;
      }
      setDraft('');
      setBusy(true);

      const history: ChatMessage[] = [
        ...turns
          .filter((turn) => turn.error === undefined)
          .map((turn) => ({ role: turn.role, content: turn.content }) as ChatMessage),
        { role: 'user', content: prompt },
      ];

      setTurns((current) => [
        ...current,
        { id: crypto.randomUUID(), role: 'user', content: prompt },
      ]);

      const started = Date.now();

      if (streaming) {
        const id = crypto.randomUUID();
        setTurns((current) => [
          ...current,
          { id, role: 'assistant', content: '', meta: { streamed: true } },
        ]);
        const controller = new AbortController();
        abortRef.current = controller;

        let accumulated = '';
        const accumulatedCalls = new Map<number, { id: string; name: string; arguments: string }>();
        let toolCalls: Turn['toolCalls'];
        let failure: string | undefined;
        try {
          for await (const event of streamChatCompletion(token, buildRequest(history), {
            signal: controller.signal,
          })) {
            if (event === '[DONE]') {
              break;
            }
            if ('error' in event) {
              failure = event.error.message;
              break;
            }
            for (const choice of event.choices) {
              const delta = choice.delta;
              if (delta?.content) {
                accumulated += delta.content;
                const snapshot = accumulated;
                setTurns((current) =>
                  current.map((turn) => (turn.id === id ? { ...turn, content: snapshot } : turn)),
                );
              }
              if (delta?.tool_calls) {
                for (const call of delta.tool_calls) {
                  const index = call.index ?? 0;
                  accumulatedCalls.set(index, {
                    id: call.id ?? accumulatedCalls.get(index)?.id ?? '',
                    name: call.function?.name ?? accumulatedCalls.get(index)?.name ?? '',
                    arguments:
                      call.function?.arguments ?? accumulatedCalls.get(index)?.arguments ?? '',
                  });
                }
                toolCalls = [...accumulatedCalls.entries()]
                  .sort(([a], [b]) => a - b)
                  .map(([, call]) => call);
              }
            }
          }
          const durationMs = Date.now() - started;
          setTurns((current) =>
            current.map((turn) =>
              turn.id === id
                ? {
                    ...turn,
                    content: accumulated || '(the answer arrived empty)',
                    ...(toolCalls ? { toolCalls } : {}),
                    meta: { streamed: true, durationMs },
                    ...(failure ? { error: failure } : {}),
                  }
                : turn,
            ),
          );
        } catch (error) {
          const message = describeError(error, model);
          setTurns((current) =>
            current.map((turn) => (turn.id === id ? { ...turn, error: message } : turn)),
          );
        } finally {
          abortRef.current = null;
          setBusy(false);
        }
        return;
      }

      // Non-streaming: full Chyme accounting in one response.
      try {
        const completion = await chatCompletion(token, buildRequest(history));
        const choice = completion.choices[0];
        const message = choice?.message;
        const content = message?.content ?? '';
        const chyme: ChymeDetails | undefined = completion.chyme;
        const toolCalls = message?.tool_calls?.map((call) => ({
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        }));
        setTurns((current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            content:
              content || (toolCalls?.length ? '(the model asked for a tool)' : '(empty answer)'),
            ...(toolCalls ? { toolCalls } : {}),
            meta: {
              durationMs: Date.now() - started,
              ...(chyme?.provider ? { provider: chyme.provider } : {}),
              ...(chyme?.attempts ? { attempts: chyme.attempts } : {}),
              ...(chyme?.estimates ? { estimates: chyme.estimates } : {}),
            },
          },
        ]);
      } catch (error) {
        setTurns((current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            content: '',
            error: describeError(error, model),
          },
        ]);
      } finally {
        setBusy(false);
      }
    },
    [buildRequest, busy, streaming, token, turns, model],
  );

  const stop = () => {
    abortRef.current?.abort();
  };

  const clear = () => {
    setTurns([]);
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore.
    }
  };

  return (
    <div className="flex h-[calc(100dvh-3rem)] min-h-[30rem] flex-col gap-4">
      <PageHeader
        section="Chat"
        title="One conversation, every provider"
        description="Answers route through the model you pick — or through the best one connected, when it fails over."
        onNavigate={(path) => onNavigate(path)}
        actions={
          <HStack gap={2} vAlign="center">
            <Switch label="Stream" value={streaming} onChange={(value) => setStreaming(value)} />
            <Button
              label="New chat"
              variant="ghost"
              size="sm"
              icon={<TrashBinTrashIcon size={16} aria-hidden />}
              clickAction={() => clear()}
            />
          </HStack>
        }
      />

      <Card padding={0} height="100%">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-y-auto scroll-smooth px-4 py-4 sm:px-6"
            aria-live="polite"
          >
            {turns.length === 0 ? (
              <ConversationEmptyState onSuggest={(suggestion) => void send(suggestion)} />
            ) : (
              <VStack gap={4}>
                {turns.map((turn) => (
                  <ChatTurn key={turn.id} turn={turn} />
                ))}
                {busy && streaming ? (
                  <div className="text-xs text-[var(--color-text-disabled)]">Streaming…</div>
                ) : null}
              </VStack>
            )}
          </div>

          <div className="border-t border-[var(--color-border)] p-3 sm:p-4">
            <HStack gap={2} vAlign="center" hAlign="between" className="mb-3">
              <div className="min-w-0 flex-1 max-w-xs">
                <Selector
                  label="Model"
                  options={modelOptions}
                  value={model}
                  onChange={(value) => value && setModel(value)}
                  hasSearch
                  searchPlaceholder="Search models…"
                />
              </div>
              <Button
                label="Advanced"
                variant="ghost"
                size="sm"
                icon={<AltArrowDownIcon size={16} aria-hidden />}
                clickAction={() => setAdvancedOpen((open) => !open)}
              />
            </HStack>

            {advancedOpen ? (
              <div className="mb-3 rounded-[var(--radius-container)] border border-[var(--color-border)] bg-[var(--color-background-muted)] p-3">
                <VStack gap={3}>
                  <TextArea
                    label="System instructions"
                    value={settings.systemPrompt}
                    onChange={(value) =>
                      setSettings((current) => ({ ...current, systemPrompt: value }))
                    }
                    placeholder="You are a crisp, senior reviewer…"
                    rows={2}
                  />
                  <HStack gap={3} wrap="wrap" vAlign="end">
                    <div className="w-28">
                      <TextInput
                        label="Temperature"
                        placeholder="Default"
                        value={settings.temperature}
                        onChange={(value) =>
                          setSettings((current) => ({ ...current, temperature: value }))
                        }
                        inputMode="decimal"
                      />
                    </div>
                    <div className="w-32">
                      <TextInput
                        label="Max tokens"
                        placeholder="Default"
                        value={settings.maxTokens}
                        onChange={(value) =>
                          setSettings((current) => ({ ...current, maxTokens: value }))
                        }
                        inputMode="numeric"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <Text type="supporting" color="secondary">
                        Blank fields keep the provider default. Settings are remembered on this
                        device.
                      </Text>
                    </div>
                  </HStack>
                  <SkillPicker
                    available={availableSkills}
                    selected={settings.skills}
                    onChange={(skills) => setSettings((current) => ({ ...current, skills }))}
                  />
                </VStack>
              </div>
            ) : null}
            <HStack gap={2} vAlign="end">
              <div
                className="min-w-0 flex-1"
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void send(draft);
                  }
                }}
              >
                <TextArea
                  label="Message"
                  isLabelHidden
                  value={draft}
                  onChange={setDraft}
                  placeholder="Ask anything — Shift+Enter for a new line"
                  rows={2}
                />
              </div>
              {busy ? (
                <Button label="Stop" variant="secondary" clickAction={() => stop()} />
              ) : (
                <Button
                  label="Send"
                  variant="primary"
                  icon={<ArrowUpIcon size={18} aria-hidden />}
                  clickAction={() => send(draft)}
                  isDisabled={draft.trim().length === 0}
                />
              )}
            </HStack>
          </div>
        </div>
      </Card>
    </div>
  );
}

function ChatTurn({ turn }: { turn: Turn }) {
  const isUser = turn.role === 'user';

  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[var(--color-accent)] px-4 py-2.5 text-[var(--color-on-accent)] sm:max-w-[75%]">
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{turn.content}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex justify-start">
      <div className="max-w-[85%] sm:max-w-[75%]">
        <div className="rounded-2xl rounded-bl-md border border-[var(--color-border)] bg-[var(--color-background-card)] px-4 py-3">
          {turn.content ? (
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--color-text-primary)]">
              {turn.content}
            </p>
          ) : null}
          {turn.toolCalls && turn.toolCalls.length > 0 ? (
            <div className="mt-2 space-y-2">
              {turn.toolCalls.map((call) => (
                <div
                  key={call.id}
                  className="rounded-lg border border-[var(--color-border)] bg-[var(--color-background-body)] p-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <code className="text-xs font-semibold text-[var(--color-text-primary)]">
                      {call.name}
                    </code>
                    <Badge variant="neutral" label="tool call" />
                  </div>
                  <pre className="mt-1.5 overflow-x-auto text-[0.7rem] leading-snug text-[var(--color-text-secondary)]">
                    {prettyArguments(call.arguments)}
                  </pre>
                </div>
              ))}
            </div>
          ) : null}
          {turn.error ? (
            <p className="mt-1 text-xs text-[var(--color-text-error)]" role="alert">
              {turn.error}
            </p>
          ) : null}
        </div>
        <TurnMeta turn={turn} />
      </div>
    </div>
  );
}

function TurnMeta({ turn }: { turn: Turn }) {
  const meta = turn.meta;
  if (!meta) {
    return null;
  }
  const estimates = meta.estimates?.filter((estimate) => estimate.is_estimate) ?? [];
  const totalCost = estimates.reduce((sum, estimate) => sum + estimate.total_cost, 0);
  const failedAttempts = meta.attempts?.filter((attempt) => attempt.status === 'failed') ?? [];

  const details: string[] = [];
  if (meta.provider) {
    details.push(`via ${meta.provider}`);
  }
  if (meta.durationMs !== undefined) {
    details.push(`${(meta.durationMs / 1000).toFixed(1)}s`);
  }
  if (estimates.length > 0) {
    details.push(`est. $${totalCost.toFixed(4)}`);
  }

  if (details.length === 0 && failedAttempts.length === 0) {
    return null;
  }

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2 px-1">
      {details.length > 0 ? (
        <span className="text-[0.7rem] text-[var(--color-text-disabled)]">
          {details.join(' · ')}
        </span>
      ) : null}
      {failedAttempts.length > 0 ? (
        <Badge
          variant="warning"
          label={`failover: ${failedAttempts.map((attempt) => attempt.provider).join(', ')} → ${meta.provider ?? 'next'}`}
        />
      ) : null}
    </div>
  );
}

function ConversationEmptyState({ onSuggest }: { onSuggest: (suggestion: string) => void }) {
  const suggestions = [
    'Explain envelope encryption in one paragraph.',
    'Draft a release note for a command-line tool.',
    'Review this SQL for a missing index: SELECT * FROM orders WHERE email = $1',
  ];
  return (
    <div className="mx-auto flex h-full max-w-lg flex-col items-center justify-center gap-5 py-10 text-center">
      <span className="flex size-12 items-center justify-center rounded-2xl border border-[var(--color-border)] bg-[var(--color-background-muted)]">
        <ChatDotsIcon size={22} aria-hidden />
      </span>
      <div>
        <p className="text-base font-semibold text-[var(--color-text-primary)]">
          Ask the first question
        </p>
        <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
          Chyme resolves the model, fails over when a provider cannot answer, and keeps one honest
          ledger of what it cost.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        {suggestions.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => onSuggest(suggestion)}
            className="rounded-full border border-[var(--color-border)] px-4 py-2 text-sm text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-border-emphasized)] hover:text-[var(--color-text-primary)]"
          >
            {suggestion}
          </button>
        ))}
      </div>
    </div>
  );
}

function loadTurns(): Turn[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as Turn[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function prettyArguments(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function describeError(error: unknown, model: string): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'credential_missing':
        return `No credential is connected for that model. Open the Vault and connect a provider key first.`;
      case 'all_providers_failed':
        return 'Every model in the chain failed. The attempt log on the server has the details.';
      case 'auth_not_configured':
        return 'The API has no Ace ID client configured (503). Sign-in and the chat sit behind the same configuration.';
      case 'empty_chain':
        return `Model “${model}” is not one Chyme knows, and none of the connected providers can serve it.`;
      case 'invalid_request':
        return error.message;
      case 'network_error':
        return 'The Chyme API could not be reached. Check that it is running.';
      default:
        return error.requestId ? `${error.message} (request ${error.requestId})` : error.message;
    }
  }
  return 'Something unexpected happened. Try again.';
}

function SkillPicker({
  available,
  selected,
  onChange,
}: {
  available: Skill[] | null;
  selected: string[];
  onChange: (skills: string[]) => void;
}) {
  if (available === null) {
    return (
      <Text type="supporting" color="secondary">
        Loading skills…
      </Text>
    );
  }
  if (available.length === 0) {
    return (
      <Text type="supporting" color="secondary">
        No skills yet. Teach one under Tools &amp; skills and it will appear here.
      </Text>
    );
  }
  const toggle = (name: string) => {
    onChange(
      selected.includes(name) ? selected.filter((item) => item !== name) : [...selected, name],
    );
  };
  return (
    <div>
      <Text type="supporting" color="secondary">
        Skills framing this conversation
      </Text>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {available.map((skill) => {
          const active = selected.includes(skill.name);
          return (
            <button
              key={skill.id}
              type="button"
              aria-pressed={active}
              onClick={() => toggle(skill.name)}
              className={
                active
                  ? 'rounded-full border border-[var(--color-accent)] bg-[var(--color-accent-muted)] px-3 py-1 text-xs font-medium text-[var(--color-text-accent)]'
                  : 'rounded-full border border-[var(--color-border)] px-3 py-1 text-xs font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
              }
            >
              {skill.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}
