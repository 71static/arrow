import * as vscode from "vscode";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  parse,
  validate,
  fix,
  flattenTokens,
  type ArrowSystem,
  type Tokens,
  type Violation,
} from "@arrow71/core";

const SUPPORTED = [
  "typescriptreact",
  "javascriptreact",
  "typescript",
  "javascript",
  "css",
  "scss",
  "html",
  "vue",
  "svelte",
];

export function activate(context: vscode.ExtensionContext): void {
  const diagnostics = vscode.languages.createDiagnosticCollection("arrow");
  context.subscriptions.push(diagnostics);

  const run = (doc: vscode.TextDocument): void => {
    if (!SUPPORTED.includes(doc.languageId)) return;
    const loaded = loadSystem(doc);
    if (!loaded) {
      diagnostics.delete(doc.uri);
      return;
    }
    const violations = validate(doc.getText(), loaded.system, {
      tokens: loaded.tokens,
    });
    diagnostics.set(
      doc.uri,
      violations.map((v) => toDiagnostic(v)),
    );
  };

  vscode.workspace.onDidOpenTextDocument(run, null, context.subscriptions);
  vscode.workspace.onDidSaveTextDocument(run, null, context.subscriptions);
  vscode.workspace.onDidChangeTextDocument(
    (e) => run(e.document),
    null,
    context.subscriptions,
  );
  vscode.workspace.textDocuments.forEach(run);

  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      SUPPORTED.map((language) => ({ language })),
      {
        provideCodeActions(): vscode.CodeAction[] {
          const action = new vscode.CodeAction(
            "Fix with Arrow",
            vscode.CodeActionKind.QuickFix,
          );
          action.command = {
            command: "arrow.fixDocument",
            title: "Arrow: Fix current file",
          };
          return [action];
        },
      },
    ),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("arrow.fixDocument", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const doc = editor.document;
      const loaded = loadSystem(doc);
      if (!loaded) {
        void vscode.window.showWarningMessage(
          "Arrow: no design system found (run `arrow init`).",
        );
        return;
      }
      const { output, changes } = fix(doc.getText(), loaded.system, {
        tokens: loaded.tokens,
      });
      if (changes.length === 0) {
        void vscode.window.showInformationMessage("Arrow: nothing to fix.");
        return;
      }
      const whole = new vscode.Range(
        doc.positionAt(0),
        doc.positionAt(doc.getText().length),
      );
      await editor.edit((b) => b.replace(whole, output));
      void vscode.window.showInformationMessage(
        `Arrow: fixed ${changes.length} issue(s).`,
      );
      run(doc);
    }),
  );
}

export function deactivate(): void {
  // nothing to clean up beyond context.subscriptions
}

function toDiagnostic(v: Violation): vscode.Diagnostic {
  const line = Math.max(0, v.line - 1);
  const col = Math.max(0, v.column - 1);
  const range = new vscode.Range(line, col, line, col + String(v.found).length);
  const d = new vscode.Diagnostic(
    range,
    `${v.message}${v.suggestion ? ` → ${v.suggestion}` : ""}`,
    v.severity === "error"
      ? vscode.DiagnosticSeverity.Error
      : vscode.DiagnosticSeverity.Warning,
  );
  d.source = "arrow";
  d.code = v.rule;
  return d;
}

function loadSystem(
  doc: vscode.TextDocument,
): { system: ArrowSystem; tokens?: Tokens } | null {
  const folder =
    vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath ??
    dirname(doc.uri.fsPath);
  const configured = vscode.workspace
    .getConfiguration("arrow")
    .get<string>("systemPath");

  let systemPath =
    configured && configured.length > 0 ? join(folder, configured) : "";
  if (!systemPath) {
    const cfg = join(folder, "arrow.config.json");
    if (existsSync(cfg)) {
      try {
        const parsed = JSON.parse(readFileSync(cfg, "utf8")) as {
          system?: string;
        };
        if (parsed.system) systemPath = join(folder, parsed.system);
      } catch {
        /* ignore malformed config */
      }
    }
  }
  if (!systemPath || !existsSync(systemPath)) return null;

  const system = parse(readFileSync(systemPath, "utf8"));
  let tokens: Tokens | undefined;
  if (system.tokensPath) {
    const tp = join(dirname(systemPath), system.tokensPath);
    if (existsSync(tp)) {
      try {
        tokens = flattenTokens(JSON.parse(readFileSync(tp, "utf8")));
      } catch {
        /* ignore */
      }
    }
  }
  return { system, tokens };
}
