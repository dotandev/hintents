// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

"use client";

import React, { useEffect, useRef } from 'react';
import Editor, { type Monaco, type OnMount } from '@monaco-editor/react';
import type { Diagnostic } from '@/lib/api';
import EditorSkeleton from './EditorSkeleton';
import styles from './CodeEditor.module.css';

type EditorInstance = Parameters<OnMount>[0];

export interface RevealRequest {
  line: number;
  column?: number;
  /** Changes on every request so jumping to the same line twice still works. */
  nonce: number;
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  diagnostics: Diagnostic[];
  /** A runtime failure location to highlight (1-based line). */
  errorLine?: number;
  reveal?: RevealRequest;
  theme: 'light' | 'dark';
  onRun: () => void;
}

function defineThemes(monaco: Monaco) {
  monaco.editor.defineTheme('erst-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '7d8592', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'bef264' },
      { token: 'string', foreground: 'd4d4d8' },
      { token: 'number', foreground: 'a3e635' },
      { token: 'type', foreground: '93c5fd' },
      { token: 'attribute', foreground: 'a1a1aa' },
      { token: 'identifier', foreground: 'f4f4f5' },
    ],
    colors: {
      'editor.background': '#08090a',
      'editor.foreground': '#f4f4f5',
      'editor.lineHighlightBackground': '#141518',
      'editor.lineHighlightBorder': '#00000000',
      'editorLineNumber.foreground': '#4b5058',
      'editorLineNumber.activeForeground': '#a1a1aa',
      'editorCursor.foreground': '#a3e635',
      'editor.selectionBackground': '#a3e63533',
      'editorGutter.background': '#08090a',
      'editorError.foreground': '#f87171',
      'editorWarning.foreground': '#fbbf24',
      'scrollbarSlider.background': '#ffffff14',
      'scrollbarSlider.hoverBackground': '#ffffff22',
      'editorWidget.background': '#0d0e10',
      'editorWidget.border': '#2e3137',
      'editorHoverWidget.background': '#0d0e10',
      'editorHoverWidget.border': '#2e3137',
      'editorBracketHighlight.foreground1': '#a1a1aa',
      'editorBracketHighlight.foreground2': '#a1a1aa',
      'editorBracketHighlight.foreground3': '#a1a1aa',
      'editorBracketHighlight.foreground4': '#a1a1aa',
      'editorBracketHighlight.foreground5': '#a1a1aa',
      'editorBracketHighlight.foreground6': '#a1a1aa',
    },
  });
  monaco.editor.defineTheme('erst-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '71717a', fontStyle: 'italic' },
      { token: 'keyword', foreground: '4d7c0f' },
      { token: 'string', foreground: '3f3f46' },
      { token: 'number', foreground: '4d7c0f' },
      { token: 'type', foreground: '1d4ed8' },
      { token: 'attribute', foreground: '52525b' },
      { token: 'identifier', foreground: '18181b' },
    ],
    colors: {
      'editor.background': '#ffffff',
      'editor.foreground': '#18181b',
      'editor.lineHighlightBackground': '#f4f4f5',
      'editor.lineHighlightBorder': '#00000000',
      'editorLineNumber.foreground': '#a1a1aa',
      'editorLineNumber.activeForeground': '#52525b',
      'editorCursor.foreground': '#4d7c0f',
      'editor.selectionBackground': '#65a30d2e',
      'editorGutter.background': '#ffffff',
      'editorError.foreground': '#dc2626',
      'editorWarning.foreground': '#d97706',
      'editorBracketHighlight.foreground1': '#52525b',
      'editorBracketHighlight.foreground2': '#52525b',
      'editorBracketHighlight.foreground3': '#52525b',
      'editorBracketHighlight.foreground4': '#52525b',
      'editorBracketHighlight.foreground5': '#52525b',
      'editorBracketHighlight.foreground6': '#52525b',
    },
  });
}

export default function CodeEditor({ value, onChange, diagnostics, errorLine, reveal, theme, onRun }: Props) {
  const editorRef = useRef<EditorInstance | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const decorations = useRef<string[]>([]);
  const onRunRef = useRef(onRun);
  onRunRef.current = onRun;

  const applyMarkers = () => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const model = editor?.getModel();
    if (!editor || !monaco || !model) return;
    const lines = model.getLineCount();
    monaco.editor.setModelMarkers(
      model,
      'erst',
      diagnostics
        .filter((d) => d.line)
        .map((d) => {
          const line = Math.min(d.line!, lines);
          const endLine = Math.min(d.endLine ?? line, lines);
          const col = d.column ?? 1;
          const endCol = d.endColumn && (endLine > line || d.endColumn > col) ? d.endColumn : model.getLineMaxColumn(endLine);
          return {
            severity:
              d.level === 'error' ? monaco.MarkerSeverity.Error : d.level === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info,
            message: d.message + (d.notes?.length ? '\n' + d.notes.join('\n') : ''),
            code: d.code,
            startLineNumber: line,
            startColumn: col,
            endLineNumber: endLine,
            endColumn: endCol,
          };
        }),
    );
    const next =
      errorLine && errorLine <= lines
        ? [
            {
              range: new monaco.Range(errorLine, 1, errorLine, 1),
              options: { isWholeLine: true, className: 'erst-trap-line', linesDecorationsClassName: 'erst-trap-gutter' },
            },
          ]
        : [];
    decorations.current = editor.deltaDecorations(decorations.current, next);
  };

  useEffect(applyMarkers);

  useEffect(() => {
    monacoRef.current?.editor.setTheme(theme === 'light' ? 'erst-light' : 'erst-dark');
  }, [theme]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !reveal) return;
    editor.revealLineInCenter(reveal.line);
    editor.setPosition({ lineNumber: reveal.line, column: reveal.column ?? 1 });
    editor.focus();
  }, [reveal]);

  const handleMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => onRunRef.current());
    const mono = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim();
    if (mono) {
      editor.updateOptions({ fontFamily: mono });
      // Re-measure once the web font has loaded so the cursor lines up.
      document.fonts?.ready.then(() => monaco.editor.remeasureFonts()).catch(() => undefined);
    }
    applyMarkers();
  };

  return (
    <div className={styles.root}>
      <Editor
        defaultLanguage="rust"
        theme={theme === 'light' ? 'erst-light' : 'erst-dark'}
        value={value}
        onChange={(v) => onChange(v ?? '')}
        beforeMount={defineThemes}
        onMount={handleMount}
        loading={<EditorSkeleton />}
        options={{
          fontSize: 13,
          lineHeight: 21,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          padding: { top: 14, bottom: 14 },
          smoothScrolling: true,
          cursorBlinking: 'smooth',
          automaticLayout: true,
          tabSize: 4,
          renderLineHighlight: 'line',
          // Colour is reserved for meaning (errors, warnings), not bracket depth.
          bracketPairColorization: { enabled: false },
          guides: { bracketPairs: false, indentation: true },
          fixedOverflowWidgets: true,
          ariaLabel: 'Contract source, src/lib.rs. Press Control or Command plus Enter to run.',
          scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
        }}
      />
    </div>
  );
}
