import { FleetError } from './errors.js';

export interface OptionSpec {
  name: string;
  type: 'boolean' | 'string' | 'multi';
  alias?: string;
}

export interface ParsedArgs {
  positionals: string[];
  values: Map<string, string | boolean | string[]>;
}

/**
 * Tiny hand-rolled argument parser (zero runtime dependencies).
 * Supports `--flag`, `--opt value`, `--opt=value`, repeatable options, `-h`,
 * and `--` to end option parsing. Unknown options are hard errors.
 */
export function parseArgs(argv: string[], specs: OptionSpec[]): ParsedArgs {
  const byName = new Map<string, OptionSpec>();
  const byAlias = new Map<string, OptionSpec>();
  for (const spec of specs) {
    byName.set(spec.name, spec);
    if (spec.alias) byAlias.set(spec.alias, spec);
  }

  const positionals: string[] = [];
  const values = new Map<string, string | boolean | string[]>();
  let i = 0;
  let optionsEnded = false;

  while (i < argv.length) {
    const arg = argv[i]!;
    if (optionsEnded) {
      positionals.push(arg);
      i += 1;
      continue;
    }
    if (arg === '--') {
      optionsEnded = true;
      i += 1;
      continue;
    }
    if (arg === '-h') {
      values.set('help', true);
      i += 1;
      continue;
    }
    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eq = body.indexOf('=');
      const name = eq >= 0 ? body.slice(0, eq) : body;
      const inline = eq >= 0 ? body.slice(eq + 1) : undefined;
      const spec = byName.get(name) ?? byAlias.get(name);
      if (!spec) {
        throw new FleetError(`Unknown option: --${name}. Run "fleetdeck --help" for usage.`);
      }
      if (spec.type === 'boolean') {
        if (inline !== undefined) {
          throw new FleetError(`Option --${spec.name} does not take a value.`);
        }
        values.set(spec.name, true);
        i += 1;
        continue;
      }
      let value: string | undefined = inline;
      if (value === undefined) {
        const next = argv[i + 1];
        if (next === undefined || (next.startsWith('--') && next.length > 2)) {
          throw new FleetError(`Option --${spec.name} requires a value.`);
        }
        value = next;
        i += 2;
      } else {
        i += 1;
      }
      if (spec.type === 'multi') {
        const existing = values.get(spec.name);
        const list = Array.isArray(existing) ? existing : [];
        list.push(value);
        values.set(spec.name, list);
      } else {
        values.set(spec.name, value);
      }
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      const spec = byAlias.get(arg.slice(1));
      if (spec) {
        if (spec.type === 'boolean') {
          values.set(spec.name, true);
          i += 1;
          continue;
        }
        throw new FleetError(`Please write option --${spec.name} in long form.`);
      }
      throw new FleetError(`Unknown option: ${arg}. Put "--" before a task that starts with a dash.`);
    }
    positionals.push(arg);
    i += 1;
  }

  return { positionals, values };
}

export function getString(parsed: ParsedArgs, name: string): string | undefined {
  const value = parsed.values.get(name);
  return typeof value === 'string' ? value : undefined;
}

export function getBoolean(parsed: ParsedArgs, name: string): boolean {
  return parsed.values.get(name) === true;
}

export function getStrings(parsed: ParsedArgs, name: string): string[] {
  const value = parsed.values.get(name);
  return Array.isArray(value) ? value : [];
}

export function requirePositionals(parsed: ParsedArgs, count: number, usage: string): string[] {
  if (parsed.positionals.length !== count) {
    throw new FleetError(`Expected ${count} argument${count === 1 ? '' : 's'}.\nUsage: ${usage}`);
  }
  return parsed.positionals;
}
