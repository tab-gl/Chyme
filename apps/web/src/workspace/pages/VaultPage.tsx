/**
 * The vault: the developer's own provider keys.
 *
 * Every credential is sealed with AES-256-GCM on the server before it is
 * stored, and the plaintext is never returned by the API. This page
 * connects, lists, and revokes credentials; it can never show one.
 */

import { useCallback, useEffect, useState } from 'react';

import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { HStack, VStack } from '@astryxdesign/core/Stack';

import { ShieldCheckIcon } from '@solar-icons/react/bold/shield-check';
import { TrashBinTrashIcon } from '@solar-icons/react/bold/trash-bin-trash';

import { ApiError, type Credential } from '@chyme/shared';

import { createCredential, deleteCredential, listCredentials } from '../../lib/api';
import { PROVIDERS } from '../../landing/providers';
import { PageHeader } from '../PageHeader';
import { RequireAuth } from '../RequireAuth';
import type { AppRoute } from '../../app/router';

const PROVIDER_OPTIONS = PROVIDERS.map((provider) => ({
  value: provider.id,
  label: provider.name,
  description:
    provider.style === 'OpenAI' ? 'OpenAI-compatible wire format' : 'Anthropic wire format',
}));

const STATUS_VARIANT: Record<string, 'success' | 'neutral' | 'error'> = {
  verified: 'success',
  unverified: 'neutral',
  failed: 'error',
};

interface VaultPageProps {
  onNavigate: (path: AppRoute) => void;
}

/**
 * VaultPage is the credential manager.
 */
export function VaultPage({ onNavigate }: VaultPageProps) {
  return (
    <RequireAuth purpose="the vault">
      {(token) => <VaultPanel token={token} onNavigate={onNavigate} />}
    </RequireAuth>
  );
}

