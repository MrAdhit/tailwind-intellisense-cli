import * as fs from "node:fs";
import * as path from "node:path";
import fg from "fast-glob";
import {
  TailwindLanguageServer,
  type Diagnostic,
  type PublishDiagnosticsParams,
} from "./tailwind-language-server.js";

export {
  TailwindLanguageServer,
  type TailwindLanguageServerOptions,
  type Diagnostic,
  type PublishDiagnosticsParams,
} from "./tailwind-language-server.js";

export interface LintOptions {
  cwd?: string;
  files?: string[];
  patterns?: string[];
}

export interface LintResult {
  file: string;
  diagnostics: Diagnostic[];
}

// Map language IDs based on file extension
export function getLanguageId(filePath: string): string {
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

export function fileUriFromPath(filePath: string): string {
  return `file://${path.resolve(filePath)}`;
}

export function pathFromFileUri(uri: string): string {
  return uri.replace("file://", "");
}

export const DEFAULT_PATTERNS = [
  "**/*.html",
  "**/*.vue",
  "**/*.svelte",
  "**/*.astro",
  "**/*.jsx",
  "**/*.tsx",
  "**/*.css",
];

export const DEFAULT_IGNORE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/.git/**",
];

export async function lint(options: LintOptions = {}): Promise<LintResult[]> {
  const cwd = options.cwd || process.cwd();

  // Find files to lint
  let files: string[] = [];
  if (options.files && options.files.length > 0) {
    // Check if any of the files are directories and expand them
    const expandedPatterns: string[] = [];
    for (const f of options.files) {
      const resolved = path.resolve(cwd, f);
      try {
        const stat = fs.statSync(resolved);
        if (stat.isDirectory()) {
          // Convert directory to glob patterns
          expandedPatterns.push(...DEFAULT_PATTERNS.map((p) => path.join(f, p)));
        } else {
          expandedPatterns.push(f);
        }
      } catch {
        // File doesn't exist, treat as glob pattern
        expandedPatterns.push(f);
      }
    }
    files = await fg(expandedPatterns, {
      cwd,
      absolute: true,
      ignore: DEFAULT_IGNORE,
    });
  } else {
    const patterns = options.patterns || DEFAULT_PATTERNS;
    files = await fg(patterns, {
      cwd,
      absolute: true,
      ignore: DEFAULT_IGNORE,
    });
  }

  if (files.length === 0) {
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
    await server.ensureInitialized();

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

export async function lintContent(
  content: string,
  options: { languageId?: string; cwd?: string } = {}
): Promise<Diagnostic[]> {
  const cwd = options.cwd || process.cwd();
  const languageId = options.languageId || "html";

  const server = new TailwindLanguageServer({
    workspaceFolder: cwd,
  });

  const receivedDiagnostics: Diagnostic[] = [];
  let resolved = false;

  const diagnosticsPromise = new Promise<Diagnostic[]>((resolve) => {
    server.onDiagnostics((params: PublishDiagnosticsParams) => {
      if (!resolved) {
        resolved = true;
        resolve(params.diagnostics);
      }
    });

    setTimeout(() => {
      if (!resolved) {
        resolved = true;
        resolve(receivedDiagnostics);
      }
    }, 10000);
  });

  try {
    await server.ensureInitialized();
    await new Promise((resolve) => setTimeout(resolve, 2000));

    const ext = languageId === "html" ? "html" : languageId;
    const uri = `file://${cwd}/__lint_temp__.${ext}`;
    await server.openDocument(uri, content, languageId);

    const diagnostics = await diagnosticsPromise;
    await server.closeDocument(uri);

    return diagnostics;
  } finally {
    await server.shutdown();
  }
}
