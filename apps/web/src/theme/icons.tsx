/**
 * Solar Iconset registry for Astryx.
 *
 * Astryx components ask for artwork through semantic names. This registry maps
 * each of those names to a Solar icon, so Chyme ships one icon set everywhere.
 *
 * Icons are imported through the package subpaths so the bundler only pulls in
 * the artwork that is actually used.
 */

import React from 'react';
import type { IconRegistry } from '@astryxdesign/core/Icon';

import { AltArrowDownIcon } from '@solar-icons/react/bold/alt-arrow-down';
import { AltArrowLeftIcon } from '@solar-icons/react/bold/alt-arrow-left';
import { AltArrowRightIcon } from '@solar-icons/react/bold/alt-arrow-right';
import { ArrowDownIcon } from '@solar-icons/react/bold/arrow-down';
import { ArrowUpIcon } from '@solar-icons/react/bold/arrow-up';
import { CalendarIcon } from '@solar-icons/react/bold/calendar';
import { CheckCircleIcon } from '@solar-icons/react/bold/check-circle';
import { CheckIcon } from '@solar-icons/react/bold/check';
import { ChevronsUpDownIcon } from '@solar-icons/react/bold/chevrons-up-down';
import { ClockCircleIcon } from '@solar-icons/react/bold/clock-circle';
import { CloseCircleIcon } from '@solar-icons/react/bold/close-circle';
import { Columns3Icon } from '@solar-icons/react/bold/columns-3';
import { CopyIcon } from '@solar-icons/react/bold/copy';
import { DangerTriangleIcon } from '@solar-icons/react/bold/danger-triangle';
import { DoubleAltArrowLeftIcon } from '@solar-icons/react/bold/double-alt-arrow-left';
import { DoubleAltArrowRightIcon } from '@solar-icons/react/bold/double-alt-arrow-right';
import { EyeOffIcon } from '@solar-icons/react/bold/eye-off';
import { FilterIcon } from '@solar-icons/react/bold/filter';
import { HamburgerMenuIcon } from '@solar-icons/react/bold/hamburger-menu';
import { InfoCircleIcon } from '@solar-icons/react/bold/info-circle';
import { LinkIcon } from '@solar-icons/react/bold/link';
import { MagnifierIcon } from '@solar-icons/react/bold/magnifier';
import { MenuDotsIcon } from '@solar-icons/react/bold/menu-dots';
import { MicrophoneIcon } from '@solar-icons/react/bold/microphone';
import { StopCircleIcon } from '@solar-icons/react/bold/stop-circle';
import { UploadIcon } from '@solar-icons/react/bold/upload';
import { WrenchIcon } from '@solar-icons/react/bold/wrench';

/**
 * Every Solar icon is drawn on a 24×24 grid and inherits the text colour, so
 * the registry only has to set the size.
 */
const iconProps = {
  size: '1em',
  'aria-hidden': true as const,
};

export const solarIconRegistry: IconRegistry = {
  close: <CloseCircleIcon {...iconProps} />,
  chevronDown: <AltArrowDownIcon {...iconProps} />,
  chevronLeft: <AltArrowLeftIcon {...iconProps} />,
  chevronRight: <AltArrowRightIcon {...iconProps} />,
  chevronsLeft: <DoubleAltArrowLeftIcon {...iconProps} />,
  chevronsRight: <DoubleAltArrowRightIcon {...iconProps} />,
  check: <CheckIcon {...iconProps} />,
  success: <CheckCircleIcon {...iconProps} />,
  error: <CloseCircleIcon {...iconProps} />,
  warning: <DangerTriangleIcon {...iconProps} />,
  info: <InfoCircleIcon {...iconProps} />,
  calendar: <CalendarIcon {...iconProps} />,
  clock: <ClockCircleIcon {...iconProps} />,
  externalLink: <LinkIcon {...iconProps} />,
  menu: <HamburgerMenuIcon {...iconProps} />,
  moreHorizontal: <MenuDotsIcon {...iconProps} />,
  search: <MagnifierIcon {...iconProps} />,
  upload: <UploadIcon {...iconProps} />,
  arrowUp: <ArrowUpIcon {...iconProps} />,
  arrowDown: <ArrowDownIcon {...iconProps} />,
  arrowsUpDown: <ChevronsUpDownIcon {...iconProps} />,
  funnel: <FilterIcon {...iconProps} />,
  eyeSlash: <EyeOffIcon {...iconProps} />,
  viewColumns: <Columns3Icon {...iconProps} />,
  copy: <CopyIcon {...iconProps} />,
  checkDouble: <CheckCircleIcon {...iconProps} />,
  wrench: <WrenchIcon {...iconProps} />,
  stop: <StopCircleIcon {...iconProps} />,
  microphone: <MicrophoneIcon {...iconProps} />,
};
