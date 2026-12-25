import { FleetError } from '../errors.js';
import type { ResolvedAgentSpec } from '../types.js';
import { validateAgentId } from '../util.js';
import { BUILTIN_PROCESS_DEFS, BuiltinCommandAdapter, CustomCommandAdapter, isProcessName, isSimName } from './adapters.js';
import { SimAdapter } from './sim.js';
import type { AgentAdapter } from './types.js';

export type { AgentAdapter, AgentContext, AdapterOutcome } from './types.js';
export { SimAdapter } from './sim.js';
export { renderCustomCommand, BUILTIN_PROCESS_DEFS } from './adapters.js';

export const DEFAULT_AGENTS = ['sim', 'echo'];

/**
 * Expand agent names plus custom command definitions into validated specs.
 * Custom definitions override built-in names of the same id.
 */
export function resolveAgentSpecs(
  names: string[],
  customCommands: Record<string, string> = {},
): ResolvedAgentSpec[] {
  const normalizedCustom = new Map<string, string>();
  for (const [rawName, rawCommand] of Object.entries(customCommands)) {
    const id = validateAgentId(rawName.trim().toLowerCase());
    const command = rawCommand.trim();
    if (!command) {
      throw new FleetError(`Custom command for agent "${id}" must not be empty. Usage: --agent ${id}="<command> {prompt}"`);
    }
    normalizedCustom.set(id, command);
  }

  if (names.length === 0) {
    throw new FleetError('At least one agent is required. Use --agents sim,echo or pick real CLIs.');
  }

  const specs: ResolvedAgentSpec[] = [];
  const seen = new Set<string>();
  for (const rawName of names) {
    const id = validateAgentId(rawName.trim().toLowerCase());
    if (seen.has(id)) {
      throw new FleetError(
        `Duplicate agent id "${id}". Each candidate needs a unique name; define another with --agent ${id}2="<command> {prompt}".`,
      );
    }
    seen.add(id);

    const custom = normalizedCustom.get(id);
    if (custom !== undefined) {
      specs.push({
        id,
        adapter: 'custom',
        kind: 'custom',
        command: custom,
        commandTemplate: custom,
      });
      continue;
    }
    if (isSimName(id)) {
      specs.push({
        id,
        adapter: id,
        kind: 'sim',
        command: `built-in deterministic ${id} adapter`,
      });
      continue;
    }
    if (isProcessName(id) && BUILTIN_PROCESS_DEFS[id]) {
      specs.push({
        id,
        adapter: id,
        kind: 'builtin',
        command: BUILTIN_PROCESS_DEFS[id]!.display,
      });
      continue;
    }
    throw new FleetError(
      `Unknown agent "${id}". Built-ins: claude, codex, opencode, gemini, sim, echo. ` +
        `For a custom command use: --agent ${id}="my-agent {prompt}".`,
    );
  }
  return specs;
}

export function createAdapter(spec: ResolvedAgentSpec): AgentAdapter {
  if (spec.kind === 'sim') {
    return new SimAdapter(spec.adapter === 'echo' ? 'echo' : 'sim');
  }
  if (spec.kind === 'custom') {
    return new CustomCommandAdapter(spec.commandTemplate ?? spec.command);
  }
  if (isProcessName(spec.adapter)) {
    return new BuiltinCommandAdapter(spec.adapter);
  }
  throw new FleetError(`No adapter available for agent "${spec.id}" (${spec.adapter}).`);
}
