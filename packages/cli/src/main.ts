/** Entrada da CLI: parse de flags pelo registro, saída humana ou `--json`. */
import { parseArgs } from 'node:util';
import { CliError, GLOBAL_ERRORS, SCHEMA, defineCommand, type CommandSpec, type FlagValues } from './registry.ts';
import { run } from './run.ts';
import { info } from './info.ts';
import { assets, check } from './assets.ts';
import { map } from './map.ts';
import { build, dev } from './web.ts';
import { create } from './create.ts';
import { serve } from './serve.ts';
import { testCmd } from './test-run.ts';
import { SESSION_COMMANDS } from './session.ts';
import { replay, runs } from './replay.ts';
import { screenshot } from './screenshot.ts';
import { netBench } from './net-bench.ts';

const describe = (c: CommandSpec) => ({
  name: c.name,
  summary: c.summary,
  positionals: c.positionals ?? [],
  flags: { ...c.flags, json: { type: 'boolean', default: false, doc: 'print versioned JSON (vibe.cli/1)' } },
  output: c.output,
  errors: { ...GLOBAL_ERRORS, ...c.errors },
});

const help = defineCommand<{ commands: ReturnType<typeof describe>[] }>({
  name: 'help',
  summary: 'List commands with their flags, output fields and error codes',
  positionals: [{ name: 'command', doc: 'show a single command' }, { name: 'subcommand', doc: "for two-word commands ('session step')" }],
  flags: { tree: { type: 'boolean', default: false, doc: 'every command with its full schema (with --json)' } },
  output: { commands: 'commands with name, summary, positionals, flags, output and errors' },
  errors: {},
  async run({ positionals }) {
    const name = positionals.length ? positionals.join(' ') : undefined;
    if (name === undefined) return { commands: COMMANDS.map(describe) };
    const cmd = COMMANDS.find((c) => c.name === name);
    if (!cmd) throw unknownCommand(name);
    return { commands: [describe(cmd)] };
  },
  human({ commands }) {
    if (commands.length > 1) return ['vibe <command> [flags]   (add --json for machine output)', '', ...commands.map((c) => `  ${c.name.padEnd(16)} ${c.summary}`), '', 'vibe help <command> shows flags and error codes.'].join('\n');
    const c = commands[0]!;
    const flags = Object.entries(c.flags).map(([n, f]) => `  --${n} <${f.type}>${f.default !== undefined ? ` (default ${f.default})` : ''}\n      ${f.doc}`);
    const errors = Object.entries(c.errors).map(([code, when]) => `  ${code.padEnd(18)} ${when}`);
    return [`vibe ${c.name} — ${c.summary}`, '', 'flags:', ...flags, '', 'errors:', ...errors].join('\n');
  },
});

export const COMMANDS: CommandSpec<any>[] = [create, run, replay, runs, screenshot, testCmd, dev, serve, netBench, build, info, assets, check, map, ...SESSION_COMMANDS, help];

function unknownCommand(name: string) {
  const group = COMMANDS.filter((c) => c.name.startsWith(`${name} `));
  if (group.length) return new CliError('unknown-command', `'${name}' needs a subcommand`, { expected: group.map((c) => c.name).join(' | '), hint: `vibe help ${group[0]!.name}` });
  return new CliError('unknown-command', `unknown command '${name}'`, { expected: COMMANDS.map((c) => c.name).join(' | '), hint: 'vibe help --tree --json lists every command' });
}

export interface MainIO {
  cwd: string;
  stdout(text: string): void;
  stderr(text: string): void;
}

/** Roda a CLI e devolve o exit code: 0 ok, 1 erro do comando, 2 uso errado. */
export async function main(argv: string[], io: MainIO): Promise<number> {
  const json = argv.includes('--json');
  try {
    let [name = 'help', ...rest] = argv;
    if (name.startsWith('-')) [name, rest] = ['help', argv];
    // Comandos de duas palavras ('session step'): o segundo argumento faz parte do nome.
    if (rest[0] && !rest[0].startsWith('-') && COMMANDS.some((c) => c.name === `${name} ${rest[0]}`)) [name, rest] = [`${name} ${rest[0]}`, rest.slice(1)];
    const cmd = COMMANDS.find((c) => c.name === name);
    if (!cmd) throw unknownCommand(name);
    if (rest.includes('--help') || rest.includes('-h')) return main(['help', cmd.name, ...(json ? ['--json'] : [])], io);

    const { flags, positionals } = parse(cmd, rest);
    const out = await cmd.run({ flags, positionals, io: { cwd: io.cwd } });
    io.stdout(json ? JSON.stringify({ schema: SCHEMA, command: cmd.name, ...out }) : cmd.human(out));
    return 0;
  } catch (err) {
    const e = err instanceof CliError ? err : new CliError('internal', (err as Error)?.message ?? String(err), { hint: 'this is a CLI bug; please report it with the command you ran' });
    if (json) io.stdout(JSON.stringify(e));
    else io.stderr(`error ${e.code}: ${e.message}${e.fields.source ? `\n  at ${e.fields.source}` : ''}${e.fields.hint ? `\n  hint: ${e.fields.hint}` : ''}`);
    return e.code === 'usage' || e.code === 'unknown-command' ? 2 : 1;
  }
}

function parse(cmd: CommandSpec, args: string[]): { flags: FlagValues; positionals: string[] } {
  const options: Record<string, { type: 'string' | 'boolean' }> = { json: { type: 'boolean' } };
  for (const [n, f] of Object.entries(cmd.flags)) options[n] = { type: f.type === 'boolean' ? 'boolean' : 'string' };
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true, allowNegative: true });
  } catch (err) {
    throw new CliError('usage', (err as Error).message, { expected: Object.keys(options).map((n) => `--${n}`).join(' '), hint: `vibe help ${cmd.name}` });
  }
  const max = cmd.positionals?.length ?? 0;
  if (parsed.positionals.length > max) throw new CliError('usage', `unexpected argument '${parsed.positionals[max]}'`, { hint: `vibe help ${cmd.name}` });
  const flags: FlagValues = {};
  for (const [n, f] of Object.entries(cmd.flags)) {
    const raw = parsed.values[n] as string | boolean | undefined;
    if (raw === undefined) { flags[n] = f.default; continue; }
    if (f.type !== 'number') { flags[n] = raw; continue; }
    const num = Number(raw);
    if (raw === '' || !Number.isFinite(num)) throw new CliError('usage', `--${n} expects a number, got '${raw}'`, { expected: 'number', hint: `vibe help ${cmd.name}` });
    flags[n] = num;
  }
  return { flags, positionals: parsed.positionals };
}
