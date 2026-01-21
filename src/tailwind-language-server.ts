import { spawn, ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import * as path from "node:path";

export interface TailwindLanguageServerOptions {
  workspaceFolder: string;
}

interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface Diagnostic {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  message: string;
  severity: number; // 1 = Error, 2 = Warning, 3 = Information, 4 = Hint
  code?: string;
  source?: string;
  suggestions?: string[];
}

export interface PublishDiagnosticsParams {
  uri: string;
  diagnostics: Diagnostic[];
}

type DiagnosticsHandler = (params: PublishDiagnosticsParams) => void;

export class TailwindLanguageServer {
  private process: ChildProcess | null = null;
  private messageId = 0;
  private pendingRequests = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
    }
  >();
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private options: TailwindLanguageServerOptions;
  private buffer = "";
  private diagnosticsHandler: DiagnosticsHandler | null = null;
  private documentVersions = new Map<string, number>();

  constructor(options: TailwindLanguageServerOptions) {
    this.options = options;
  }

  onDiagnostics(handler: DiagnosticsHandler): void {
    this.diagnosticsHandler = handler;
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.initialize();
    await this.initPromise;
  }

  private async initialize(): Promise<void> {
    const serverPath = this.findServerPath();

    this.process = spawn(serverPath, ["--stdio"], {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: this.options.workspaceFolder,
    });

    this.setupMessageHandling();

    // Wait for process to be ready
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Language server startup timeout"));
      }, 30000);

      this.process!.on("spawn", () => {
        clearTimeout(timeout);
        resolve();
      });

      this.process!.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    // Send initialize request
    const workspaceUri = `file://${this.options.workspaceFolder}`;
    await this.sendRequest("initialize", {
      processId: process.pid,
      capabilities: {
        workspace: {
          workspaceFolders: true,
          configuration: true,
          didChangeConfiguration: {
            dynamicRegistration: true,
          },
        },
        textDocument: {
          publishDiagnostics: {
            relatedInformation: true,
          },
          synchronization: {
            dynamicRegistration: true,
            willSave: false,
            willSaveWaitUntil: false,
            didSave: true,
          },
        },
      },
      rootUri: workspaceUri,
      workspaceFolders: [
        {
          uri: workspaceUri,
          name: path.basename(this.options.workspaceFolder),
        },
      ],
      initializationOptions: {
        testMode: true, // Enables notifications we need
      },
    });

    // Send initialized notification
    this.sendNotification("initialized", {});

    // Set up default configuration
    this.sendNotification("workspace/didChangeConfiguration", {
      settings: {
        tailwindCSS: {
          validate: true,
          lint: {
            cssConflict: "warning",
            invalidApply: "error",
            invalidScreen: "error",
            invalidVariant: "error",
            invalidConfigPath: "error",
            invalidTailwindDirective: "error",
            recommendedVariantOrder: "warning",
          },
        },
      },
    });

    this.initialized = true;
  }

  private findServerPath(): string {
    const require = createRequire(import.meta.url);

    // Find the tailwindcss-language-server binary
    try {
      const pkgPath = require.resolve(
        "@tailwindcss/language-server/package.json"
      );
      const pkgDir = path.dirname(pkgPath);
      return path.join(pkgDir, "bin", "tailwindcss-language-server");
    } catch {
      throw new Error(
        "Could not find @tailwindcss/language-server. Make sure it is installed."
      );
    }
  }

  private setupMessageHandling(): void {
    if (!this.process?.stdout) return;

    this.process.stdout.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString();
      this.processBuffer();
    });

    this.process.stderr?.on("data", (chunk: Buffer) => {
      // Optionally log stderr for debugging
      // console.error("LSP stderr:", chunk.toString());
    });
  }

  private processBuffer(): void {
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;

      const header = this.buffer.slice(0, headerEnd);
      const contentLengthMatch = header.match(/Content-Length: (\d+)/i);
      if (!contentLengthMatch) {
        this.buffer = this.buffer.slice(headerEnd + 4);
        continue;
      }

      const contentLength = parseInt(contentLengthMatch[1], 10);
      const messageStart = headerEnd + 4;
      const messageEnd = messageStart + contentLength;

      if (this.buffer.length < messageEnd) {
        return;
      }

      const messageStr = this.buffer.slice(messageStart, messageEnd);
      this.buffer = this.buffer.slice(messageEnd);

      try {
        const message: JsonRpcMessage = JSON.parse(messageStr);
        this.handleMessage(message);
      } catch {
        // Silently ignore non-JSON messages (e.g., log output)
      }
    }
  }

  private handleMessage(message: JsonRpcMessage): void {
    // Handle response to our request
    if (message.id !== undefined && !message.method) {
      const pending = this.pendingRequests.get(message.id);
      if (pending) {
        this.pendingRequests.delete(message.id);
        if (message.error) {
          pending.reject(new Error(message.error.message));
        } else {
          pending.resolve(message.result);
        }
      }
      return;
    }

    // Handle diagnostics notification
    if (message.method === "textDocument/publishDiagnostics") {
      const params = message.params as PublishDiagnosticsParams;
      if (this.diagnosticsHandler) {
        this.diagnosticsHandler(params);
      }
      return;
    }

    // Handle configuration request from server
    if (message.method === "workspace/configuration" && message.id !== undefined) {
      this.sendResponse(message.id, [
        {
          validate: true,
          lint: {
            cssConflict: "warning",
            invalidApply: "error",
            invalidScreen: "error",
            invalidVariant: "error",
            invalidConfigPath: "error",
            invalidTailwindDirective: "error",
            recommendedVariantOrder: "warning",
          },
        },
      ]);
      return;
    }

    // Handle other server requests
    if (message.method && message.id !== undefined) {
      this.sendResponse(message.id, null);
    }
  }

  private sendMessage(message: JsonRpcMessage): void {
    if (!this.process?.stdin) {
      throw new Error("Language server not started");
    }

    const content = JSON.stringify(message);
    const header = `Content-Length: ${Buffer.byteLength(content)}\r\n\r\n`;
    this.process.stdin.write(header + content);
  }

  private sendResponse(id: number, result: unknown): void {
    this.sendMessage({
      jsonrpc: "2.0",
      id,
      result,
    });
  }

  sendNotification(method: string, params: unknown): void {
    this.sendMessage({
      jsonrpc: "2.0",
      method,
      params,
    });
  }

  async sendRequest(method: string, params: unknown): Promise<unknown> {
    const id = ++this.messageId;

    return new Promise((resolve, reject) => {
      this.pendingRequests.set(id, { resolve, reject });
      this.sendMessage({
        jsonrpc: "2.0",
        id,
        method,
        params,
      });

      setTimeout(() => {
        if (this.pendingRequests.has(id)) {
          this.pendingRequests.delete(id);
          reject(new Error(`Request ${method} timed out`));
        }
      }, 60000);
    });
  }

  async openDocument(uri: string, content: string, languageId: string): Promise<void> {
    const version = 1;
    this.documentVersions.set(uri, version);

    this.sendNotification("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId,
        version,
        text: content,
      },
    });
  }

  async closeDocument(uri: string): Promise<void> {
    this.documentVersions.delete(uri);
    this.sendNotification("textDocument/didClose", {
      textDocument: { uri },
    });
  }

  async shutdown(): Promise<void> {
    if (!this.process) return;

    try {
      await this.sendRequest("shutdown", {});
      this.sendNotification("exit", {});
    } catch {
      // Ignore errors during shutdown
    }

    this.process.kill();
    this.process = null;
    this.initialized = false;
    this.initPromise = null;
  }
}
