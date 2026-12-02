/**
 * Tools and skills: what a model may reach for, and how it is framed.
 *
 * A tool is an HTTP endpoint Chyme calls on the model's behalf, or a
 * contract the caller executes itself. A skill is a named instruction that
 * frames the conversation. Both belong to the developer alone.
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
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { HStack, VStack } from '@astryxdesign/core/Stack';

import { MagicWandIcon } from '@solar-icons/react/bold/magic-wand';
import { TrashBinTrashIcon } from '@solar-icons/react/bold/trash-bin-trash';
import { PenIcon } from '@solar-icons/react/bold/pen';

import { ApiError, type Skill, type Tool } from '@chyme/shared';

import {
  createSkill,
  createTool,
  deleteSkill,
  deleteTool,
  listSkills,
  listTools,
} from '../../lib/api';
import { PageHeader } from '../PageHeader';
import { RequireAuth } from '../RequireAuth';
import type { AppRoute } from '../../app/router';

const EXECUTION_OPTIONS = [
  {
    value: 'http',
    label: 'http — Chyme calls it',
    description: 'Server-side call, at most 3 rounds',
  },
  {
    value: 'client',
    label: 'client — you run it',
    description: 'The answer comes back with the call attached',
  },
];

interface ToolsPageProps {
  onNavigate: (path: AppRoute) => void;
}

/**
 * ToolsPage manages the developer's tools and skills.
 */
export function ToolsPage({ onNavigate }: ToolsPageProps) {
  return (
    <RequireAuth purpose="tools and skills">
      {(token) => <ToolsPanel token={token} onNavigate={onNavigate} />}
    </RequireAuth>
  );
}

function ToolsPanel({ token, onNavigate }: { token: string } & ToolsPageProps) {
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void Promise.all([listTools(token), listSkills(token)]).then(
      ([toolRows, skillRows]) => {
        setTools(toolRows);
        setSkills(skillRows);
        setError(null);
      },
      (cause: unknown) => setError(describeError(cause)),
    );
  }, [token]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <VStack gap={5}>
      <PageHeader
        section="Tools & skills"
        title="What the model may reach for"
        description="HTTP endpoints Chyme calls on the model's behalf, and the named instructions that frame every conversation."
        onNavigate={(path) => onNavigate(path)}
      />

      {error ? (
        <Card padding={4}>
          <Text type="supporting" color="secondary">
            {error}
          </Text>
        </Card>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
        <ToolsCard token={token} tools={tools} onToolsChange={setTools} />
        <SkillsCard token={token} skills={skills} onSkillsChange={setSkills} />
      </div>
    </VStack>
  );
}

