/**
 * Insights: what the developer spent, measured honestly.
 *
 * Every figure here is a count, an average, or an estimate computed from
 * the providers' published prices. None of it is a bill, and the page says
 * so wherever money appears.
 */

import { useEffect, useMemo, useState } from 'react';

import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { HStack, VStack } from '@astryxdesign/core/Stack';

import { GraphIcon } from '@solar-icons/react/bold/graph';

import { ApiError, type InsightsResponse } from '@chyme/shared';

import { getInsights } from '../../lib/api';
import { PageHeader } from '../PageHeader';
import { RequireAuth } from '../RequireAuth';
import type { AppRoute } from '../../app/router';

const RANGE_OPTIONS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
];

interface InsightsPageProps {
  onNavigate: (path: AppRoute) => void;
}

/**
 * InsightsPage is the usage ledger.
 */
export function InsightsPage({ onNavigate }: InsightsPageProps) {
  return (
    <RequireAuth purpose="insights">
      {(token) => <InsightsPanel token={token} onNavigate={onNavigate} />}
    </RequireAuth>
  );
}

function InsightsPanel({ token, onNavigate }: { token: string } & InsightsPageProps) {
  const [days, setDays] = useState('30');

  return (
    <VStack gap={5}>
      <PageHeader
        section="Insights"
        title="The ledger"
        description="Requests, tokens, latency, and estimated cost for every provider call this account made — including the attempts that failed."
        actions={
          <div className="w-48">
            <Selector
              label="Range"
              options={RANGE_OPTIONS}
              value={days}
              onChange={(value) => value && setDays(value)}
            />
          </div>
        }
        onNavigate={(path) => onNavigate(path)}
      />
      <InsightsLedger key={days} token={token} days={Number(days)} />
    </VStack>
  );
}

