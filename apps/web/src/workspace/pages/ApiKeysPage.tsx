/**
 * Developer API keys.
 *
 * Issue the key that stands in for your provider keys against the unified
 * endpoint, list what you have issued, and revoke any of them. The
 * plaintext is shown exactly once — at creation — and is never stored on
 * this page, in the browser, or anywhere else afterwards.
 */

import { useCallback, useEffect, useState } from 'react';

import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { HStack, VStack } from '@astryxdesign/core/Stack';

import { CopyCheckIcon } from '@solar-icons/react/bold/copy-check';
import { KeyIcon } from '@solar-icons/react/bold/key';
import { CheckIcon } from '@solar-icons/react/bold/check';
import { TrashBinTrashIcon } from '@solar-icons/react/bold/trash-bin-trash';

import { ApiError, type ApiKey } from '@chyme/shared';

import { createApiKey, listApiKeys, revokeApiKey } from '../../lib/api';
import { PageHeader } from '../PageHeader';
import { RequireAuth } from '../RequireAuth';
import type { AppRoute } from '../../app/router';

const BASE_URL_EXAMPLE = `curl https://<your-chyme-host>/v1/chat/completions \\
  -H "Authorization: Bearer $CHYME_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "Ship it."}]
  }'`;

const EXPIRY_OPTIONS = [
  { label: 'Never expires', days: null },
  { label: '30 days', days: 30 },
  { label: '90 days', days: 90 },
  { label: '1 year', days: 365 },
] as const;

interface ApiKeysPageProps {
  onNavigate: (path: AppRoute) => void;
}

/**
 * ApiKeysPage issues, lists, and revokes developer keys.
 */
export function ApiKeysPage({ onNavigate }: ApiKeysPageProps) {
  return (
    <RequireAuth purpose="your developer API keys">
      {(token) => <ApiKeysPanel token={token} onNavigate={onNavigate} />}
    </RequireAuth>
  );
}

function ApiKeysPanel({ token, onNavigate }: { token: string } & ApiKeysPageProps) {
  const [keys, setKeys] = useState<ApiKey[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void listApiKeys(token).then(
      (rows) => {
        setKeys(rows);
        setLoadError(null);
      },
      (cause: unknown) => setLoadError(describeError(cause)),
    );
  }, [token]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <VStack gap={5}>
      <PageHeader
        section="API keys"
        title="One key for the whole surface"
        description="The developer key stands in for your provider keys against the API. Shown once at creation; revoke it the moment it is no longer needed."
        onNavigate={(path) => onNavigate(path)}
      />

      {newKey ? <NewKeyPanel apiKey={newKey} onDismiss={() => setNewKey(null)} /> : null}

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-5">
        <div className="xl:col-span-3">
          <KeysList
            keys={keys}
            loadError={loadError}
            token={token}
            onRevoked={(id) =>
              setKeys(
                (current) =>
                  current?.map((key) => (key.id === id ? { ...key, is_revoked: true } : key)) ??
                  current,
              )
            }
          />
        </div>
        <div className="xl:col-span-2">
          <IssueKeyCard
            token={token}
            onIssued={(apiKey, key) => {
              setNewKey(key);
              setKeys((current) => (current === null ? [apiKey] : [apiKey, ...current]));
            }}
          />
        </div>
      </div>

      <Card padding={5}>
        <VStack gap={3}>
          <Text type="label">How the API is called</Text>
          <CodeBlock value={BASE_URL_EXAMPLE} />
          <Text type="supporting" color="secondary">
            The base URL is your Chyme deployment's origin. The OpenAI-shaped route is
            /v1/chat/completions; the Anthropic-shaped route is /v1/messages. Both stream
            server-sent events when the body carries "stream": true.
          </Text>
        </VStack>
      </Card>
    </VStack>
  );
}

