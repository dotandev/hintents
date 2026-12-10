// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Generates the CLI reference pages under docs-site/reference/cli/ from the
// real `erst` binary. It builds the CLI from ./cmd/erst, walks every command
// and subcommand through `--help`, and writes one MDX page per top-level
// command plus an overview. It also rewrites the "CLI reference" group in
// docs.json so navigation always matches the generated pages.
//
// Usage (from the repository root or from docs-site/):
//   node docs-site/scripts/gen-cli-reference.mjs
//   ERST_BIN=/path/to/erst node docs-site/scripts/gen-cli-reference.mjs   # skip the build

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const siteDir = path.resolve(here, "..");
const repoRoot = path.resolve(siteDir, "..");
const outDir = path.join(siteDir, "reference", "cli");
const docsJsonPath = path.join(siteDir, "docs.json");

function buildBinary() {
  if (process.env.ERST_BIN) return { bin: process.env.ERST_BIN, cleanup: () => {} };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "erst-docs-"));
  const bin = path.join(tmp, process.platform === "win32" ? "erst.exe" : "erst");
  console.log(`Building erst from ${repoRoot}/cmd/erst ...`);
  execFileSync("go", ["build", "-o", bin, "./cmd/erst"], { cwd: repoRoot, stdio: "inherit" });
  return { bin, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

function help(bin, args) {
  try {
    return execFileSync(bin, [...args, "--help"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1", ERST_NO_UPDATE_CHECK: "1" },
    });
  } catch (err) {
    return (err.stdout || "") + (err.stderr || "");
  }
}

const NON_COMMAND_SECTIONS = new Set(["Usage", "Aliases", "Examples", "Flags", "Global Flags", "Additional help topics"]);

// Split cobra help output into its sections. Every section that is not one of
// the fixed cobra sections is a command group ("Core Debugging Commands",
// "Session & Cache Management", ...).
function parseHelp(text) {
  const lines = text.replace(/\r/g, "").split("\n");
  const usageIdx = lines.lastIndexOf("Usage:");
  const long = (usageIdx >= 0 ? lines.slice(0, usageIdx) : []).join("\n").trim();
  const sections = {};
  let current = null;
  for (const line of usageIdx >= 0 ? lines.slice(usageIdx) : lines) {
    if (/^[A-Z][A-Za-z &/]*:$/.test(line)) {
      current = line.slice(0, -1);
      sections[current] = [];
    } else if (current) {
      sections[current].push(line);
    }
  }
  const trimBlock = (arr) => (arr || []).join("\n").replace(/^\n+|\s+$/g, "");

  const usage = trimBlock(sections["Usage"]).split("\n").map((l) => l.trim()).filter(Boolean);
  const aliases = trimBlock(sections["Aliases"]).trim();
  const examples = trimBlock(sections["Examples"])
    .split("\n")
    .map((l) => l.replace(/^  /, ""))
    .join("\n");

  const subcommands = [];
  for (const [name, body] of Object.entries(sections)) {
    if (NON_COMMAND_SECTIONS.has(name)) continue;
    for (const l of body) {
      const m = l.match(/^  (\S+)\s+(.*)$/);
      if (m && m[1] !== "help" && !subcommands.some((s) => s.name === m[1])) {
        subcommands.push({ name: m[1], short: m[2].trim() });
      }
    }
  }
  return {
    long,
    usage,
    aliases,
    examples,
    subcommands,
    flags: parseFlags(sections["Flags"]),
    globalFlags: parseFlags(sections["Global Flags"]),
  };
}

function parseFlags(body) {
  const flags = [];
  for (const l of body || []) {
    const m = l.match(/^\s+(?:-(\S), )?--([\w-]+)(?: (\w+))?\s{2,}(.*)$/);
    if (m) {
      let desc = m[4].trim();
      let def = "";
      const d = desc.match(/\s*\(default ("[^"]*"|[^()]*)\)$/);
      if (d && m[2] !== "help") {
        def = d[1];
        desc = desc.slice(0, d.index).trim();
      }
      flags.push({ short: m[1] || "", long: m[2], type: m[3] || "bool", desc, def });
    } else if (l.trim() && flags.length) {
      flags[flags.length - 1].desc += " " + l.trim();
    }
  }
  return flags.filter((f) => f.long !== "help");
}

// MDX-safe plain text.
const esc = (s) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\{/g, "&#123;")
    .replace(/\}/g, "&#125;")
    .replace(/\|/g, "\\|");
const code = (s) => "`" + s.replace(/`/g, "'").replace(/\|/g, "\\|") + "`";

function flagTable(flags) {
  if (!flags.length) return "This command has no flags of its own.\n";
  const rows = flags.map((f) => {
    const name = (f.short ? code(`-${f.short}`) + ", " : "") + code(`--${f.long}`);
    return `| ${name} | ${f.type} | ${f.def ? code(f.def) : ""} | ${esc(f.desc)} |`;
  });
  return ["| Flag | Type | Default | Description |", "| --- | --- | --- | --- |", ...rows].join("\n") + "\n";
}

function renderCommand(cmdPath, info, short, depth) {
  const h = "#".repeat(depth);
  let out = "";
  if (depth > 2) out += `${h} ${code(["erst", ...cmdPath].join(" "))}\n\n${short ? esc(short) + "\n\n" : ""}`;
  if (info.long && info.long !== short) out += "```text\n" + info.long + "\n```\n\n";
  if (info.usage.length) out += `**Usage**\n\n` + "```bash\n" + info.usage.join("\n") + "\n```\n\n";
  if (info.aliases) out += `**Aliases:** ${info.aliases.split(/,\s*/).map(code).join(", ")}\n\n`;
  if (info.examples.trim()) out += `**Examples**\n\n` + "```bash\n" + info.examples + "\n```\n\n";
  out += `**Flags**\n\n` + flagTable(info.flags) + "\n";
  return out;
}

const slug = (name) => name.replace(/[^a-z0-9-]/gi, "-").toLowerCase();

function main() {
  const { bin, cleanup } = buildBinary();
  try {
    const root = parseHelp(help(bin, []));
    const version = execFileSync(bin, ["--version"], { encoding: "utf8" }).trim();
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });

    const pages = [];
    const banner =
      "{/* Generated by docs-site/scripts/gen-cli-reference.mjs from `erst --help`. Do not edit by hand. */}\n\n";

    const topLevel = [...root.subcommands].sort((a, b) => a.name.localeCompare(b.name));
    for (const top of topLevel) {
      const info = parseHelp(help(bin, [top.name]));
      let body = renderCommand([top.name], info, top.short, 2);
      const walk = (cmdPath, sub, depth) => {
        for (const s of sub) {
          const p = [...cmdPath, s.name];
          const si = parseHelp(help(bin, p));
          body += renderCommand(p, si, s.short, depth);
          walk(p, si.subcommands, Math.min(depth + 1, 4));
        }
      };
      if (info.subcommands.length) {
        body += "## Subcommands\n\n";
        walk([top.name], info.subcommands, 3);
      }
      const file = slug(top.name);
      const fm = `---\ntitle: "erst ${top.name}"\ndescription: ${JSON.stringify(top.short)}\n---\n\n`;
      fs.writeFileSync(path.join(outDir, `${file}.mdx`), fm + banner + body.trimEnd() + "\n");
      pages.push({ page: `reference/cli/${file}`, name: top.name, short: top.short });
    }

    const overview =
      `---\ntitle: "CLI reference"\ndescription: "Every erst command and flag, generated from the CLI itself."\n---\n\n` +
      banner +
      `This reference is generated from \`erst --help\` (${esc(version)}) by \`docs-site/scripts/gen-cli-reference.mjs\`. ` +
      `If a flag is not listed here, the CLI does not have it. Run \`erst <command> --help\` to see the same text locally.\n\n` +
      `## Commands\n\n| Command | Description |\n| --- | --- |\n` +
      pages.map((p) => `| [${code("erst " + p.name)}](/${p.page}) | ${esc(p.short)} |`).join("\n") +
      `\n\n## Global flags\n\nThese flags are accepted by every command.\n\n` +
      flagTable(root.flags.filter((f) => f.long !== "version").concat(root.flags.filter((f) => f.long === "version")));
    fs.writeFileSync(path.join(outDir, "overview.mdx"), overview);

    // Keep docs.json navigation in sync.
    const docs = JSON.parse(fs.readFileSync(docsJsonPath, "utf8"));
    let patched = false;
    const visit = (node) => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (node && typeof node === "object") {
        if (node.group === "CLI reference" && Array.isArray(node.pages)) {
          node.pages = ["reference/cli/overview", ...pages.map((p) => p.page)];
          patched = true;
        }
        Object.values(node).forEach(visit);
      }
    };
    visit(docs.navigation);
    if (!patched) throw new Error('docs.json has no group named "CLI reference"');
    fs.writeFileSync(docsJsonPath, JSON.stringify(docs, null, 2) + "\n");

    console.log(`Wrote ${pages.length + 1} pages to ${path.relative(repoRoot, outDir)} and updated docs.json.`);
  } finally {
    cleanup();
  }
}

main();