function VaultPanel({ token, onNavigate }: { token: string } & VaultPageProps) {
  const [credentials, setCredentials] = useState<Credential[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(
    (signal?: AbortSignal) => {
      void listCredentials(token, { signal }).then(
        (rows) => {
          setCredentials(rows);
          setLoadError(null);
        },
        (error: unknown) => {
          setLoadError(describeError(error));
        },
      );
    },
    [token],
  );

  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  return (
    <VStack gap={5}>
      <PageHeader
        section="Vault"
        title="The keys you own, sealed"
        description="Connect a provider credential once. Chyme seals it with AES-256-GCM under your account and presents it to the provider on your behalf."
        onNavigate={(path) => onNavigate(path)}
      />

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <ConnectCard
          onCreated={(credential) =>
            setCredentials((current) =>
              current === null ? [credential] : [credential, ...current],
            )
          }
          token={token}
        />

        <Card padding={4}>
          <VStack gap={4}>
            <HStack vAlign="center" hAlign="between">
              <Text type="label">Your credentials</Text>
              <Button
                label="Refresh"
                variant="ghost"
                size="sm"
                clickAction={async () => refresh()}
              />
            </HStack>
            <Divider />
            <CredentialList
              credentials={credentials}
              loadError={loadError}
              token={token}
              onDeleted={(id) =>
                setCredentials((current) => current?.filter((row) => row.id !== id) ?? current)
              }
            />
          </VStack>
        </Card>
      </div>
    </VStack>
  );
}

function ConnectCard({
  token,
  onCreated,
}: {
  token: string;
  onCreated: (credential: Credential) => void;
}) {
  const [provider, setProvider] = useState<string>('openai');
  const [label, setLabel] = useState('');
  const [secret, setSecret] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const canSubmit = provider !== null && label.trim().length > 0 && secret.trim().length > 0;

  const submit = async () => {
    if (!canSubmit || provider === null || submitting) {
      return;
    }
    setSubmitting(true);
    setError(null);
    setDone(null);
    try {
      const credential = await createCredential(token, {
        provider,
        label: label.trim(),
        secret: secret.trim(),
      });
      setSecret('');
      setLabel('');
      setDone(`Stored as “${credential.label}”. Fingerprint ${credential.fingerprint}.`);
      onCreated(credential);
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
          <ShieldCheckIcon size={20} aria-hidden />
          <Text type="label">Connect a credential</Text>
        </HStack>
        <Text type="supporting" color="secondary">
          The secret travels to the API over TLS, is sealed before it touches the database, and is
          never returned — not to this page, not to the logs.
        </Text>

        <Selector
          label="Provider"
          options={PROVIDER_OPTIONS}
          value={provider}
          onChange={(value) => setProvider(value ?? 'openai')}
          hasClear={false}
        />
        <TextInput
          label="Label"
          placeholder="personal"
          value={label}
          onChange={(value) => setLabel(value)}
          description="A name you will recognise, such as “work” or “side project”."
        />
        <TextInput
          label="Secret"
          type="password"
          placeholder="sk-…"
          value={secret}
          onChange={(value) => setSecret(value)}
          description="The provider API key. It leaves this form exactly once."
        />

        {error ? (
          <p className="text-sm text-[var(--color-text-error)]" role="alert">
            {error}
          </p>
        ) : null}
        {done ? (
          <p className="text-sm text-[var(--color-text-success)]" role="status">
            {done}
          </p>
        ) : null}

        <HStack>
          <Button
            label={submitting ? 'Sealing…' : 'Seal and store'}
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

function CredentialList({
  credentials,
  loadError,
  token,
  onDeleted,
}: {
  credentials: Credential[] | null;
  loadError: string | null;
  token: string;
  onDeleted: (id: string) => void;
}) {
  if (loadError) {
    return (
      <EmptyState
        isCompact
        title="The credentials could not be read"
        description={loadError}
        headingLevel={3}
      />
    );
  }
  if (credentials === null) {
    return (
      <VStack gap={2} hAlign="center">
        <Spinner size="md" aria-label="Loading credentials" />
        <Text type="supporting" color="secondary">
          Unsealing the index…
        </Text>
      </VStack>
    );
  }
  if (credentials.length === 0) {
    return (
      <EmptyState
        isCompact
        icon={<ShieldCheckIcon size={26} aria-hidden />}
        title="No credentials yet"
        description="Connect your first provider key with the form on the left. The chat and the API stay locked to that provider until one exists."
        headingLevel={3}
      />
    );
  }
  return (
    <VStack gap={2}>
      {credentials.map((credential) => (
        <CredentialRow
          key={credential.id}
          credential={credential}
          token={token}
          onDeleted={onDeleted}
        />
      ))}
    </VStack>
  );
}

function CredentialRow({
  credential,
  token,
  onDeleted,
}: {
  credential: Credential;
  token: string;
  onDeleted: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const provider = PROVIDERS.find((entry) => entry.id === credential.provider);

  const revoke = async () => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await deleteCredential(token, credential.id);
      onDeleted(credential.id);
    } catch (cause) {
      setError(describeError(cause));
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <div className="rounded-[var(--radius-element)] border border-[var(--color-border)] p-3">
      <HStack gap={3} vAlign="center" hAlign="between">
        <div className="min-w-0">
          <HStack gap={2} vAlign="center">
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: provider?.colour ?? 'var(--color-icon-secondary)' }}
            />
            <Text type="body">{provider?.name ?? credential.provider}</Text>
            <Badge
              variant={STATUS_VARIANT[credential.status] ?? 'neutral'}
              label={credential.status}
            />
          </HStack>
          <Text type="supporting" color="secondary">
            {credential.label} · <code>{credential.fingerprint}</code> · added{' '}
            {formatDate(credential.created_at)}
          </Text>
          {credential.last_error ? (
            <p className="mt-1 text-xs text-[var(--color-text-error)]">{credential.last_error}</p>
          ) : null}
          {error ? (
            <p className="mt-1 text-xs text-[var(--color-text-error)]" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        {confirming ? (
          <HStack gap={2} className="shrink-0">
            <Button
              label="Keep"
              variant="ghost"
              size="sm"
              clickAction={() => setConfirming(false)}
            />
            <Button
              label={busy ? 'Revoking…' : 'Confirm revoke'}
              variant="destructive"
              size="sm"
              isLoading={busy}
              clickAction={revoke}
            />
          </HStack>
        ) : (
          <Button
            label="Revoke"
            variant="ghost"
            size="sm"
            icon={<TrashBinTrashIcon size={16} aria-hidden />}
            clickAction={() => setConfirming(true)}
          />
        )}
      </HStack>
    </div>
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'an unknown date';
  }
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'credential_exists') {
      return 'A credential with that provider and label already exists.';
    }
    return error.requestId ? `${error.message} (${error.requestId})` : error.message;
  }
  return 'Something unexpected happened. Try again.';
}
