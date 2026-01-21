#!/usr/bin/env node

import * as fs from "node:fs";
import * as path from "node:path";
import fg from "fast-glob";
import pc from "picocolors";
import {
  TailwindLanguageServer,
  type Diagnostic,
  type PublishDiagnosticsParams,
} from "./tailwind-language-server.js";

interface LintOptions {
  cwd?: string;
  files?: string[];
  patterns?: string[];
}

interface LintResult {
  file: string;
  diagnostics: Diagnostic[];
}

// Map language IDs based on file extension
function getLanguageId(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const languageMap: Record<string, string> = {
    ".html": "html",
    ".htm": "html",
    ".vue": "vue",
    ".svelte": "svelte",
    ".astro": "astro",
    ".jsx": "javascriptreact",
    ".tsx": "typescriptreact",
    ".js": "javascript",
    ".ts": "typescript",
    ".css": "css",
    ".scss": "scss",
    ".less": "less",
    ".php": "php",
    ".erb": "erb",
    ".ejs": "ejs",
    ".hbs": "handlebars",
    ".twig": "twig",
    ".blade.php": "blade",
    ".liquid": "liquid",
    ".njk": "nunjucks",
    ".pug": "pug",
    ".jade": "jade",
  };

  // Check for compound extensions first
  if (filePath.endsWith(".blade.php")) return "blade";

  return languageMap[ext] || "html";
}

function fileUriFromPath(filePath: string): string {
  return `file://${path.resolve(filePath)}`;
}

function pathFromFileUri(uri: string): string {
  return uri.replace("file://", "");
}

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

export async function lint(options: LintOptions = {}): Promise<LintResult[]> {
  const cwd = options.cwd || process.cwd();

  // Find files to lint
  let files: string[] = [];
  if (options.files && options.files.length > 0) {
    files = options.files.map((f) => path.resolve(cwd, f));
  } else {
    const patterns = options.patterns || [
      "**/*.html",
      "**/*.vue",
      "**/*.svelte",
      "**/*.astro",
      "**/*.jsx",
      "**/*.tsx",
      "**/*.css",
    ];
    files = await fg(patterns, {
      cwd,
      absolute: true,
      ignore: ["**/node_modules/**", "**/dist/**", "**/build/**", "**/.git/**"],
    });
  }

  if (files.length === 0) {
    console.log(pc.yellow("No files found to lint."));
    return [];
  }

  // Start language server
  const server = new TailwindLanguageServer({
    workspaceFolder: cwd,
  });

  const results: LintResult[] = [];
  const pendingDiagnostics = new Map<string, (diagnostics: Diagnostic[]) => void>();
  const receivedDiagnostics = new Map<string, Diagnostic[]>();

  server.onDiagnostics((params: PublishDiagnosticsParams) => {
    const resolver = pendingDiagnostics.get(params.uri);
    if (resolver) {
      resolver(params.diagnostics);
      pendingDiagnostics.delete(params.uri);
    }
    receivedDiagnostics.set(params.uri, params.diagnostics);
  });

  try {
    console.log(pc.gray(`Initializing Tailwind CSS language server...`));
    await server.ensureInitialized();
    console.log(pc.gray(`Linting ${files.length} file(s)...\n`));

    // Give the server a moment to initialize projects
    await new Promise((resolve) => setTimeout(resolve, 2000));

    for (const file of files) {
      const uri = fileUriFromPath(file);
      const content = fs.readFileSync(file, "utf-8");
      const languageId = getLanguageId(file);

      // Create a promise that resolves when we receive diagnostics
      const diagnosticsPromise = new Promise<Diagnostic[]>((resolve) => {
        pendingDiagnostics.set(uri, resolve);

        // Timeout after 10 seconds
        setTimeout(() => {
          if (pendingDiagnostics.has(uri)) {
            pendingDiagnostics.delete(uri);
            resolve(receivedDiagnostics.get(uri) || []);
          }
        }, 10000);
      });

      await server.openDocument(uri, content, languageId);

      const diagnostics = await diagnosticsPromise;

      await server.closeDocument(uri);

      results.push({
        file: path.relative(cwd, file),
        diagnostics,
      });
    }
  } finally {
    await server.shutdown();
  }

  return results;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
${pc.bold("tailwind-cli-lint")} - Lint Tailwind CSS using the official language server

${pc.bold("Usage:")}
  tailwind-cli-lint [files...] [options]

${pc.bold("Options:")}
  -h, --help     Show this help message
  --cwd <dir>    Working directory (default: current directory)

${pc.bold("Examples:")}
  tailwind-cli-lint                          # Lint all supported files
  tailwind-cli-lint src/                     # Lint files in src/
  tailwind-cli-lint index.html app.vue       # Lint specific files
  tailwind-cli-lint --cwd ./my-project       # Lint in a different directory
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

  try {
    const results = await lint({
      cwd,
      files: files.length > 0 ? files : undefined,
    });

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