function IssueKeyCard({
  token,
  onIssued,
}: {
  token: string;
  onIssued: (apiKey: ApiKey, plaintext: string) => void;
}) {
  const [name, setName] = useState('');
  const [expiryIndex, setExpiryIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = name.trim().length > 0 && !submitting;

  const submit = async () => {
    if (!canSubmit) {
      return;
    }
    setSubmitting(true);
    setError(null);
    const expiry = EXPIRY_OPTIONS[expiryIndex];
    const expiresAt = expiry?.days
      ? new Date(Date.now() + expiry.days * 86_400_000).toISOString()
      : undefined;
    try {
      const result = await createApiKey(token, {
        name: name.trim(),
        ...(expiresAt ? { expires_at: expiresAt } : {}),
      });
      onIssued(result.api_key, result.key);
      setName('');
      setExpiryIndex(0);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card padding={4}>
      <VStack gap={4}>
        <HStack gap={2} vAlign="center">
          <KeyIcon size={20} aria-hidden />
          <Text type="label">Issue a key</Text>
        </HStack>
        <Text type="supporting" color="secondary">
          Name the key after where it will live — “ci”, “laptop”, “production”. The plaintext is
          shown once, at creation, and never appears again: Chyme stores only a hash.
        </Text>
        <TextInput
          label="Name"
          placeholder="ci-pipeline"
          value={name}
          onChange={setName}
          onEnter={() => void submit()}
          isRequired
        />
        <div>
          <Text type="supporting" color="secondary">
            Expires
          </Text>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {EXPIRY_OPTIONS.map((option, index) => {
              const active = index === expiryIndex;
              return (
                <button
                  key={option.label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setExpiryIndex(index)}
                  className={
                    active
                      ? 'rounded-full border border-[var(--color-accent)] bg-[var(--color-accent-muted)] px-3 py-1 text-xs font-medium text-[var(--color-text-accent)]'
                      : 'rounded-full border border-[var(--color-border)] px-3 py-1 text-xs font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                  }
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
        {error ? (
          <p className="text-sm text-[var(--color-text-error)]" role="alert">
            {error}
          </p>
        ) : null}
        <HStack>
          <Button
            label={submitting ? 'Issuing…' : 'Issue key'}
            variant="primary"
            isDisabled={!canSubmit}
            isLoading={submitting}
            clickAction={submit}
          />
        </HStack>
      </VStack>
    </Card>
  );
}

function KeysList({
  keys,
  loadError,
  token,
  onRevoked,
}: {
  keys: ApiKey[] | null;
  loadError: string | null;
  token: string;
  onRevoked: (id: string) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const revoke = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await revokeApiKey(token, id);
      onRevoked(id);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card padding={4}>
      <VStack gap={3}>
        <HStack gap={2} vAlign="center" hAlign="between">
          <Text type="label">Issued keys</Text>
          {keys !== null && keys.length > 0 ? (
            <Badge
              variant="neutral"
              label={`${keys.filter((key) => !key.is_revoked).length} active`}
            />
          ) : null}
        </HStack>

        {loadError ? (
          <p className="text-sm text-[var(--color-text-error)]" role="alert">
            {loadError}
          </p>
        ) : null}
        {error ? (
          <p className="text-sm text-[var(--color-text-error)]" role="alert">
            {error}
          </p>
        ) : null}

        {keys === null ? (
          <HStack gap={2} vAlign="center">
            <Spinner size="sm" aria-label="Loading keys" />
            <Text type="supporting" color="secondary">
              Reading the key ring…
            </Text>
          </HStack>
        ) : keys.length === 0 ? (
          <EmptyState
            isCompact
            title="No keys yet"
            description="Issue one and it will stand in for every provider you have connected."
            headingLevel={3}
          />
        ) : (
          <VStack gap={2}>
            {keys.map((key) => (
              <div
                key={key.id}
                className="flex items-center justify-between gap-3 rounded-[var(--radius-element)] border border-[var(--color-border)] px-3 py-2.5"
              >
                <div className="min-w-0">
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <code className="text-sm font-semibold text-[var(--color-text-primary)]">
                      {key.name}
                    </code>
                    <code className="text-xs text-[var(--color-text-secondary)]">
                      {key.prefix}…
                    </code>
                    {key.is_revoked ? (
                      <Badge variant="neutral" label="revoked" />
                    ) : isExpired(key) ? (
                      <Badge variant="warning" label="expired" />
                    ) : (
                      <Badge variant="success" label="active" />
                    )}
                  </HStack>
                  <Text type="supporting" color="disabled">
                    Created {formatDate(key.created_at)}
                    {key.last_used_at
                      ? ` · last used ${formatDate(key.last_used_at)}`
                      : ' · never used'}
                    {key.expires_at ? ` · expires ${formatDate(key.expires_at)}` : ''}
                  </Text>
                </div>
                {!key.is_revoked ? (
                  <Button
                    label="Revoke"
                    variant="ghost"
                    size="sm"
                    icon={<TrashBinTrashIcon size={16} aria-hidden />}
                    isLoading={busyId === key.id}
                    clickAction={() => revoke(key.id)}
                  />
                ) : null}
              </div>
            ))}
          </VStack>
        )}
      </VStack>
    </Card>
  );
}

function NewKeyPanel({ apiKey, onDismiss }: { apiKey: string; onDismiss: () => void }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(apiKey);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Card padding={4}>
      <VStack gap={3}>
        <HStack gap={2} vAlign="center" hAlign="between">
          <HStack gap={2} vAlign="center">
            <Badge variant="success" label="Key issued" />
            <Text type="label">This is the only time the full key is shown</Text>
          </HStack>
          <Button
            label="Done"
            variant="ghost"
            size="sm"
            icon={<CheckIcon size={16} aria-hidden />}
            clickAction={() => onDismiss()}
          />
        </HStack>
        <code className="block select-all overflow-x-auto rounded-[var(--radius-element)] border border-[var(--color-border)] bg-[var(--color-background-body)] px-3 py-2 font-mono text-sm text-[var(--color-text-primary)]">
          {apiKey}
        </code>
        <HStack gap={2}>
          <Button
            label={copied ? 'Copied' : 'Copy key'}
            variant="secondary"
            size="sm"
            icon={<CopyCheckIcon size={16} aria-hidden />}
            clickAction={copy}
          />
        </HStack>
      </VStack>
    </Card>
  );
}

function CodeBlock({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-background-body)] p-4 text-[0.72rem] leading-relaxed text-[var(--color-text-secondary)]">
        <code>{value}</code>
      </pre>
      <div className="absolute right-2 top-2">
        <Button
          label={copied ? 'Copied' : 'Copy'}
          variant="ghost"
          size="sm"
          icon={<CopyCheckIcon size={16} aria-hidden />}
          clickAction={copy}
        />
      </div>
    </div>
  );
}

function isExpired(key: ApiKey): boolean {
  return key.expires_at !== undefined && Date.now() >= new Date(key.expires_at).getTime();
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'encryption_unavailable') {
      return 'The developer keys are not configured on this deployment.';
    }
    if (error.code === 'database_unavailable') {
      return 'The database is not configured on this deployment.';
    }
    if (error.code === 'api_key_not_found') {
      return 'That key does not exist, or it is not yours.';
    }
    return error.requestId ? `${error.message} (${error.requestId})` : error.message;
  }
  return 'Something unexpected happened. Try again.';
}
