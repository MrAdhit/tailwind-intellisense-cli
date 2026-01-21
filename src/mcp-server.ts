import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { lint, lintContent, type Diagnostic } from "./index.js";

function formatDiagnosticText(diagnostic: Diagnostic): string {
  const severityLabel =
    diagnostic.severity === 1
      ? "error"
      : diagnostic.severity === 2
        ? "warning"
        : "info";

  let output = `[${severityLabel}] ${diagnostic.message}`;
  if (diagnostic.code) {
    output += ` (${diagnostic.code})`;
  }
  output += ` at line ${diagnostic.range.start.line + 1}:${diagnostic.range.start.character + 1}`;

  if (diagnostic.suggestions && diagnostic.suggestions.length > 0) {
    output += `\n  Suggestions: ${diagnostic.suggestions.join(", ")}`;
  }

  return output;
}

export async function runMcpServer(): Promise<void> {
  const server = new McpServer({
    name: "tailwind-cli-lint",
    version: "1.0.0",
  });

  // Tool: lint_files - Lint specific files or patterns
  server.registerTool(
    "lint_files",
    {
      description:
        "Lint Tailwind CSS files using the official language server. Returns diagnostics including errors, warnings, and suggestions for invalid or unknown classes.",
      inputSchema: {
        cwd: z
          .string()
          .optional()
          .describe(
            "Working directory for linting. Defaults to current directory."
          ),
        files: z
          .array(z.string())
          .optional()
          .describe(
            "Specific files to lint (relative to cwd). If not provided, uses default patterns."
          ),
        patterns: z
          .array(z.string())
          .optional()
          .describe(
            "Glob patterns to match files. Defaults to common web file extensions (html, vue, svelte, astro, jsx, tsx, css)."
          ),
      },
    },
    async ({ cwd, files, patterns }) => {
      const workingDir = cwd || process.cwd();

      try {
        const results = await lint({
          cwd: workingDir,
          files,
          patterns,
        });

        if (results.length === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: "No files found to lint.",
              },
            ],
          };
        }

        let totalErrors = 0;
        let totalWarnings = 0;
        let filesWithIssues = 0;
        const output: string[] = [];

        for (const result of results) {
          if (result.diagnostics.length > 0) {
            filesWithIssues++;
            output.push(`\n📄 ${result.file}`);

            for (const diagnostic of result.diagnostics) {
              if (diagnostic.severity === 1) totalErrors++;
              else if (diagnostic.severity === 2) totalWarnings++;

              output.push(`  ${formatDiagnosticText(diagnostic)}`);
            }
          }
        }

        if (totalErrors === 0 && totalWarnings === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: `✅ No issues found in ${results.length} file(s).`,
              },
            ],
          };
        }

        const summary = `\n📊 Summary: ${totalErrors} error(s), ${totalWarnings} warning(s) in ${filesWithIssues} file(s) (${results.length} files scanned)`;
        output.push(summary);

        return {
          content: [
            {
              type: "text" as const,
              text: output.join("\n"),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error during linting: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // Tool: lint_content - Lint raw content string
  server.registerTool(
    "lint_content",
    {
      description:
        "Lint a raw content string for Tailwind CSS issues. Useful for checking code snippets or content from memory without writing to a file.",
      inputSchema: {
        content: z.string().describe("The content to lint (HTML, CSS, etc.)"),
        languageId: z
          .string()
          .optional()
          .describe(
            "Language identifier (html, css, vue, svelte, etc.). Defaults to html."
          ),
        cwd: z
          .string()
          .optional()
          .describe(
            "Working directory to use for Tailwind config resolution. Defaults to current directory."
          ),
      },
    },
    async ({ content, languageId, cwd }) => {
      const workingDir = cwd || process.cwd();
      const lang = languageId || "html";

      try {
        const diagnostics = await lintContent(content, {
          languageId: lang,
          cwd: workingDir,
        });

        if (diagnostics.length === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: "✅ No Tailwind CSS issues found in the provided content.",
              },
            ],
          };
        }

        const output: string[] = ["🔍 Tailwind CSS Issues Found:\n"];
        let errors = 0;
        let warnings = 0;

        for (const diagnostic of diagnostics) {
          if (diagnostic.severity === 1) errors++;
          else if (diagnostic.severity === 2) warnings++;

          output.push(formatDiagnosticText(diagnostic));
        }

        output.push(`\n📊 Summary: ${errors} error(s), ${warnings} warning(s)`);

        return {
          content: [
            {
              type: "text" as const,
              text: output.join("\n"),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error during linting: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // Connect using stdio transport
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Use stderr for logging (stdout is for MCP protocol)
  console.error("Tailwind CLI Lint MCP Server running on stdio");
}
