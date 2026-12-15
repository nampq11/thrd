import { readFile } from 'node:fs/promises';
import { ThreadsAPIError } from './client/threads-client.js';
import { describeGraphFailure } from './graph-error.js';
import { MarketingClient, marketingOperations } from './marketing/adapter.js';
import { operations, type InputProperty, type Operation } from './operations.js';
import type { ThreadsSession } from './session.js';

export class UsageError extends Error {}

export function describeCliFailure(error: unknown): string {
  if (error instanceof ThreadsAPIError && error.statusCode !== undefined) {
    return describeGraphFailure('Threads API request failed', error.statusCode, error.response);
  }
  return error instanceof Error ? error.message : 'Unexpected Threads error.';
}

function optionName(field: string): string {
  return `--${field.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

const flagPlaceholders: Record<InputProperty['type'], string> = {
  array: 'a,b,…',
  boolean: '[true|false]',
  number: 'N',
  string: '<value>',
};

function synopsis(operation: Operation): string {
  const { properties, required } = operation.tool.inputSchema;
  const positional =
    operation.positional && (required?.includes(operation.positional) ? ' <id>' : ' [id]');
  const flags = Object.entries(properties)
    .filter(([field]) => field !== operation.positional)
    .map(([field, property]) => {
      const flag = `${optionName(field)} ${flagPlaceholders[property.type]}`;
      return required?.includes(field) ? flag : `[${flag}]`;
    });
  return [operation.command.join(' ') + (positional || ''), ...flags, '[--json]'].join(' ');
}

const authDescriptions = {
  login: 'Sign in with Meta OAuth in your browser',
  status: 'Show the local session without calling Meta',
};

const usage = `Usage: thrd [command]

  (no arguments)             Start MCP on stdio
  auth login [--json]        ${authDescriptions.login}
  auth status [--json]       ${authDescriptions.status}
  marketing --help          Show marketing workspace commands
  ${operations.map(synopsis).join('\n  ')}
  skill                      Print the agent guide for this CLI
  -h, --help                 Show this help (or append --help to a Threads command)`;

function wantsHelp(args: string[]): boolean {
  return args.includes('--help') || (args.length === 1 && args[0] === '-h');
}

function parseValue(flag: string, property: InputProperty, raw: string): unknown {
  switch (property.type) {
    case 'array': {
      const items = raw.split(',').map((item) => item.trim());
      if (items.some((item) => !item)) throw new UsageError(`${flag} needs comma-separated names.`);
      return items;
    }
    case 'number': {
      const value = Number(raw);
      if (!raw.trim() || !Number.isFinite(value)) throw new UsageError(`${flag} needs a number.`);
      return value;
    }
    case 'boolean':
      if (raw !== 'true' && raw !== 'false') throw new UsageError(`${flag} must be true or false.`);
      return raw === 'true';
    case 'string':
      return raw;
  }
}

function parseInput(operation: Operation, args: string[]) {
  const flags = new Map(
    Object.entries(operation.tool.inputSchema.properties).map(([key, property]) => [
      optionName(key),
      { key, property },
    ])
  );
  const input = new Map<string, unknown>();
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--') && operation.positional && !input.has(operation.positional)) {
      input.set(operation.positional, arg);
      continue;
    }
    if (arg === '--json' && !json) {
      json = true;
      continue;
    }
    const equals = arg.indexOf('=');
    const flag = equals === -1 ? arg : arg.slice(0, equals);
    const option = flags.get(flag);
    if (!option || input.has(option.key)) throw new UsageError('Unexpected or repeated argument.');
    let raw: string;
    if (equals !== -1) {
      raw = arg.slice(equals + 1);
    } else if (
      option.property.type === 'boolean' &&
      args[i + 1] !== 'true' &&
      args[i + 1] !== 'false'
    ) {
      raw = 'true';
    } else {
      const value = args[++i];
      if (value === undefined || value.startsWith('--')) {
        const hint =
          value !== undefined && option.property.type === 'string'
            ? ` If the value starts with --, pass it as ${flag}=<value>.`
            : '';
        throw new UsageError(`${flag} needs a value.${hint}`);
      }
      raw = value;
    }
    input.set(option.key, parseValue(flag, option.property, raw));
  }
  return { json, input: Object.fromEntries(input) };
}

async function runMarketingCli(args: string[], client: MarketingClient): Promise<string> {
  const [name, ...flags] = args;
  const operation = marketingOperations.find((entry) => entry.name === name);
  if (!name || wantsHelp(args)) {
    const inputFlags = "[--input '<JSON object>'] [--json]";
    if (operation) {
      return `Usage: thrd marketing ${operation.name} ${inputFlags}\n\n${operation.tool.description}\n${JSON.stringify(operation.tool.inputSchema, null, 2)}`;
    }
    const commands = marketingOperations
      .map((entry) => `  ${entry.name.padEnd(24)} ${entry.tool.description}`)
      .join('\n');
    return `Usage: thrd marketing <operation> ${inputFlags}
       thrd marketing mcp
       thrd marketing serve
       thrd marketing worker [--once]

${commands}

CLI and MCP: the assistant token selects the workspace and Threads account.
Set both THRD_MARKETING_URL and THRD_MARKETING_TOKEN to override the file.
Setting only one is an error. Leave both unset to use ~/.thrd/settings.json:
  {"marketing":{"url":"https://thrd.example.com","token":"YOUR_ASSISTANT_TOKEN"}}
Keep the file private (chmod 600 on POSIX) and out of Git.`;
  }
  if (!operation) throw new UsageError('Unknown marketing operation.');

  let input: string | undefined;
  let json = false;
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index];
    if (flag === '--json' && !json) {
      json = true;
    } else if ((flag === '--input' || flag.startsWith('--input=')) && input === undefined) {
      input = flag === '--input' ? flags[++index] : flag.slice('--input='.length);
      if (!input) throw new UsageError('--input needs a JSON object.');
    } else {
      throw new UsageError('Unexpected or repeated argument.');
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input ?? '{}');
  } catch {
    throw new UsageError('--input needs valid JSON.');
  }
  return JSON.stringify(await client.execute(operation, parsed), null, json ? 0 : 2);
}

export async function runCli(
  args: string[],
  session: ThreadsSession,
  marketing = new MarketingClient()
): Promise<string> {
  const [command, subcommand, ...rest] = args;
  if (args.length === 1 && (command === '-h' || command === '--help')) return usage;
  if (args.length === 1 && command === 'skill') {
    const root = import.meta.url.endsWith('.ts') ? '../../../' : '../';
    const guide = new URL(`${root}skills/threads/references/usage.md`, import.meta.url);
    return (await readFile(guide, 'utf8')).trimEnd();
  }

  if (command === 'marketing') return runMarketingCli(args.slice(1), marketing);

  if (command === 'auth' && (subcommand === 'login' || subcommand === 'status')) {
    if (wantsHelp(rest)) {
      return `Usage: thrd auth ${subcommand} [--json]\n\n${authDescriptions[subcommand]}`;
    }
    const json = rest.length === 1 && rest[0] === '--json';
    if (rest.length > 0 && !json) throw new UsageError('Unexpected or repeated argument.');
    const status = subcommand === 'login' ? await session.login() : await session.status();
    return JSON.stringify(status, null, json ? 0 : 2);
  }

  const operation = operations.find((op) => op.command.every((part, i) => args[i] === part));
  if (!operation) throw new UsageError('Unknown command.');
  const flags = args.slice(operation.command.length);
  if (wantsHelp(flags)) {
    const fields = Object.entries(operation.tool.inputSchema.properties).map(
      ([field, property]) =>
        `  ${optionName(field)}: ${property.description}${property.type === 'string' && property.enum ? ` (${property.enum.join(', ')})` : ''}`
    );
    return `Usage: thrd ${synopsis(operation)}\n\n${operation.tool.description}\n${fields.join('\n')}`;
  }

  const { json, input } = parseInput(operation, flags);
  const prepared = operation.prepare(input);
  if (!prepared.ok) {
    throw new UsageError(
      prepared.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join('; ')
    );
  }
  return JSON.stringify(await prepared.execute(await session.connect('cli')), null, json ? 0 : 2);
}
