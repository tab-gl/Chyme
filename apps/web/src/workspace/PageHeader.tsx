/**
 * The header every workspace page opens with: the breadcrumb back to the
 * workspace, the title, and the one line that tells a developer what this
 * page is for.
 */

import { Breadcrumbs, BreadcrumbItem } from '@astryxdesign/core/Breadcrumbs';
import { Heading, Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/Stack';
import type { ReactNode } from 'react';

interface PageHeaderProps {
  /** The trail label, e.g. "Chat". */
  section: string;
  /** The page title. */
  title: string;
  /** One line of guidance shown under the title. */
  description: string;
  /** Optional actions aligned with the description. */
  actions?: ReactNode;
  /** Navigate back to the workspace overview. */
  onNavigate: (path: '/app') => void;
}

/**
 * PageHeader renders the workspace page header.
 */
export function PageHeader({ section, title, description, actions, onNavigate }: PageHeaderProps) {
  return (
    <VStack gap={3}>
      <Breadcrumbs label="Breadcrumb">
        <BreadcrumbItem onClick={() => onNavigate('/app')}>Workspace</BreadcrumbItem>
        <BreadcrumbItem isCurrent>{section}</BreadcrumbItem>
      </Breadcrumbs>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <VStack gap={1}>
          <Heading level={1} type="display-2">
            {title}
          </Heading>
          <Text type="body" color="secondary">
            {description}
          </Text>
        </VStack>
        {actions ? <div className="shrink-0">{actions}</div> : null}
      </div>
    </VStack>
  );
}
