/**
 * The model registry: every provider Chyme can reach and every published
 * price Chyme has read, with the source and the verification date kept in
 * plain sight. Prices are the providers' published rates — anything Chyme
 * derives from them is an estimate, never a bill.
 */

import { useEffect, useMemo, useState } from 'react';

import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Link } from '@astryxdesign/core/Link';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { HStack, VStack } from '@astryxdesign/core/Stack';

import { ServerIcon } from '@solar-icons/react/bold/server';

import { ApiError, type ModelPrice, type ModelsResponse } from '@chyme/shared';

import { getModels } from '../../lib/api';
import { PageHeader } from '../PageHeader';
import type { AppRoute } from '../../app/router';

type PriceRow = ModelPrice & { key: string } & Record<string, unknown>;

interface ModelsPageProps {
  onNavigate: (path: AppRoute) => void;
}

/**
 * ModelsPage is the searchable registry.
 */
export function ModelsPage({ onNavigate }: ModelsPageProps) {
  const [registry, setRegistry] = useState<ModelsResponse | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    void getModels({ signal: controller.signal }).then(
      (payload) => setRegistry(payload),
      (error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }
        setFailure(
          error instanceof ApiError
            ? `The registry could not be read (${error.code}).`
            : 'The model registry could not be read from the Chyme API.',
        );
      },
    );

    return () => controller.abort();
  }, []);

  const providerOptions = useMemo(
    () => [
      { value: '', label: 'All providers' },
      ...(registry?.providers.map((entry) => ({ value: entry.id, label: entry.display_name })) ??
        []),
    ],
    [registry],
  );

  const rows = useMemo<PriceRow[]>(() => {
    if (!registry) {
      return [];
    }
    const needle = query.trim().toLowerCase();
    return registry.models
      .filter((price) => (provider ? price.provider === provider : true))
      .filter((price) =>
        needle.length === 0
          ? true
          : price.model.toLowerCase().includes(needle) ||
            price.provider.toLowerCase().includes(needle),
      )
      .map((price, index) => ({
        ...price,
        key: `${price.provider}-${price.model}-${price.modality}-${index}`,
      }));
  }, [registry, query, provider]);

  return (
    <VStack gap={5}>
      <PageHeader
        section="Models"
        title="Models and published prices"
        description="The providers Chyme speaks to, and the rates those providers publish. Every figure here carries its source and the date it was read."
        onNavigate={(path) => onNavigate(path)}
      />

      {failure ? (
        <Card padding={6}>
          <EmptyState
            isCompact
            icon={<ServerIcon size={26} aria-hidden />}
            title="The registry could not be read"
            description={failure}
            headingLevel={2}
          />
        </Card>
      ) : registry === null ? (
        <Card padding={6}>
          <VStack gap={3} hAlign="center">
            <Spinner size="md" aria-label="Loading the registry" />
            <Text type="supporting" color="secondary">
              Reading the catalogue…
            </Text>
          </VStack>
        </Card>
      ) : (
        <Card padding={4}>
          <VStack gap={4}>
            <HStack gap={3} vAlign="end" wrap="wrap">
              <div className="min-w-0 flex-1">
                <TextInput
                  label="Search models"
                  type="search"
                  placeholder="gpt, claude, gemini…"
                  value={query}
                  onChange={setQuery}
                />
              </div>
              <div className="w-56">
                <Selector
                  label="Provider"
                  options={providerOptions}
                  value={provider ?? ''}
                  onChange={(value) => setProvider(value === '' ? null : value)}
                />
              </div>
            </HStack>

            <Table<PriceRow>
              data={rows}
              idKey="key"
              density="compact"
              textOverflow="truncate"
              emptyState={
                <EmptyState
                  isCompact
                  title="Nothing matches"
                  description="Try a shorter search, or clear the provider filter."
                  headingLevel={3}
                />
              }
              columns={[
                {
                  key: 'model',
                  header: 'Model',
                  renderCell: (price) => (
                    <VStack gap={0}>
                      <Text type="body">{price.model}</Text>
                      <Text type="supporting" color="secondary">
                        {price.provider}
                        {price.note ? ` · ${price.note}` : ''}
                      </Text>
                    </VStack>
                  ),
                },
                {
                  key: 'modality',
                  header: 'Modality',
                  renderCell: (p) => <Badge variant="neutral" label={p.modality} />,
                },
                {
                  key: 'input_per_million_usd',
                  header: 'Input /1M',
                  align: 'end',
                  renderCell: (p) => <code>${p.input_per_million_usd.toFixed(2)}</code>,
                },
                {
                  key: 'output_per_million_usd',
                  header: 'Output /1M',
                  align: 'end',
                  renderCell: (p) => <code>${p.output_per_million_usd.toFixed(2)}</code>,
                },
                {
                  key: 'cached_input_per_million_usd',
                  header: 'Cached /1M',
                  align: 'end',
                  renderCell: (p) =>
                    p.cached_input_per_million_usd !== undefined &&
                    p.cached_input_per_million_usd > 0 ? (
                      <code>${p.cached_input_per_million_usd.toFixed(2)}</code>
                    ) : (
                      <Text type="supporting" color="disabled">
                        —
                      </Text>
                    ),
                },
                {
                  key: 'verified_at',
                  header: 'Source',
                  renderCell: (p) => (
                    <Link href={p.source_url} target="_blank" rel="noreferrer">
                      {p.verified_at.slice(0, 10)}
                    </Link>
                  ),
                },
              ]}
            />

            <Text type="supporting" color="secondary">
              {registry.notice} Catalogue {registry.pricing_catalog_version}, prices verified{' '}
              {registry.pricing_verified_at.slice(0, 10)}.
            </Text>
          </VStack>
        </Card>
      )}
    </VStack>
  );
}
