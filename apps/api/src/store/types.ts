/**
 * Typed row shapes shared by the store methods.
 *
 * Rows arrive from PostgREST as JSON objects; the parsers below validate the
 * fields Chyme relies on and leave everything else untouched.
 */

import { parseTime } from '../lib/time';

export const ErrNotFound = new Error('chyme: record not found');
export const ErrUnavailable = new Error('chyme: database is unavailable');
export const ErrConflict = new Error('chyme: the record already exists');

export interface User {
  id: string;
  ace_id_sub: string;
  email: string;
  display_name: string;
  avatar_url: string;
  created_at?: Date;
  updated_at?: Date;
}

export interface Tool {
  id: string;
  name: string;
  description: string;
  /** The JSON schema of the tool's arguments. */
  parameters: unknown;
  execution: string;
  endpoint?: string;
  method: string;
  created_at?: Date;
  updated_at?: Date;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  instructions: string;
  created_at?: Date;
  updated_at?: Date;
}

export interface RequestLog {
  id?: string;
  provider: string;
  model: string;
  surface: string;
  status: string;
  error_code?: string;
  prompt_tokens: number;
  completion_tokens: number;
  latency_ms: number;
  estimated_cost: number;
  created_at?: Date;
}

export interface ProviderUsage {
  requests: number;
  failed: number;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_cost: number;
}

export interface ModelUsage {
  provider: string;
  requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_cost: number;
}

export interface UsageSummary {
  requests: number;
  failed: number;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_cost: number;
  average_latency_ms: number;
  p50_latency_ms: number;
  p90_latency_ms: number;
  p99_latency_ms: number;
  error_breakdown: Record<string, number>;
  by_provider: Record<string, ProviderUsage>;
  by_model: Record<string, ModelUsage>;
}

/** parseUser maps a database row to a User. */
export function parseUser(row: Record<string, unknown>): User {
  const user: User = {
    id: stringValue(row['id']),
    ace_id_sub: stringValue(row['ace_id_sub']),
    email: stringValue(row['email']),
    display_name: stringValue(row['display_name']),
    avatar_url: stringValue(row['avatar_url']),
  };
  const created = parseTime(stringValue(row['created_at']) || undefined);
  if (created) user.created_at = created;
  const updated = parseTime(stringValue(row['updated_at']) || undefined);
  if (updated) user.updated_at = updated;
  if (!user.id || !user.ace_id_sub) {
    throw new Error('chyme: database is unavailable: the user row is incomplete');
  }
  return user;
}

/** parseTool maps a database row to a Tool. */
export function parseTool(row: Record<string, unknown> | null): Tool {
  if (!row) throw ErrNotFound;
  const tool: Tool = {
    id: stringValue(row['id']),
    name: stringValue(row['name']),
    description: stringValue(row['description']),
    execution: stringValue(row['execution']),
    endpoint: stringValue(row['endpoint']) || undefined,
    method: stringValue(row['method']),
    parameters: parametersValue(row['parameters']),
  };
  if (!tool.id || !tool.name) {
    throw new Error('chyme: database is unavailable: the tool row is incomplete');
  }
  const created = parseTime(stringValue(row['created_at']) || undefined);
  if (created) tool.created_at = created;
  const updated = parseTime(stringValue(row['updated_at']) || undefined);
  if (updated) tool.updated_at = updated;
  return tool;
}

/** parseSkill maps a database row to a Skill. */
export function parseSkill(row: Record<string, unknown> | null): Skill {
  if (!row) throw ErrNotFound;
  const skill: Skill = {
    id: stringValue(row['id']),
    name: stringValue(row['name']),
    description: stringValue(row['description']),
    instructions: stringValue(row['instructions']),
  };
  if (!skill.id || !skill.name) {
    throw new Error('chyme: database is unavailable: the skill row is incomplete');
  }
  const created = parseTime(stringValue(row['created_at']) || undefined);
  if (created) skill.created_at = created;
  const updated = parseTime(stringValue(row['updated_at']) || undefined);
  if (updated) skill.updated_at = updated;
  return skill;
}

/** PostgREST returns jsonb columns decoded. Pass a string through as raw JSON, encode anything else. */
export function parametersValue(value: unknown): unknown {
  if (value == null) return {};
  return value;
}

export function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

export function numberValue(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : 0;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
  }
  return 0;
}

export function floatValue(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}
