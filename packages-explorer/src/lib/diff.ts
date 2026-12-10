// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Compares two contract specs and classifies every change as breaking or
// compatible for callers and integrators. Only the spec is compared; runtime
// behaviour needs a replay (erst simulate-upgrade).

import type { ContractSpec, EnumSpec, EventSpec, FnSpec, TypeSpec } from './soroban';
import { typeToString } from './format';

export type Severity = 'breaking' | 'compatible';
export type ChangeKind = 'added' | 'removed' | 'changed';

export interface SpecChange {
  area: 'function' | 'type' | 'error' | 'event';
  name: string;
  kind: ChangeKind;
  severity: Severity;
  details: string[];
}

const t = typeToString;

function fnSig(f: FnSpec) {
  return `${f.name}(${f.inputs.map((i) => `${i.name}: ${t(i.type)}`).join(', ')})${f.outputs[0] !== undefined ? ` -> ${t(f.outputs[0])}` : ''}`;
}

function diffFunctions(a: FnSpec[], b: FnSpec[]): SpecChange[] {
  const out: SpecChange[] = [];
  const bm = new Map(b.map((f) => [f.name, f]));
  const am = new Map(a.map((f) => [f.name, f]));
  for (const f of a) {
    const g = bm.get(f.name);
    if (!g) {
      out.push({ area: 'function', name: f.name, kind: 'removed', severity: 'breaking', details: [`Removed ${fnSig(f)}. Existing callers will fail.`] });
      continue;
    }
    const details: string[] = [];
    let breaking = false;
    const n = Math.max(f.inputs.length, g.inputs.length);
    if (f.inputs.length !== g.inputs.length) {
      breaking = true;
      details.push(`Parameter count ${f.inputs.length} → ${g.inputs.length}.`);
    }
    for (let i = 0; i < n; i++) {
      const x = f.inputs[i];
      const y = g.inputs[i];
      if (!x || !y) continue;
      if (t(x.type) !== t(y.type)) {
        breaking = true;
        details.push(`Parameter ${i + 1} type ${x.name}: ${t(x.type)} → ${y.name}: ${t(y.type)}.`);
      } else if (x.name !== y.name) {
        details.push(`Parameter ${i + 1} renamed ${x.name} → ${y.name} (arguments are positional; regenerate typed clients).`);
      }
    }
    const reorder =
      f.inputs.length === g.inputs.length &&
      f.inputs.some((x, i) => x.name !== g.inputs[i].name) &&
      f.inputs.every((x) => g.inputs.some((y) => y.name === x.name));
    if (reorder) {
      breaking = true;
      details.push('Parameters were reordered.');
    }
    const ra = f.outputs[0] !== undefined ? t(f.outputs[0]) : '()';
    const rb = g.outputs[0] !== undefined ? t(g.outputs[0]) : '()';
    if (ra !== rb) {
      breaking = true;
      details.push(`Return type ${ra} → ${rb}.`);
    }
    if (details.length) out.push({ area: 'function', name: f.name, kind: 'changed', severity: breaking ? 'breaking' : 'compatible', details });
  }
  for (const g of b) {
    if (!am.has(g.name)) out.push({ area: 'function', name: g.name, kind: 'added', severity: 'compatible', details: [`Added ${fnSig(g)}.`] });
  }
  return out;
}

function typeShape(x: TypeSpec): string[] {
  if (x.kind === 'struct') return x.fields.map((f) => `${f.name}: ${t(f.type)}`);
  if (x.kind === 'union') return x.cases.map((c) => `${c.name}(${c.types.map(t).join(', ')})`);
  return x.cases.map((c) => `${c.name} = ${c.value}`);
}

function diffTypes(a: TypeSpec[], b: TypeSpec[]): SpecChange[] {
  const out: SpecChange[] = [];
  const bm = new Map(b.map((x) => [x.name, x]));
  const am = new Map(a.map((x) => [x.name, x]));
  for (const x of a) {
    const y = bm.get(x.name);
    if (!y) {
      out.push({ area: 'type', name: x.name, kind: 'removed', severity: 'breaking', details: [`Removed ${x.kind} ${x.name}.`] });
      continue;
    }
    if (x.kind !== y.kind) {
      out.push({ area: 'type', name: x.name, kind: 'changed', severity: 'breaking', details: [`Changed from ${x.kind} to ${y.kind}.`] });
      continue;
    }
    const sa = typeShape(x);
    const sb = typeShape(y);
    const removed = sa.filter((s) => !sb.includes(s));
    const added = sb.filter((s) => !sa.includes(s));
    if (!removed.length && !added.length) {
      if (sa.join() !== sb.join()) {
        out.push({ area: 'type', name: x.name, kind: 'changed', severity: x.kind === 'struct' ? 'compatible' : 'breaking', details: ['Members were reordered.'] });
      }
      continue;
    }
    // Structs are encoded as maps keyed by field name, so any field change
    // breaks decoding of stored values and callers. Enums and unions can grow.
    const breaking = x.kind === 'struct' || removed.length > 0;
    const details = [...removed.map((r) => `Removed ${r}.`), ...added.map((r) => `Added ${r}.`)];
    if (x.kind === 'struct' && !removed.length) details.push('Struct fields changed: values stored or passed in the old shape no longer decode.');
    out.push({ area: 'type', name: x.name, kind: 'changed', severity: breaking ? 'breaking' : 'compatible', details });
  }
  for (const y of b) if (!am.has(y.name)) out.push({ area: 'type', name: y.name, kind: 'added', severity: 'compatible', details: [`Added ${y.kind} ${y.name}.`] });
  return out;
}

