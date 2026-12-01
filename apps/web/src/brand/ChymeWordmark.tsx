/**
 * The Chyme logo.
 *
 * The artwork is the supplied Chyme logo, kept in `public/brand` as an SVG
 * (preferred) with a PNG fallback. The original proportions and colours are
 * preserved: the SVG carries the artwork verbatim, so nothing is redrawn.
 */

import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';

/** The intrinsic size of the supplied artwork, in pixels. */
const ARTWORK_WIDTH = 1313;
const ARTWORK_HEIGHT = 1198;

export interface ChymeLogoProps {
  /** The rendered height in pixels. The width follows the artwork's ratio. */
  height?: number;
  /** Accessible label; pass an empty string for a decorative logo. */
  alt?: string;
}

/**
 * ChymeLogo renders the Chyme artwork at the given height.
 */
export function ChymeLogo({ height = 28, alt = 'Chyme' }: ChymeLogoProps) {
  const width = Math.round((height * ARTWORK_WIDTH) / ARTWORK_HEIGHT);
  return (
    <picture>
      <source srcSet="/brand/chyme-logo.svg" type="image/svg+xml" />
      <img
        src="/brand/chyme-logo.png"
        srcSet="/brand/chyme-logo@2x.png 2x"
        alt={alt}
        width={width}
        height={height}
        style={{ height: `${height}px`, width: `${width}px` }}
      />
    </picture>
  );
}

export interface ChymeWordmarkProps {
  /** Renders the artwork only, without the wordmark. */
  isMarkOnly?: boolean;
  /** The rendered height of the artwork in pixels. */
  height?: number;
}

/**
 * ChymeWordmark renders the Chyme artwork with the wordmark beside it.
 */
export function ChymeWordmark({ isMarkOnly = false, height = 28 }: ChymeWordmarkProps) {
  return (
    <HStack gap={2} vAlign="center">
      <ChymeLogo height={height} alt="" />
      {isMarkOnly ? null : (
        <VStack gap={0}>
          <Text type="display-3">Chyme</Text>
        </VStack>
      )}
    </HStack>
  );
}
