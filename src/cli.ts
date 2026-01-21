#!/usr/bin/env node

import * as fs from "node:fs";
import * as path from "node:path";
import pc from "picocolors";
import { lint, type Diagnostic } from "./index.js";
import { runMcpServer } from "./mcp-server.js";

function formatDiagnostic(
  diagnostic: Diagnostic,
  filePath: string,
  content: string
): string {
  const lines = content.split("\n");
  const { start, end } = diagnostic.range;
  const line = lines[start.line] || "";

  const severityColor =
    diagnostic.severity === 1
      ? pc.red
      : diagnostic.severity === 2
        ? pc.yellow
        : pc.blue;
  const severityLabel =
    diagnostic.severity === 1
      ? "error"
      : diagnostic.severity === 2
        ? "warning"
        : "info";

  const location = `${filePath}:${start.line + 1}:${start.character + 1}`;

  let output = `${pc.cyan(location)} ${severityColor(severityLabel)}: ${diagnostic.message}`;

  if (diagnostic.code) {
    output += pc.gray(` (${diagnostic.code})`);
  }

  output += "\n";

  // Show the code snippet
  const lineNum = String(start.line + 1).padStart(4, " ");
  output += `${pc.gray(lineNum)} ${pc.gray("|")} ${line}\n`;

  // Show the underline
  const underlineStart = start.character;
  const underlineEnd =
    start.line === end.line ? end.character : line.length;
  const underline =
    " ".repeat(underlineStart) +
    severityColor("~".repeat(Math.max(1, underlineEnd - underlineStart)));
  output += `${pc.gray("     |")} ${underline}`;

  // Show suggestions if available
  if (diagnostic.suggestions && diagnostic.suggestions.length > 0) {
    output += `\n${pc.gray("     =")} ${pc.green("suggestion:")} ${diagnostic.suggestions.join(", ")}`;
  }

  return output;
}

async function main() {
  const args = process.argv.slice(2);

  // Handle MCP server mode
  if (args.includes("--mcp")) {
    await runMcpServer();
    return;
  }

  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
${pc.bold("tailwind-cli-lint")} - Lint Tailwind CSS using the official language server

${pc.bold("Usage:")}
  tailwind-cli-lint [files...] [options]

${pc.bold("Options:")}
  -h, --help     Show this help message
  --cwd <dir>    Working directory (default: current directory)
  --mcp          Run as MCP (Model Context Protocol) server

${pc.bold("Examples:")}
  tailwind-cli-lint                          # Lint all supported files
  tailwind-cli-lint src/                     # Lint files in src/
  tailwind-cli-lint index.html app.vue       # Lint specific files
  tailwind-cli-lint --cwd ./my-project       # Lint in a different directory
  tailwind-cli-lint --mcp                    # Run as MCP server
`);
    process.exit(0);
  }

  let cwd = process.cwd();
  const files: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--cwd" && args[i + 1]) {
      cwd = path.resolve(args[i + 1]);
      i++;
    } else if (!arg.startsWith("-")) {
      files.push(arg);
    }
  }

  console.log(pc.bold("\n🔍 Tailwind CSS CLI Lint\n"));
  console.log(pc.gray(`Initializing Tailwind CSS language server...`));

  try {
    const results = await lint({
      cwd,
      files: files.length > 0 ? files : undefined,
    });

    if (results.length === 0) {
      console.log(pc.yellow("No files found to lint."));
      process.exit(0);
    }

    console.log(pc.gray(`Linting ${results.length} file(s)...\n`));

    let totalErrors = 0;
    let totalWarnings = 0;
    let filesWithIssues = 0;

    for (const result of results) {
      if (result.diagnostics.length > 0) {
        filesWithIssues++;
        console.log(pc.underline(pc.bold(result.file)));
        console.log();

        const content = fs.readFileSync(path.resolve(cwd, result.file), "utf-8");

        for (const diagnostic of result.diagnostics) {
          if (diagnostic.severity === 1) totalErrors++;
          else if (diagnostic.severity === 2) totalWarnings++;

          console.log(formatDiagnostic(diagnostic, result.file, content));
          console.log();
        }
      }
    }

    console.log(pc.gray("─".repeat(50)));

    if (totalErrors === 0 && totalWarnings === 0) {
      console.log(pc.green("\n✓ No issues found!\n"));
      process.exit(0);
    } else {
      console.log(
        `\n${pc.bold("Summary:")} ${pc.red(`${totalErrors} error(s)`)} ${pc.yellow(`${totalWarnings} warning(s)`)} in ${filesWithIssues} file(s)\n`
      );
      process.exit(totalErrors > 0 ? 1 : 0);
    }
  } catch (error) {
    console.error(pc.red("\nError:"), error);
    process.exit(1);
  }
}

main();
