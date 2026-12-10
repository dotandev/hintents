// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useId, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { Search } from 'lucide-react';
import type { EnumSpec, EventSpec, FnSpec, SpecType, StorageItem, TypeSpec } from '@/lib/soroban';
import { formatScVal, parseContractErrorCode, typeTokens } from '@/lib/format';
import { ease } from '@/lib/motion';

export type JumpToType = (name: string) => void;

/* -------------------------------------------------------------- shared */

/** Stagger the first dozen rows only, so long lists never feel slow. */
const rowMotion = (i: number) => ({
  initial: { opacity: 0, transform: 'translateY(6px)' },
  animate: { opacity: 1, transform: 'translateY(0px)' },
  transition: { duration: 0.32, ease: ease.out, delay: Math.min(i, 12) * 0.025 },
});

export function TypeSig({ type, onJump }: { type: SpecType; onJump?: JumpToType }) {
  return (
    <>
      {typeTokens(type).map((t, i) =>
        t.role === 'udt' && onJump ? (
          <button
            key={i}
            type="button"
            onClick={() => onJump(t.text)}
            className="text-syntax-type underline decoration-dotted underline-offset-2 hover:decoration-solid"
            title={`Show type ${t.text}`}
          >
            {t.text}
          </button>
        ) : (
          <span key={i} className={t.role === 'punct' ? 'text-fg-muted' : 'text-syntax-type'}>
            {t.text}
          </span>
        ),
      )}
    </>
  );
}

function Doc({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const body = text.trim();
  if (!body) return null;
  const long = body.length > 280 || body.split('\n').length > 5;
  return (
    <div className="mt-2">
      <p
        className={`text-sm text-fg-secondary leading-relaxed whitespace-pre-line break-words ${
          long && !open ? 'line-clamp-4' : ''
        }`}
      >
        {body}
      </p>
      {long && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="mt-1 text-xs text-fg-muted hover:text-fg underline underline-offset-2"
        >
          {open ? 'Show less' : 'Show full description'}
        </button>
      )}
    </div>
  );
}

export function EmptyNote({ children }: { children: React.ReactNode }) {
  return <p className="px-4 py-8 text-sm text-fg-muted text-center">{children}</p>;
}

function FilterInput({
  value,
  onChange,
  label,
  count,
  total,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  count: number;
  total: number;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-3 px-4 py-2.5 border-b border-line">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search size={14} className="text-fg-muted shrink-0" aria-hidden="true" />
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={label}
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent font-mono text-base sm:text-[13px] text-fg placeholder:text-fg-muted outline-none"
      />
      <span className="font-mono text-xs text-fg-muted shrink-0" aria-live="polite">
        {count === total ? total : `${count} / ${total}`}
      </span>
    </div>
  );
}

/* ----------------------------------------------------------- functions */

export function FunctionsPanel({ functions, onJump }: { functions: FnSpec[]; onJump: JumpToType }) {
  const [q, setQ] = useState('');
  const shown = useMemo(
    () => functions.filter((f) => f.name.toLowerCase().includes(q.trim().toLowerCase())),
    [functions, q],
  );

  if (functions.length === 0) return <EmptyNote>The spec declares no functions.</EmptyNote>;

  return (
    <div>
      {functions.length > 6 && (
        <FilterInput value={q} onChange={setQ} label="Filter functions by name" count={shown.length} total={functions.length} />
      )}
      <ul className="divide-y divide-line">
        {shown.map((fn, i) => (
          <motion.li key={fn.name} id={`fn-${fn.name}`} className="px-4 py-4 min-w-0" {...rowMotion(i)}>
            <FunctionSignature fn={fn} onJump={onJump} />
            <Doc text={fn.doc} />
          </motion.li>
        ))}
      </ul>
      {shown.length === 0 && <EmptyNote>No function matches &ldquo;{q}&rdquo;.</EmptyNote>}
    </div>
  );
}

