/**
 * The tools a model may call and the skills that frame a conversation, plus
 * the usage ledger. Every query carries the owner. A row belonging to
 * another developer is not returned, so one developer can never read or run
 * another's tools.
 */

import type { Supabase } from './supabase';
import {
  ErrNotFound,
  floatValue,
  numberValue,
  parseSkill,
  parseTool,
  type RequestLog,
  type Skill,
  type Tool,
  type UsageSummary,
} from './types';
import { formatTime } from '../lib/time';

const toolColumns =
  'id,user_id,name,description,parameters,execution,endpoint,method,created_at,updated_at';

const skillColumns = 'id,user_id,name,description,instructions,created_at,updated_at';

// --- Tools -----------------------------------------------------------------

/** ListTools returns the tools of one user. */
export async function listTools(db: Supabase, userID: string): Promise<Tool[]> {
  if (!userID.trim()) throw new Error('chyme: an owner is required');
  const query = new URLSearchParams({
    user_id: `eq.${userID}`,
    select: toolColumns,
    order: 'created_at.asc',
  });
  const rows = await dbRows(db, 'GET', `/rest/v1/tools?${query.toString()}`);
  return rows.map((row) => parseTool(row));
}

/** ToolByName returns one tool of one user. */
export async function toolByName(db: Supabase, userID: string, name: string): Promise<Tool> {
  if (!userID.trim() || !name.trim()) throw ErrNotFound;
  const query = new URLSearchParams({
    user_id: `eq.${userID}`,
    name: `eq.${name}`,
    select: toolColumns,
    limit: '1',
  });
  const rows = await dbRows(db, 'GET', `/rest/v1/tools?${query.toString()}`);
  if (rows.length === 0) throw ErrNotFound;
  return parseTool(rows[0] as Record<string, unknown>);
}

/** InsertTool stores a tool of one user. */
export async function insertTool(
  db: Supabase,
  userID: string,
  tool: Omit<Tool, 'id' | 'created_at' | 'updated_at'>,
): Promise<Tool> {
  if (!userID.trim()) throw new Error('chyme: an owner is required');
  const parameters = tool.parameters == null ? {} : tool.parameters;
  const row: Record<string, unknown> = {
    user_id: userID,
    name: tool.name,
    description: tool.description,
    parameters,
    execution: tool.execution,
    method: tool.method,
    updated_at: formatTime(new Date()),
  };
  if (tool.endpoint) row['endpoint'] = tool.endpoint;

  const rows = await dbRows(db, 'POST', '/rest/v1/tools?on_conflict=user_id,name', {
    Prefer: 'resolution=ignore-duplicates,return=representation',
    body: row,
  });
  if (rows.length === 0) {
    throw new Error('chyme: database is unavailable: the tool was not stored');
  }
  return parseTool(rows[0] as Record<string, unknown>);
}

/** DeleteTool removes one tool of one user. */
export async function deleteTool(db: Supabase, userID: string, id: string): Promise<void> {
  if (!userID.trim() || !id.trim()) throw ErrNotFound;
  const query = new URLSearchParams({ user_id: `eq.${userID}`, id: `eq.${id}` });
  await dbRows(db, 'DELETE', `/rest/v1/tools?${query.toString()}`);
}

// --- Skills ----------------------------------------------------------------

/** ListSkills returns the skills of one user. */
export async function listSkills(db: Supabase, userID: string): Promise<Skill[]> {
  if (!userID.trim()) throw new Error('chyme: an owner is required');
  const query = new URLSearchParams({
    user_id: `eq.${userID}`,
    select: skillColumns,
    order: 'created_at.asc',
  });
  const rows = await dbRows(db, 'GET', `/rest/v1/skills?${query.toString()}`);
  return rows.map((row) => parseSkill(row));
}

/** SkillByName returns one skill of one user. */
export async function skillByName(db: Supabase, userID: string, name: string): Promise<Skill> {
  if (!userID.trim() || !name.trim()) throw ErrNotFound;
  const query = new URLSearchParams({
    user_id: `eq.${userID}`,
    name: `eq.${name}`,
    select: skillColumns,
    limit: '1',
  });
  const rows = await dbRows(db, 'GET', `/rest/v1/skills?${query.toString()}`);
  if (rows.length === 0) throw ErrNotFound;
  return parseSkill(rows[0] as Record<string, unknown>);
}

/** InsertSkill stores a skill of one user. */
export async function insertSkill(
  db: Supabase,
  userID: string,
  skill: Omit<Skill, 'id' | 'created_at' | 'updated_at'>,
): Promise<Skill> {
  if (!userID.trim()) throw new Error('chyme: an owner is required');
  const row: Record<string, unknown> = {
    user_id: userID,
    name: skill.name,
    description: skill.description,
    instructions: skill.instructions,
    updated_at: formatTime(new Date()),
  };

  const rows = await dbRows(db, 'POST', '/rest/v1/skills?on_conflict=user_id,name', {
    Prefer: 'resolution=ignore-duplicates,return=representation',
    body: row,
  });
  if (rows.length === 0) {
    throw new Error('chyme: database is unavailable: the skill was not stored');
  }
  return parseSkill(rows[0] as Record<string, unknown>);
}

