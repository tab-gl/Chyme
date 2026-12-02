/**
 * The adapters that connect the chat service to the Chyme database.
 *
 * They are small on purpose: the chat service knows what it needs, and
 * these types translate between that and the tables of the Chyme project.
 */

import { listTools, listSkills, recordRequestLog, type Supabase } from '../store';
import type { RequestLog } from '../store/types';
import type {
  CredentialSource,
  SkillSource,
  ToolDefinition,
  ToolSource,
  UsageEntry,
  UsageSink,
} from './service';
import type { PostgresVault } from '../vault/vault';
import type { Credential } from '../vault/vault';

/** Vault-backed credential source for the chat service. */
export class VaultCredentialSource implements CredentialSource {
  constructor(private readonly vault: PostgresVault) {}

  async list(userID: string): Promise<Credential[]> {
    return this.vault.list(userID);
  }

  async secretFor(userID: string, provider: string, label: string): Promise<string> {
    return this.vault.secretFor(userID, provider, label);
  }
}

/** Skill store backed by the Chyme database. */
export class SkillStore implements SkillSource {
  constructor(private readonly db: Supabase | null) {}

  /**
   * Returns the instructions of the named skills. A skill that does not
   * exist is skipped rather than refused: a conversation that names a skill
   * the developer has since deleted should still run.
   */
  async instructions(userID: string, names: string[]): Promise<string[]> {
    if (!this.db) return [];

    const skills = await listSkills(this.db, userID);
    const byName = new Map<string, string>();
    for (const skill of skills) byName.set(skill.name, skill.instructions);

    const instructions: string[] = [];
    for (const rawName of names) {
      const name = rawName.trim();
      if (!name) continue;
      const instruction = byName.get(name);
      if (instruction && instruction.trim()) instructions.push(instruction);
    }
    return instructions;
  }
}

/** Tool store backed by the Chyme database. */
export class ToolStore implements ToolSource {
  constructor(private readonly db: Supabase | null) {}

  /** Returns the named tools of one developer. */
  async tools(userID: string, names: string[]): Promise<ToolDefinition[]> {
    if (!this.db) return [];

    const stored = await listTools(this.db, userID);
    const byName = new Map<string, ToolDefinition>();
    for (const tool of stored) {
      byName.set(tool.name, {
        name: tool.name,
        description: tool.description,
        parameters:
          typeof tool.parameters === 'string'
            ? tool.parameters
            : JSON.stringify(tool.parameters ?? {}),
        execution: tool.execution,
        endpoint: tool.endpoint,
        method: tool.method,
      });
    }

    const tools: ToolDefinition[] = [];
    for (const rawName of names) {
      const name = rawName.trim();
      if (!name) continue;
      const tool = byName.get(name);
      if (tool) tools.push(tool);
    }
    return tools;
  }
}

/** Writes the usage of a request into the request ledger. */
export class UsageRecorder implements UsageSink {
  constructor(private readonly db: Supabase | null) {}

  async record(entry: UsageEntry): Promise<void> {
    if (!this.db) return;
    const log: RequestLog = {
      provider: entry.provider,
      model: entry.model,
      surface: entry.surface,
      status: entry.status,
      error_code: entry.errorCode ?? '',
      prompt_tokens: entry.promptTokens,
      completion_tokens: entry.completionTokens,
      latency_ms: entry.latencyMs,
      estimated_cost: entry.estimatedCost,
    };
    await recordRequestLog(this.db, entry.userID, log);
  }
}
