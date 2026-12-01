/** `vibe info`: o que a descoberta achou no projeto (cenas, componentes, eventos, saves, input). */
import { effectiveNet, type Field } from '@vibe-engine/core';
import { CliError, defineCommand } from './registry.ts';
import { PROJECT_ERRORS, loadProject } from './project.ts';

interface FieldInfo { kind: string; default: unknown; doc?: string }

export interface InfoOutput {
  name: string | null;
  dimension: '2d' | '3d';
  tickRate: number;
  startScene: string | null;
  input: { file: string; actions: Record<string, string> } | null;
  scenes: Array<{ id: string; file: string; systems: string[]; listeners: string[]; next: string | null }>;
  components: Array<{ id: string; file: string; fields: Record<string, FieldInfo> }>;
  events: Array<{ id: string; file: string }>;
  saves: Array<{ id: string; file: string }>;
  resources: Array<{ id: string; file: string }>;
  /** Rede com os padrões preenchidos (null = single-player). */
  net: ReturnType<typeof effectiveNet> | null;
}

export const info = defineCommand<InfoOutput>({
  name: 'info',
  summary: 'Show what the project defines: scenes, components (with schemas), events, saves, resources, input',
  flags: {
    component: { type: 'string', doc: 'show only this component' },
  },
  output: {
    'name, dimension, tickRate, startScene': 'from vibe.config.ts',
    input: 'input file and action → type',
    scenes: 'id (file name), file, systems, listeners, next',
    components: 'id, file, fields: name → { kind, default, doc }',
    'events, saves, resources': 'id and file',
    net: 'multiplayer settings in effect (config + engine defaults): snapshotEvery, snapshotsPerSecond, interpolation { ticks, ms } or false, teleport, targetBuffer, lagCompensation; null when single-player',
  },
  errors: {
    ...PROJECT_ERRORS,
    'component-not-found': 'no discovered component has the id passed to --component',
  },

  async run({ flags, io }) {
    const p = await loadProject(io.cwd);
    let components = p.components;
    if (flags.component !== undefined) {
      components = components.filter((c) => c.id === flags.component);
      if (components.length === 0) throw new CliError('component-not-found', `component '${flags.component}' was not found`, { expected: 'a component id defined in a *.component.ts', detail: { components: p.components.map((c) => c.id) } });
    }
    const ids = <T extends { id: string; file: string }>(list: T[]) => list.map(({ id, file }) => ({ id, file }));
    return {
      name: p.config.name ?? null,
      dimension: p.config.dimension,
      tickRate: p.config.tickRate ?? 60,
      startScene: p.config.startScene ?? null,
      input: p.input && { file: p.input.file, actions: Object.fromEntries(Object.entries(p.input.def.actions).map(([n, a]) => [n, a.type])) },
      scenes: p.scenes.map((s) => ({ id: s.id, file: s.file, systems: s.def.systems.map((x) => x.id), listeners: s.def.listeners.map((x) => x.id), next: s.def.next })),
      components: components.map((c) => ({ id: c.id, file: c.file, fields: Object.fromEntries(Object.entries(c.def.fields as Record<string, Field<unknown>>).map(([n, f]) => [n, describeField(f)])) })),
      events: ids(p.events),
      saves: ids(p.saves),
      resources: ids(p.resources),
      net: p.config.net ? effectiveNet(p.config) : null,
    };
  },

  human(o) {
    const fields = (c: InfoOutput['components'][number]) => Object.entries(c.fields).map(([n, f]) => `${n}: ${f.kind}`).join(', ');
    return [
      `${o.name ?? '(unnamed)'} · ${o.dimension} · ${o.tickRate} ticks/s · start ${o.startScene ?? '-'}`,
      `input: ${o.input ? `${o.input.file} (${Object.entries(o.input.actions).map(([n, t]) => `${n}:${t}`).join(', ')})` : '-'}`,
      `scenes:`, ...o.scenes.map((s) => `  ${s.id.padEnd(14)} ${s.file}  systems: ${s.systems.join(', ') || '-'}`),
      `components:`, ...o.components.map((c) => `  ${c.id.padEnd(14)} ${c.file}  { ${fields(c)} }`),
      `events: ${o.events.map((e) => e.id).join(', ') || '-'}`,
      `saves: ${o.saves.map((e) => e.id).join(', ') || '-'}`,
      `resources: ${o.resources.map((e) => e.id).join(', ') || '-'}`,
      ...(o.net ? [`net: ${o.net.snapshotsPerSecond} snapshots/s · others drawn ${o.net.interpolation ? `${o.net.interpolation.ms} ms` : 'without interpolation'} in the past · input buffer ${o.net.targetBuffer} ticks · lag compensation ${o.net.lagCompensation ? `${o.net.lagCompensation.mode}, up to ${o.net.lagCompensation.maxTicks} ticks` : 'off'}`] : []),
    ].join('\n');
  },
});

function describeField(f: Field<unknown>): FieldInfo {
  return { kind: f.kind, default: f.create(), ...(f.options.doc ? { doc: f.options.doc } : {}) };
}