function InsightsLedger({ token, days }: { token: string; days: number }) {
  const [insights, setInsights] = useState<InsightsResponse | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();

    void getInsights(token, days, { signal: controller.signal }).then(
      (payload) => {
        setInsights(payload);
        setFailure(null);
        setLoading(false);
      },
      (error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }
        setFailure(
          error instanceof ApiError
            ? `The usage could not be read (${error.code}).`
            : 'The usage could not be read from the Chyme API.',
        );
        setLoading(false);
      },
    );

    return () => controller.abort();
  }, [token, days]);

  const usage = insights?.usage ?? null;
  const totalTokens = usage ? usage.prompt_tokens + usage.completion_tokens : 0;
  const failureRate =
    usage && usage.requests > 0 ? Math.round((usage.failed / usage.requests) * 100) : 0;

  const providerRows = useMemo(
    () =>
      usage
        ? Object.entries(usage.by_provider)
            .map(([provider, stats]) => ({ key: provider, provider, ...stats }))
            .sort((a, b) => b.requests - a.requests)
        : [],
    [usage],
  );

  const modelRows = useMemo(
    () =>
      usage
        ? Object.entries(usage.by_model)
            .map(([model, stats]) => ({ key: model, model, ...stats }))
            .sort((a, b) => b.requests - a.requests)
            .slice(0, 10)
        : [],
    [usage],
  );

  return (
    <>
      {failure ? (
        <Card padding={6}>
          <EmptyState
            isCompact
            icon={<GraphIcon size={26} aria-hidden />}
            title="The ledger is unreadable right now"
            description={failure}
            headingLevel={2}
          />
        </Card>
      ) : loading || usage === null ? (
        <Card padding={6}>
          <VStack gap={3} hAlign="center">
            <Spinner size="md" aria-label="Loading insights" />
            <Text type="supporting" color="secondary">
              Reducing the request log…
            </Text>
          </VStack>
        </Card>
      ) : usage.requests === 0 ? (
        <Card padding={6}>
          <EmptyState
            icon={<GraphIcon size={28} aria-hidden />}
            title="No traffic in this window"
            description="Send a message from Chat, or point an OpenAI-compatible client at the API, and the ledger starts filling itself."
            headingLevel={2}
          />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            <StatCard
              label="Requests"
              value={String(usage.requests)}
              hint={usage.failed > 0 ? `${usage.failed} failed` : 'all answered'}
              tone={usage.failed > 0 ? 'warning' : 'neutral'}
            />
            <StatCard label="Tokens in" value={formatCount(usage.prompt_tokens)} hint="input" />
            <StatCard
              label="Tokens out"
              value={formatCount(usage.completion_tokens)}
              hint="output"
            />
            <StatCard
              label="Avg latency"
              value={`${usage.average_latency_ms} ms`}
              hint={`p50 ${usage.p50_latency_ms} · p90 ${usage.p90_latency_ms} · p99 ${usage.p99_latency_ms}`}
            />
            <StatCard
              label="Failure rate"
              value={`${failureRate}%`}
              hint={usage.failed === 1 ? '1 failed request' : `${usage.failed} failed requests`}
              tone={usage.failed > 0 ? 'warning' : 'neutral'}
            />
            <StatCard
              label="Est. cost"
              value={formatCost(usage.estimated_cost)}
              hint="not a bill"
              tone="accent"
            />
          </div>

          {usage.failed > 0 ? (
            <Card padding={4}>
              <VStack gap={2}>
                <HStack gap={2} vAlign="center">
                  <Text type="label">Provider errors, by normalized code</Text>
                  <Badge variant="warning" label={`${usage.failed} failed`} />
                </HStack>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(usage.error_breakdown)
                    .sort((a, b) => b[1] - a[1])
                    .map(([code, count]) => (
                      <span
                        key={code}
                        className="inline-flex items-center gap-2 rounded-full border border-[var(--color-border)] px-3 py-1 text-sm tabular-nums"
                      >
                        <code className="font-mono">{code}</code>
                        <span aria-hidden className="text-[var(--color-text-secondary)]">
                          ×
                        </span>
                        <strong>{count}</strong>
                      </span>
                    ))}
                </div>
              </VStack>
            </Card>
          ) : null}

          <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-5">
            <div className="xl:col-span-2">
              <Card padding={4}>
                <VStack gap={3}>
                  <Text type="label">By provider</Text>
                  <Table
                    data={providerRows}
                    idKey="key"
                    density="compact"
                    columns={[
                      { key: 'provider', header: 'Provider' },
                      { key: 'requests', header: 'Reqs', align: 'end' },
                      {
                        key: 'failed',
                        header: 'Failed',
                        align: 'end',
                        renderCell: (row) =>
                          row.failed > 0 ? (
                            <span className="text-[var(--color-text-warning)]">{row.failed}</span>
                          ) : (
                            '—'
                          ),
                      },
                      {
                        key: 'prompt_tokens',
                        header: 'Tokens',
                        align: 'end',
                        renderCell: (row) => formatCount(row.prompt_tokens + row.completion_tokens),
                      },
                      {
                        key: 'estimated_cost',
                        header: 'Est. cost',
                        align: 'end',
                        renderCell: (row) => <code>{formatCost(row.estimated_cost)}</code>,
                      },
                    ]}
                  />
                </VStack>
              </Card>
            </div>

            <div className="xl:col-span-3">
              <Card padding={4}>
                <VStack gap={3}>
                  <Text type="label">By model</Text>
                  <Table
                    data={modelRows}
                    idKey="key"
                    density="compact"
                    columns={[
                      {
                        key: 'model',
                        header: 'Model',
                        renderCell: (row) => (
                          <VStack gap={0}>
                            <Text type="body">{row.model}</Text>
                            <Text type="supporting" color="secondary">
                              {row.provider}
                            </Text>
                          </VStack>
                        ),
                      },
                      { key: 'requests', header: 'Reqs', align: 'end' },
                      {
                        key: 'prompt_tokens',
                        header: 'Tokens',
                        align: 'end',
                        renderCell: (row) => formatCount(row.prompt_tokens + row.completion_tokens),
                      },
                      {
                        key: 'estimated_cost',
                        header: 'Est. cost',
                        align: 'end',
                        renderCell: (row) => <code>{formatCost(row.estimated_cost)}</code>,
                      },
                    ]}
                  />
                </VStack>
              </Card>
            </div>
          </div>

          <HStack gap={3} vAlign="center">
            <Badge variant="neutral" label="estimates" />
            <Text type="supporting" color="secondary">
              {insights?.notice} Prices verified {insights?.pricing_verified_at.slice(0, 10)}.
            </Text>
          </HStack>
          <Text type="supporting" color="disabled">
            Token total across the window: {formatCount(totalTokens)}.
          </Text>
        </>
      )}
    </>
  );
}

function StatCard({
  label,
  value,
  hint,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'neutral' | 'warning' | 'accent';
}) {
  const valueClass =
    tone === 'warning'
      ? 'text-[var(--color-text-warning)]'
      : tone === 'accent'
        ? 'text-[var(--color-text-accent)]'
        : 'text-[var(--color-text-primary)]';
  return (
    <Card padding={4}>
      <VStack gap={1}>
        <Text type="supporting" color="secondary">
          {label}
        </Text>
        <p className={`text-2xl font-bold tracking-tight tabular-nums ${valueClass}`}>{value}</p>
        {hint ? (
          <Text type="supporting" color="disabled">
            {hint}
          </Text>
        ) : null}
      </VStack>
    </Card>
  );
}

function formatCount(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(2)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}k`;
  }
  return String(value);
}

function formatCost(value: number): string {
  if (value === 0) {
    return '$0.00';
  }
  if (value < 0.01) {
    return `$${value.toFixed(4)}`;
  }
  return `$${value.toFixed(2)}`;
}
