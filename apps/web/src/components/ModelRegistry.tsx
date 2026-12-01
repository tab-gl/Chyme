/**
 * The model registry.
 *
 * It shows the providers Chyme supports and the models Chyme knows about,
 * with the published prices behind them. The prices are the providers' own
 * rates, read from their pricing pages; anything derived from them is an
 * estimate, and the panel says so.
 */

import { useEffect, useState } from 'react';

import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { Text } from '@astryxdesign/core/Text';
import { HStack, VStack } from '@astryxdesign/core/Stack';

import { getModels } from '../lib/api';
import type { ModelsResponse } from '@chyme/shared';

/**
 * ModelRegistry renders the provider catalogue and the published prices.
 */
export function ModelRegistry() {
  const [registry, setRegistry] = useState<ModelsResponse | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    void getModels()
      .then((payload) => {
        if (!cancelled) {
          setRegistry(payload);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailure('The model registry could not be read from the Chyme API.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (failure !== null) {
    return (
      <Card padding={4}>
        <VStack gap={2}>
          <Text type="label">Model registry</Text>
          <Text type="body" color="secondary">
            {failure}
          </Text>
        </VStack>
      </Card>
    );
  }

  if (registry === null) {
    return (
      <Card padding={4}>
        <VStack gap={2}>
          <Text type="label">Model registry</Text>
          <Text type="body" color="secondary">
            Loading the providers and their published prices…
          </Text>
        </VStack>
      </Card>
    );
  }

  return (
    <Card padding={4}>
      <VStack gap={4}>
        <VStack gap={2}>
          <HStack gap={2} vAlign="center">
            <Text type="label">Model registry</Text>
            <Badge variant="neutral" label={`prices ${registry.pricing_catalog_version}`} />
          </HStack>
          <Text type="supporting" color="secondary">
            {registry.notice}
          </Text>
        </VStack>

        <VStack gap={2}>
          <Text type="supporting" color="secondary">
            Providers
          </Text>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {registry.providers.map((provider) => (
              <HStack key={provider.id} gap={2} vAlign="center">
                <Text type="body">{provider.display_name}</Text>
                <Badge variant="neutral" label={provider.id} />
              </HStack>
            ))}
          </div>
        </VStack>

        <VStack gap={2}>
          <Text type="supporting" color="secondary">
            Models and published prices, per million tokens
          </Text>
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            {registry.models.map((price, index) => (
              <div
                key={`${price.provider}-${price.model}-${price.modality}-${index}`}
                className="rounded-lg border border-[var(--color-border)] p-3"
              >
                <VStack gap={1}>
                  <HStack gap={2} vAlign="center">
                    <Text type="body">{price.model}</Text>
                    <Badge variant="neutral" label={price.modality} />
                  </HStack>
                  <Text type="supporting" color="secondary">
                    {price.provider} · in ${price.input_per_million_usd.toFixed(2)} · out $
                    {price.output_per_million_usd.toFixed(2)}
                    {price.cached_input_per_million_usd
                      ? ` · cached $${price.cached_input_per_million_usd.toFixed(2)}`
                      : ''}
                  </Text>
                  <Text type="supporting" color="secondary">
                    Read from {price.source_url} on {price.verified_at.slice(0, 10)}
                    {price.note ? ` — ${price.note}` : ''}
                  </Text>
                </VStack>
              </div>
            ))}
          </div>
        </VStack>
      </VStack>
    </Card>
  );
}