function diffErrors(a: EnumSpec[], b: EnumSpec[]): SpecChange[] {
  const out: SpecChange[] = [];
  const all = new Set([...a.map((e) => e.name), ...b.map((e) => e.name)]);
  for (const name of all) {
    const x = a.find((e) => e.name === name);
    const y = b.find((e) => e.name === name);
    if (!x && y) {
      out.push({ area: 'error', name, kind: 'added', severity: 'compatible', details: [`Added error enum with ${y.cases.length} codes.`] });
      continue;
    }
    if (x && !y) {
      out.push({ area: 'error', name, kind: 'removed', severity: 'breaking', details: [`Removed error enum with ${x.cases.length} codes.`] });
      continue;
    }
    if (!x || !y) continue;
    const details: string[] = [];
    let breaking = false;
    for (const c of x.cases) {
      const sameName = y.cases.find((d) => d.name === c.name);
      const sameCode = y.cases.find((d) => d.value === c.value);
      if (sameName && sameName.value !== c.value) {
        breaking = true;
        details.push(`${c.name} renumbered #${c.value} → #${sameName.value}. Integrators matching on Error(Contract, #${c.value}) will misread failures.`);
      } else if (!sameName && sameCode) {
        details.push(`#${c.value} renamed ${c.name} → ${sameCode.name} (code unchanged).`);
      } else if (!sameName && !sameCode) {
        breaking = true;
        details.push(`Removed ${c.name} (#${c.value}).`);
      }
    }
    for (const d of y.cases) {
      if (!x.cases.some((c) => c.name === d.name || c.value === d.value)) details.push(`Added ${d.name} (#${d.value}).`);
    }
    if (details.length) out.push({ area: 'error', name, kind: 'changed', severity: breaking ? 'breaking' : 'compatible', details });
  }
  return out;
}

function eventShape(e: EventSpec) {
  return `${e.prefixTopics.join('/')}|${e.params.map((p) => `${p.name}:${t(p.type)}@${p.location}`).join(',')}|${e.dataFormat}`;
}

function diffEvents(a: EventSpec[], b: EventSpec[]): SpecChange[] {
  const out: SpecChange[] = [];
  const bm = new Map(b.map((e) => [e.name, e]));
  const am = new Map(a.map((e) => [e.name, e]));
  for (const e of a) {
    const f = bm.get(e.name);
    if (!f) out.push({ area: 'event', name: e.name, kind: 'removed', severity: 'breaking', details: ['No longer declared. Indexers listening for it will stop seeing it.'] });
    else if (eventShape(e) !== eventShape(f)) {
      const details: string[] = [];
      if (e.prefixTopics.join('/') !== f.prefixTopics.join('/')) details.push(`Topics "${e.prefixTopics.join('/')}" → "${f.prefixTopics.join('/')}".`);
      const pa = e.params.map((p) => `${p.name}: ${t(p.type)} (${p.location.replace('_', ' ')})`);
      const pb = f.params.map((p) => `${p.name}: ${t(p.type)} (${p.location.replace('_', ' ')})`);
      pa.filter((p) => !pb.includes(p)).forEach((p) => details.push(`Removed ${p}.`));
      pb.filter((p) => !pa.includes(p)).forEach((p) => details.push(`Added ${p}.`));
      if (e.dataFormat !== f.dataFormat) details.push(`Data format ${e.dataFormat} → ${f.dataFormat}.`);
      if (!details.length) details.push('Parameters were reordered.');
      out.push({ area: 'event', name: e.name, kind: 'changed', severity: 'breaking', details });
    }
  }
  for (const f of b) if (!am.has(f.name)) out.push({ area: 'event', name: f.name, kind: 'added', severity: 'compatible', details: ['Newly declared event.'] });
  return out;
}

export function diffSpecs(a: ContractSpec, b: ContractSpec): SpecChange[] {
  const order = { breaking: 0, compatible: 1 } as const;
  return [
    ...diffFunctions(a.functions, b.functions),
    ...diffTypes(a.types, b.types),
    ...diffErrors(a.errors, b.errors),
    ...diffEvents(a.events, b.events),
  ].sort((x, y) => order[x.severity] - order[y.severity]);
}
