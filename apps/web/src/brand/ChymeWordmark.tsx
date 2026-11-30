/**
 * The Chyme wordmark.
 *
 * The mark is an SVG file in `public/brand` so it can be replaced with the
 * supplied Chyme logo artwork without touching the component.
 */

import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';

export interface ChymeWordmarkProps {
  /** Renders the mark only, without the word. */
  isMarkOnly?: boolean;
}

/**
 * ChymeWordmark renders the Chyme mark with the wordmark beside it.
 */
export function ChymeWordmark({ isMarkOnly = false }: ChymeWordmarkProps) {
  return (
    <HStack gap={2} vAlign="center">
      <img
        src="/brand/chyme-mark.svg"
        alt="Chyme"
        width={28}
        height={28}
        className="rounded-[0.5rem]"
      />
      {isMarkOnly ? null : (
        <VStack gap={0}>
          <Text type="display-3">Chyme</Text>
        </VStack>
      )}
    </HStack>
  );
}