function FunctionSignature({ fn, onJump }: { fn: FnSpec; onJump: JumpToType }) {
  const multiline = fn.inputs.length > 2;
  const out = fn.outputs[0];
  return (
    <div className="font-mono text-[13px] leading-relaxed break-words min-w-0">
      <span className="text-syntax-keyword">fn </span>
      <span className="text-fg font-semibold">{fn.name}</span>
      {fn.name === '__constructor' && (
        <span className="ml-2 align-middle rounded border border-line px-1.5 py-px font-sans text-[11px] text-fg-muted">
          runs once at deploy
        </span>
      )}
      <span className="text-fg-muted">(</span>
      {multiline ? (
        <div className="pl-4">
          {fn.inputs.map((inp) => (
            <div key={inp.name}>
              <span className="text-fg-secondary">{inp.name}</span>
              <span className="text-fg-muted">: </span>
              <TypeSig type={inp.type} onJump={onJump} />
              <span className="text-fg-muted">,</span>
            </div>
          ))}
        </div>
      ) : (
        fn.inputs.map((inp, i) => (
          <span key={inp.name}>
            {i > 0 && <span className="text-fg-muted">, </span>}
            <span className="text-fg-secondary">{inp.name}</span>
            <span className="text-fg-muted">: </span>
            <TypeSig type={inp.type} onJump={onJump} />
          </span>
        ))
      )}
      <span className="text-fg-muted">)</span>
      {out !== undefined && (
        <>
          <span className="text-fg-muted"> -&gt; </span>
          <TypeSig type={out} onJump={onJump} />
        </>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- types */

export function TypesPanel({ types, onJump }: { types: TypeSpec[]; onJump: JumpToType }) {
  if (types.length === 0) return <EmptyNote>The spec declares no structs, enums or unions.</EmptyNote>;
  return (
    <ul className="divide-y divide-line">
      {types.map((t, i) => (
        <motion.li key={`${t.kind}-${t.name}`} id={`type-${t.name}`} className="px-4 py-4 scroll-mt-24 min-w-0" {...rowMotion(i)}>
          <TypeDefinition t={t} onJump={onJump} />
          <Doc text={t.doc} />
        </motion.li>
      ))}
    </ul>
  );
}

function TypeDefinition({ t, onJump }: { t: TypeSpec; onJump: JumpToType }) {
  const keyword = t.kind === 'struct' ? 'struct' : 'enum';
  return (
    <div className="font-mono text-[13px] leading-relaxed break-words">
      <span className="mr-2 align-middle rounded border border-line px-1.5 py-px font-sans text-[11px] text-fg-muted">
        {t.kind}
      </span>
      <span className="text-syntax-keyword">{keyword} </span>
      <span className="text-fg font-semibold">{t.name}</span>
      <span className="text-fg-muted"> {'{'}</span>
      <div className="pl-4">
        {t.kind === 'struct' &&
          t.fields.map((f) => (
            <div key={f.name}>
              <span className="text-fg-secondary">{f.name}</span>
              <span className="text-fg-muted">: </span>
              <TypeSig type={f.type} onJump={onJump} />
              <span className="text-fg-muted">,</span>
              {f.doc && <span className="text-fg-muted"> {`// ${f.doc}`}</span>}
            </div>
          ))}
        {t.kind === 'union' &&
          t.cases.map((c) => (
            <div key={c.name}>
              <span className="text-fg-secondary">{c.name}</span>
              {c.types.length > 0 && (
                <>
                  <span className="text-fg-muted">(</span>
                  {c.types.map((ct, i) => (
                    <span key={i}>
                      {i > 0 && <span className="text-fg-muted">, </span>}
                      <TypeSig type={ct} onJump={onJump} />
                    </span>
                  ))}
                  <span className="text-fg-muted">)</span>
                </>
              )}
              <span className="text-fg-muted">,</span>
            </div>
          ))}
        {(t.kind === 'enum' || t.kind === 'error') &&
          t.cases.map((c) => (
            <div key={c.name}>
              <span className="text-fg-secondary">{c.name}</span>
              <span className="text-fg-muted"> = </span>
              <span className="text-syntax-type">{c.value}</span>
              <span className="text-fg-muted">,</span>
            </div>
          ))}
      </div>
      <span className="text-fg-muted">{'}'}</span>
    </div>
  );
}

/* -------------------------------------------------------------- errors */

export function ErrorsPanel({ errors }: { errors: EnumSpec[] }) {
  const [input, setInput] = useState('');
  const inputId = useId();
  const code = parseContractErrorCode(input);
  const matches = code === null ? [] : errors.flatMap((e) => e.cases.filter((c) => c.value === code).map((c) => ({ e, c })));

  if (errors.length === 0) {
    return (
      <EmptyNote>
        The spec declares no error enums. Failures from this contract surface as host errors rather than
        Error(Contract, #n).
      </EmptyNote>
    );
  }

  return (
    <div>
      <div className="px-4 py-4 border-b border-line bg-bg">
        <label htmlFor={inputId} className="block text-sm text-fg-secondary mb-2">
          Decode a contract error from a failed transaction
        </label>
        <input
          id={inputId}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Error(Contract, #3)"
          spellCheck={false}
          className="w-full h-9 rounded-md border border-line-strong bg-bg-elevated px-2.5 font-mono text-base sm:text-[13px] text-fg placeholder:text-fg-muted outline-none focus:border-accent"
        />
        <div aria-live="polite" className="mt-2 text-sm min-h-[1.25rem]">
          {input.trim() && code === null && (
            <span className="text-fg-muted">Paste a code such as Error(Contract, #3), #3 or 3.</span>
          )}
          {code !== null && matches.length === 0 && (
            <span className="text-warn">No error case in this contract has code {code}. It may come from a contract this one calls.</span>
          )}
          {matches.map(({ e, c }) => (
            <div key={`${e.name}-${c.name}`} className="text-fg">
              <span className="font-mono text-err">#{code}</span>{' '}
              <span className="font-mono">
                {e.name}::<span className="font-semibold">{c.name}</span>
              </span>
              {c.doc && <span className="text-fg-secondary"> · {c.doc}</span>}
            </div>
          ))}
        </div>
      </div>

      {errors.map((e) => (
        <section key={e.name} id={`type-${e.name}`} className="scroll-mt-24">
          <h3 className="px-4 pt-4 pb-2 font-mono text-[13px]">
            <span className="text-syntax-keyword">enum </span>
            <span className="text-fg font-semibold">{e.name}</span>
            <span className="ml-2 text-fg-muted">{e.cases.length} codes</span>
          </h3>
          {e.doc && <p className="px-4 pb-2 text-sm text-fg-secondary">{e.doc}</p>}
          <table className="w-full text-left text-[13px]">
            <thead className="sr-only">
              <tr>
                <th>Code</th>
                <th>Name</th>
                <th>Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line border-t border-line">
              {e.cases.map((c) => {
                const hit = code === c.value;
                return (
                  <tr key={c.name} className={hit ? 'bg-err-dim' : ''}>
                    <td className={`w-16 pl-4 pr-2 py-2 font-mono align-top tabular-nums ${hit ? 'text-err' : 'text-fg-muted'}`}>
                      #{c.value}
                    </td>
                    <td className="px-2 py-2 font-mono align-top text-fg break-all">{c.name}</td>
                    <td className="pr-4 pl-2 py-2 align-top text-fg-secondary hidden sm:table-cell">{c.doc}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------- events */

export function EventsPanel({ events, onJump }: { events: EventSpec[]; onJump: JumpToType }) {
  if (events.length === 0) {
    return (
      <EmptyNote>
        The spec declares no events. Contracts built with recent soroban-sdk versions declare the events they publish; older
        ones may still emit events without declaring them.
      </EmptyNote>
    );
  }
  return (
    <ul className="divide-y divide-line">
      {events.map((ev, i) => {
        const topics = ev.params.filter((p) => p.location === 'topic_list');
        const data = ev.params.filter((p) => p.location !== 'topic_list');
        return (
          <motion.li key={ev.name} className="px-4 py-4 min-w-0" {...rowMotion(i)}>
            <div className="font-mono text-[13px] break-words">
              <span className="text-syntax-keyword">event </span>
              <span className="text-fg font-semibold">{ev.name}</span>
            </div>
            <Doc text={ev.doc} />
            <dl className="mt-3 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 font-mono text-[12px]">
              <dt className="text-fg-muted">topics</dt>
              <dd className="break-words">
                {ev.prefixTopics.map((t) => (
                  <span key={t} className="mr-2 text-ok">
                    &quot;{t}&quot;
                  </span>
                ))}
                {topics.map((p) => (
                  <span key={p.name} className="mr-2">
                    <span className="text-fg-secondary">{p.name}</span>
                    <span className="text-fg-muted">: </span>
                    <TypeSig type={p.type} onJump={onJump} />
                  </span>
                ))}
                {ev.prefixTopics.length + topics.length === 0 && <span className="text-fg-muted">none</span>}
              </dd>
              <dt className="text-fg-muted">data</dt>
              <dd className="break-words">
                {data.length === 0 && <span className="text-fg-muted">none</span>}
                {data.map((p) => (
                  <span key={p.name} className="mr-2">
                    <span className="text-fg-secondary">{p.name}</span>
                    <span className="text-fg-muted">: </span>
                    <TypeSig type={p.type} onJump={onJump} />
                  </span>
                ))}
                {data.length > 0 && <span className="text-fg-muted">({ev.dataFormat.replace(/_/g, ' ')})</span>}
              </dd>
            </dl>
          </motion.li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------- storage */

export function StoragePanel({ storage }: { storage: StorageItem[] }) {
  return (
    <div>
      <p className="px-4 py-3 text-xs text-fg-muted border-b border-line leading-relaxed">
        Instance storage, read from the contract instance entry. Persistent and temporary entries are stored under their
        own keys and can&apos;t be listed through RPC.
      </p>
      {storage.length === 0 ? (
        <EmptyNote>Instance storage is empty.</EmptyNote>
      ) : (
        <ul className="divide-y divide-line">
          {storage.map((item, i) => (
            <motion.li key={i} className="px-4 py-3 min-w-0" {...rowMotion(i)}>
              <div className="font-mono text-[12px] text-fg-secondary break-all">{formatScVal(item.key)}</div>
              <div className="mt-1 font-mono text-[12px] text-fg break-all whitespace-pre-wrap">{formatScVal(item.val)}</div>
            </motion.li>
          ))}
        </ul>
      )}
    </div>
  );
}