function ToolsCard({
  token,
  tools,
  onToolsChange,
}: {
  token: string;
  tools: Tool[] | null;
  onToolsChange: (update: (current: Tool[] | null) => Tool[] | null) => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [execution, setExecution] = useState<string>('client');
  const [endpoint, setEndpoint] = useState('');
  const [method, setMethod] = useState('POST');
  const [parameters, setParameters] = useState('{\n  "type": "object",\n  "properties": {}\n}');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const isHttp = execution === 'http';
  const parametersValid = isValidJson(parameters);
  const canSubmit =
    name.trim().length > 0 &&
    parametersValid &&
    (!isHttp || endpoint.trim().length > 0) &&
    !submitting;

  const submit = async () => {
    if (!canSubmit || execution === null) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const tool = await createTool(token, {
        name: name.trim(),
        description: description.trim(),
        parameters,
        execution: execution as 'http' | 'client',
        ...(isHttp ? { endpoint: endpoint.trim(), method: method.trim() || 'POST' } : {}),
      });
      onToolsChange((current) => (current === null ? [tool] : [tool, ...current]));
      setName('');
      setDescription('');
      setEndpoint('');
      setParameters('{\n  "type": "object",\n  "properties": {}\n}');
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setSubmitting(false);
    }
  };

  const remove = async (id: string) => {
    setBusyId(id);
    try {
      await deleteTool(token, id);
      onToolsChange((current) => current?.filter((tool) => tool.id !== id) ?? current);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card padding={4}>
      <VStack gap={4}>
        <HStack gap={2} vAlign="center">
          <MagicWandIcon size={20} aria-hidden />
          <Text type="label">Tools</Text>
        </HStack>

        <VStack gap={3}>
          <HStack gap={2} vAlign="center" hAlign="between">
            <Text type="supporting" color="secondary">
              {tools === null
                ? 'Loading…'
                : `${tools.length} tool${tools.length === 1 ? '' : 's'} registered`}
            </Text>
          </HStack>
          <ToolList tools={tools} onRemove={remove} busyId={busyId} />
        </VStack>

        <Divider />

        <Text type="label">Register a tool</Text>
        <TextInput label="Name" placeholder="get_time" value={name} onChange={setName} isRequired />
        <TextInput
          label="Description"
          placeholder="What the model should use this for"
          value={description}
          onChange={setDescription}
        />
        <Selector
          label="Execution"
          options={EXECUTION_OPTIONS}
          value={execution}
          onChange={(value) => setExecution(value ?? 'client')}
          hasClear={false}
        />
        {isHttp ? (
          <HStack gap={2} vAlign="end">
            <div className="w-28">
              <TextInput label="Method" value={method} onChange={setMethod} />
            </div>
            <div className="min-w-0 flex-1">
              <TextInput
                label="Endpoint"
                placeholder="https://tools.example.com/time"
                value={endpoint}
                onChange={setEndpoint}
                description="HTTPS only; private addresses are refused."
              />
            </div>
          </HStack>
        ) : null}
        <TextArea
          label="Parameters (JSON Schema)"
          value={parameters}
          onChange={setParameters}
          rows={4}
          {...(parametersValid
            ? {}
            : { status: { type: 'error', message: 'Not valid JSON' } as const })}
        />
        {error ? (
          <p className="text-sm text-[var(--color-text-error)]" role="alert">
            {error}
          </p>
        ) : null}
        <HStack>
          <Button
            label={submitting ? 'Registering…' : 'Register tool'}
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

function ToolList({
  tools,
  onRemove,
  busyId,
}: {
  tools: Tool[] | null;
  onRemove: (id: string) => void;
  busyId: string | null;
}) {
  if (tools === null) {
    return (
      <HStack gap={2} vAlign="center">
        <Spinner size="sm" aria-label="Loading tools" />
        <Text type="supporting" color="secondary">
          Reading the registry…
        </Text>
      </HStack>
    );
  }
  if (tools.length === 0) {
    return (
      <EmptyState
        isCompact
        title="No tools yet"
        description="Register an endpoint and the model can call it mid-conversation."
        headingLevel={3}
      />
    );
  }
  return (
    <VStack gap={2}>
      {tools.map((tool) => (
        <div
          key={tool.id}
          className="flex items-center justify-between gap-3 rounded-[var(--radius-element)] border border-[var(--color-border)] px-3 py-2.5"
        >
          <div className="min-w-0">
            <HStack gap={2} vAlign="center">
              <code className="text-sm font-semibold text-[var(--color-text-primary)]">
                {tool.name}
              </code>
              <Badge variant="neutral" label={tool.execution} />
              {tool.execution === 'http' ? <Badge variant="neutral" label={tool.method} /> : null}
            </HStack>
            {tool.description ? (
              <Text type="supporting" color="secondary">
                {tool.description}
              </Text>
            ) : null}
            {tool.execution === 'http' && tool.endpoint ? (
              <Text type="supporting" color="disabled">
                {tool.endpoint}
              </Text>
            ) : null}
          </div>
          <Button
            label="Remove"
            variant="ghost"
            size="sm"
            icon={<TrashBinTrashIcon size={16} aria-hidden />}
            isLoading={busyId === tool.id}
            clickAction={() => onRemove(tool.id)}
          />
        </div>
      ))}
    </VStack>
  );
}

function SkillsCard({
  token,
  skills,
  onSkillsChange,
}: {
  token: string;
  skills: Skill[] | null;
  onSkillsChange: (update: (current: Skill[] | null) => Skill[] | null) => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const canSubmit = name.trim().length > 0 && instructions.trim().length > 0 && !submitting;

  const submit = async () => {
    if (!canSubmit) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const skill = await createSkill(token, {
        name: name.trim(),
        description: description.trim(),
        instructions: instructions.trim(),
      });
      onSkillsChange((current) => (current === null ? [skill] : [skill, ...current]));
      setName('');
      setDescription('');
      setInstructions('');
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setSubmitting(false);
    }
  };

  const remove = async (id: string) => {
    setBusyId(id);
    try {
      await deleteSkill(token, id);
      onSkillsChange((current) => current?.filter((skill) => skill.id !== id) ?? current);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card padding={4}>
      <VStack gap={4}>
        <HStack gap={2} vAlign="center">
          <PenIcon size={20} aria-hidden />
          <Text type="label">Skills</Text>
        </HStack>

        <Text type="supporting" color="secondary">
          A skill is a named block of guidance. Pass its name in the chat request and Chyme frames
          the conversation with it.
        </Text>

        <SkillList skills={skills} onRemove={remove} busyId={busyId} />

        <Divider />

        <Text type="label">Teach a skill</Text>
        <TextInput
          label="Name"
          placeholder="terse-review"
          value={name}
          onChange={setName}
          isRequired
        />
        <TextInput
          label="Description"
          placeholder="What the skill does"
          value={description}
          onChange={setDescription}
        />
        <TextArea
          label="Instructions"
          placeholder="You review code like a strict, kind reviewer…"
          value={instructions}
          onChange={setInstructions}
          rows={5}
          isRequired
        />
        {error ? (
          <p className="text-sm text-[var(--color-text-error)]" role="alert">
            {error}
          </p>
        ) : null}
        <HStack>
          <Button
            label={submitting ? 'Saving…' : 'Save skill'}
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

function SkillList({
  skills,
  onRemove,
  busyId,
}: {
  skills: Skill[] | null;
  onRemove: (id: string) => void;
  busyId: string | null;
}) {
  if (skills === null) {
    return (
      <HStack gap={2} vAlign="center">
        <Spinner size="sm" aria-label="Loading skills" />
        <Text type="supporting" color="secondary">
          Reading the skills…
        </Text>
      </HStack>
    );
  }
  if (skills.length === 0) {
    return (
      <EmptyState
        isCompact
        title="No skills yet"
        description="Capture what good looks like once; reuse it in every conversation."
        headingLevel={3}
      />
    );
  }
  return (
    <VStack gap={2}>
      {skills.map((skill) => (
        <div
          key={skill.id}
          className="flex items-center justify-between gap-3 rounded-[var(--radius-element)] border border-[var(--color-border)] px-3 py-2.5"
        >
          <div className="min-w-0">
            <code className="text-sm font-semibold text-[var(--color-text-primary)]">
              {skill.name}
            </code>
            {skill.description ? (
              <Text type="supporting" color="secondary">
                {skill.description}
              </Text>
            ) : null}
          </div>
          <Button
            label="Remove"
            variant="ghost"
            size="sm"
            icon={<TrashBinTrashIcon size={16} aria-hidden />}
            isLoading={busyId === skill.id}
            clickAction={() => onRemove(skill.id)}
          />
        </div>
      ))}
    </VStack>
  );
}

function isValidJson(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'tool_exists' || error.code === 'skill_exists') {
      return 'That name is already registered. Pick another one.';
    }
    return error.requestId ? `${error.message} (${error.requestId})` : error.message;
  }
  return 'Something unexpected happened. Try again.';
}
