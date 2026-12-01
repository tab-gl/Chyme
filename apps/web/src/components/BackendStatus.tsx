/**
 * Backend status — the first proof that the frontend and the Go API talk to
 * each other.
 */

import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Badge } from '@astryxdesign/core/Badge';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import type { StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';

import { ApiError, type HealthResponse } from '@chyme/shared';

import { getHealth } from '../lib/api';

type Status = 'loading' | 'online' | 'offline';

const STATUS_VARIANT: Record<Status, StatusDotVariant> = {
  loading: 'neutral',
  online: 'success',
  offline: 'error',
};

const STATUS_LABEL: Record<Status, string> = {
  loading: 'Checking',
  online: 'Connected',
  offline: 'Unreachable',
};

/** describeError turns a failure into a short, safe summary. */
function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    return error.requestId ? `${error.code} · ${error.requestId}` : error.code;
  }
  return 'unexpected_error';
}

/** isAbort reports whether the failure is the effect's own cleanup. */
function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/**
 * BackendStatus polls the Chyme API and reports what it finds.
 */
export function BackendStatus() {
  const [status, setStatus] = useState<Status>('loading');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [detail, setDetail] = useState<string>('');

  useEffect(() => {
    const controller = new AbortController();
    void getHealth({ signal: controller.signal }).then(
      (result) => {
        setHealth(result);
        setStatus('online');
        setDetail('');
      },
      (error: unknown) => {
        if (isAbort(error)) {
          return;
        }
        setHealth(null);
        setStatus('offline');
        setDetail(describeError(error));
      },
    );
    return () => controller.abort();
  }, []);

  const refresh = () => {
    setStatus('loading');
    void getHealth().then(
      (result) => {
        setHealth(result);
        setStatus('online');
        setDetail('');
      },
      (error: unknown) => {
        setHealth(null);
        setStatus('offline');
        setDetail(describeError(error));
      },
    );
  };

  return (
    <Card padding={4}>
      <VStack gap={3}>
        <HStack gap={2} vAlign="center" hAlign="between">
          <HStack gap={2} vAlign="center">
            <StatusDot variant={STATUS_VARIANT[status]} label={STATUS_LABEL[status]} />
            <Text type="label">Chyme API</Text>
          </HStack>
          <Button label="Check again" variant="secondary" size="sm" onClick={refresh} />
        </HStack>

        {health ? (
          <HStack gap={4} vAlign="center">
            <VStack gap={0}>
              <Text type="supporting" color="secondary">
                Version
              </Text>
              <Text type="body">{health.version}</Text>
            </VStack>
            <VStack gap={0}>
              <Text type="supporting" color="secondary">
                Environment
              </Text>
              <Text type="body">{health.environment}</Text>
            </VStack>
            <VStack gap={0}>
              <Text type="supporting" color="secondary">
                Authentication
              </Text>
              <Text type="body">{health.auth_mode}</Text>
            </VStack>
          </HStack>
        ) : (
          <HStack gap={2} vAlign="center">
            <Text type="supporting" color="secondary">
              {status === 'loading' ? 'Contacting the API…' : `The API did not answer. ${detail}`}
            </Text>
          </HStack>
        )}

        <HStack gap={2} vAlign="center">
          <Badge
            variant={status === 'online' ? 'success' : 'neutral'}
            label={STATUS_LABEL[status]}
          />
          <Text type="supporting" color="secondary">
            Requests go to the same origin in development; the Vite dev server proxies
            <code className="mx-1">/v1</code> to the Go service.
          </Text>
        </HStack>
      </VStack>
    </Card>
  );
}