/** DeleteSkill removes one skill of one user. */
export async function deleteSkill(db: Supabase, userID: string, id: string): Promise<void> {
  if (!userID.trim() || !id.trim()) throw ErrNotFound;
  const query = new URLSearchParams({ user_id: `eq.${userID}`, id: `eq.${id}` });
  await dbRows(db, 'DELETE', `/rest/v1/skills?${query.toString()}`);
}

// --- Usage ledger -----------------------------------------------------------

/** RecordRequestLog writes one request's usage. */
export async function recordRequestLog(
  db: Supabase,
  userID: string,
  entry: RequestLog,
): Promise<void> {
  if (!userID.trim()) throw new Error('chyme: an owner is required');
  const row: Record<string, unknown> = {
    user_id: userID,
    provider: entry.provider,
    model: entry.model,
    surface: entry.surface,
    status: entry.status,
    error_code: entry.error_code ?? '',
    prompt_tokens: entry.prompt_tokens,
    completion_tokens: entry.completion_tokens,
    latency_ms: entry.latency_ms,
    estimated_cost: entry.estimated_cost,
  };
  await dbRows(db, 'POST', '/rest/v1/request_logs', { body: row });
}

/**
 * RequestLogSummary reads the usage of one developer over a period.
 *
 * The rows are read with the owner in the filter and reduced in the API, so
 * the browser never sees a row that belongs to somebody else.
 */
export async function requestLogSummary(
  db: Supabase,
  userID: string,
  since: Date,
): Promise<UsageSummary> {
  if (!userID.trim()) throw new Error('chyme: an owner is required');
  const query = new URLSearchParams({
    user_id: `eq.${userID}`,
    created_at: `gte.${since.toISOString().replace(/\.\d{3}Z$/, 'Z')}`,
    select:
      'provider,model,status,error_code,prompt_tokens,completion_tokens,latency_ms,estimated_cost',
    limit: '5000',
  });
  const rows = await dbRows(db, 'GET', `/rest/v1/request_logs?${query.toString()}`);

  const summary: UsageSummary = {
    requests: 0,
    failed: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    estimated_cost: 0,
    average_latency_ms: 0,
    p50_latency_ms: 0,
    p90_latency_ms: 0,
    p99_latency_ms: 0,
    error_breakdown: {},
    by_provider: {},
    by_model: {},
  };
  let totalLatency = 0;
  const latencies: number[] = [];

  for (const row of rows) {
    const provider = typeof row['provider'] === 'string' ? row['provider'] : '';
    const model = typeof row['model'] === 'string' ? row['model'] : '';
    const status = typeof row['status'] === 'string' ? row['status'] : '';
    const errorCode =
      typeof row['error_code'] === 'string' && row['error_code'] !== '' ? row['error_code'] : '';
    const prompt = numberValue(row['prompt_tokens']);
    const completion = numberValue(row['completion_tokens']);
    const latency = numberValue(row['latency_ms']);
    const cost = floatValue(row['estimated_cost']);

    summary.requests += 1;
    totalLatency += latency;
    latencies.push(latency);
    summary.prompt_tokens += prompt;
    summary.completion_tokens += completion;
    summary.estimated_cost += cost;
    const failed = status !== '' && status !== 'ok';
    if (failed) {
      summary.failed += 1;
      const code = errorCode || 'unknown';
      summary.error_breakdown[code] = (summary.error_breakdown[code] ?? 0) + 1;
    }

    const perProvider = summary.by_provider[provider] ?? {
      requests: 0,
      failed: 0,
      prompt_tokens: 0,
      completion_tokens: 0,
      estimated_cost: 0,
    };
    perProvider.requests += 1;
    if (failed) perProvider.failed += 1;
    perProvider.prompt_tokens += prompt;
    perProvider.completion_tokens += completion;
    perProvider.estimated_cost += cost;
    summary.by_provider[provider] = perProvider;

    const perModel = summary.by_model[model] ?? {
      provider,
      requests: 0,
      prompt_tokens: 0,
      completion_tokens: 0,
      estimated_cost: 0,
    };
    perModel.provider = provider;
    perModel.requests += 1;
    perModel.prompt_tokens += prompt;
    perModel.completion_tokens += completion;
    perModel.estimated_cost += cost;
    summary.by_model[model] = perModel;
  }

  if (summary.requests > 0) {
    summary.average_latency_ms = Math.trunc(totalLatency / summary.requests);
    latencies.sort((a, b) => a - b);
    const nearestRank = (q: number): number => {
      const index = Math.ceil((q / 100) * latencies.length) - 1;
      return latencies[Math.max(0, index)] ?? 0;
    };
    summary.p50_latency_ms = nearestRank(50);
    summary.p90_latency_ms = nearestRank(90);
    summary.p99_latency_ms = nearestRank(99);
  }
  return summary;
}

// --- plumbing ---------------------------------------------------------------

/** Thin wrapper so the row readers go through the client's bounds and error mapping. */
async function dbRows(
  db: Supabase,
  method: string,
  path: string,
  options: { Prefer?: string; body?: unknown } = {},
): Promise<Record<string, unknown>[]> {
  return db.request(method, path, options);
}
