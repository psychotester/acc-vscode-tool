import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs/promises";
import JSZip from "jszip";
import { FlowPanel } from "./panels/FlowPanel";
import { ChatPanel } from "./panels/ChatPanel";

type Mode =
  | "balanced"
  | "terse"
  | "verbose"
  | "review"
  | "scalability"
  | "security";

const DOCS = "docs";
const STATE = "state";
const STATE_MD = "project_state.md";
const STATE_JSON = "project_state.json";
const CHANGELOG = "CHANGELOG.md";
const README = "README.md";

export async function activate(context: vscode.ExtensionContext) {
  // ACC: Open Chat (chat webview)
  const openChat = vscode.commands.registerCommand("acc.openChat", async () => {
    ChatPanel.open(context);
  });

  // ACC: Toggle Chat Mode (code/general)
  const toggleChatMode = vscode.commands.registerCommand(
    "acc.toggleChatMode",
    async () => {
      const cfg = vscode.workspace.getConfiguration();
      const current = (cfg.get<string>("acc.chat.mode") || "code") as
        | "code"
        | "general";
      const next = current === "code" ? "general" : "code";
      await cfg.update(
        "acc.chat.mode",
        next,
        vscode.ConfigurationTarget.Global
      );
      vscode.window.showInformationMessage(`ACC chat mode: ${next}`);
      ChatPanel.post({ type: "chat:mode", mode: next });
    }
  );

  // NOTE: retainContextWhenHidden is *not* part of WebviewOptions; set it on the panel itself.
  vscode.window.registerWebviewPanelSerializer?.("accChat", {
    async deserializeWebviewPanel(panel: vscode.WebviewPanel) {
      panel.webview.options = { enableScripts: true };
      // Type exists on WebviewPanel; deprecated but valid for our use.
      (panel as any).retainContextWhenHidden = true;
    },
  });

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => {})
  );

  // Message router for Chat
  vscode.window.registerWebviewViewProvider?.("accChatView", {
    resolveWebviewView() {},
  });
  vscode.workspace.onDidChangeConfiguration(() => {});

  // Global webview message listener
  context.subscriptions.push(vscode.window.onDidChangeWindowState(() => {}));

  // Receive messages from any webview
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(() => {})
  );

  // We attach a message listener when panel exists
  const webviews = [FlowPanel, ChatPanel]; // keep reference
  (function attachChatListener() {
    const orig = ChatPanel.open;
    ChatPanel.open = function (ctx) {
      orig.call(ChatPanel, ctx);
      ChatPanel.current!.webview.onDidReceiveMessage(async (msg) => {
        if (msg?.type === "chat:send") {
          await handleChatPrompt(msg.prompt);
        }
        if (msg?.type === "chat:getMode") {
          ChatPanel.post({ type: "chat:mode", mode: getMode() });
        }
        if (msg?.type === "chat:setMode") {
          const m = msg.mode === "general" ? "general" : "code";
          await vscode.workspace
            .getConfiguration()
            .update("acc.chat.mode", m, vscode.ConfigurationTarget.Global);
          ChatPanel.post({ type: "chat:mode", mode: m });
          vscode.window.setStatusBarMessage(`ACC chat mode: ${m}`, 2000);
        }
      });
    };
  })();

  async function handleChatPrompt(prompt: string) {
    try {
      ChatPanel.post({ type: "chat:info", text: "Generating…" });
      const apiKey =
        vscode.workspace.getConfiguration().get<string>("acc.openaiApiKey") ||
        "";
      const model =
        vscode.workspace.getConfiguration().get<string>("acc.model") ||
        "gpt-4o-mini";
      const outDir =
        vscode.workspace
          .getConfiguration()
          .get<string>("acc.codegen.outputDir") || "generated";
      const root = await ensureWorkspaceRoot();
      const mode = getMode();
      if (!root) {
        if (mode === "general") {
          ChatPanel.post({
            type: "chat:error",
            text: "No workspace open (chat still works, but file writes are disabled).",
          });
        } else {
          ChatPanel.post({ type: "chat:error", text: "No workspace open." });
        }
        if (mode === "general") {
          const text = await simpleLLM(apiKey, model, prompt);
          ChatPanel.post({ type: "chat:reply", text });
        }
        return;
      }

      // If no API key, return a friendly message with instructions
      if (!apiKey) {
        if (mode === "general") {
          ChatPanel.post({
            type: "chat:reply",
            text: 'No API key set. Go to Settings → "acc.openaiApiKey".\n(Reply shown without code write.)',
          });
          return;
        } else {
          ChatPanel.post({
            type: "chat:reply",
            text: 'No API key set. Go to Settings → "acc.openaiApiKey".\n(For now, creating a placeholder file from your prompt.)',
          });
          await writeGeneratedFile(
            root,
            outDir,
            prompt,
            `// Placeholder generated for: ${prompt}\n`
          );
          return;
        }
      }

      if (mode === "general") {
        const text = await simpleLLM(apiKey, model, prompt);
        ChatPanel.post({ type: "chat:reply", text });
      } else {
        const code = await llmGenerateCode(apiKey, model, prompt);
        await writeGeneratedFile(root, outDir, prompt, code);
        ChatPanel.post({
          type: "chat:reply",
          text:
            code.slice(0, 4000) +
            (code.length > 4000 ? "\n…(truncated in view)" : ""),
        });
      }
    } catch (e: any) {
      ChatPanel.post({ type: "chat:error", text: e?.message || String(e) });
    }
  }

  function getMode(): "code" | "general" {
    const m =
      vscode.workspace.getConfiguration().get<string>("acc.chat.mode") ||
      "code";
    return m === "general" ? "general" : "code";
  }

  async function llmGenerateCode(
    apiKey: string,
    model: string,
    prompt: string
  ): Promise<string> {
    // Minimal fetch to OpenAI Chat Completions; you can swap to your provider.
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content:
              "You are a senior engineer. Produce a single self-contained file unless asked otherwise.",
          },
          { role: "user", content: prompt },
        ],
        temperature: 0.2,
      }),
    });
    if (!res.ok)
      throw new Error(`LLM request failed: ${res.status} ${res.statusText}`);
    const data: any = await res.json(); // cast because res.json() is unknown in strict mode
    const text: string = data?.choices?.[0]?.message?.content ?? "";
    return extractCode(text) || text;
  }

  async function simpleLLM(
    apiKey: string,
    model: string,
    prompt: string
  ): Promise<string> {
    if (!apiKey) return "No API key configured.";
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        messages: [
          {
            role: "system",
            content: "You are a concise, helpful senior engineer.",
          },
          { role: "user", content: prompt },
        ],
      }),
    });
    if (!res.ok)
      throw new Error(`LLM request failed: ${res.status} ${res.statusText}`);
    const data: any = await res.json();
    return data?.choices?.[0]?.message?.content ?? "(no content)";
  }

  function extractCode(text: string): string | null {
    const m = text.match(/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/);
    return m ? m[1].trim() : null;
  }

  async function writeGeneratedFile(
    root: string,
    outDir: string,
    prompt: string,
    contents: string
  ) {
    await fs.mkdir(path.join(root, outDir), { recursive: true });
    const slug =
      prompt
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .slice(0, 60)
        .replace(/^-|-$/g, "") || "code";
    const filePath = path.join(root, outDir, `acc_${slug}.ts`);
    await fs.writeFile(filePath, contents, "utf8");
    const doc = await vscode.workspace.openTextDocument(
      vscode.Uri.file(filePath)
    );
    await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
    vscode.window.showInformationMessage(
      `ACC: Wrote ${path.relative(root, filePath)}`
    );
  }

  const status = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    100
  );
  status.text = "ACC (balanced)";
  status.tooltip = "Agentic Code Companion Mode";
  status.command = "acc.setMode";
  status.show();

  const setMode = vscode.commands.registerCommand("acc.setMode", async () => {
    const pick = await vscode.window.showQuickPick(
      ["balanced", "terse", "verbose", "review", "scalability", "security"],
      { placeHolder: "Select ACC mode" }
    );
    if (!pick) {
      return;
    }
    context.workspaceState.update("acc.mode", pick);
    status.text = `ACC (${pick})`;
    vscode.window.showInformationMessage(`ACC mode set to ${pick}`);
  });

  const showFlow = vscode.commands.registerCommand("acc.showFlow", async () => {
    const root = await ensureWorkspaceRoot();
    if (!root) {
      return;
    }
    const statePath = path.join(root, STATE, STATE_JSON);
    const mdPath = path.join(root, STATE, STATE_MD);

    const state = await readJSONSafe(statePath);
    const flow = {
      version: state?.version ?? "v1.0.0",
      date: state?.date ?? new Date().toISOString().slice(0, 10),
      goals: state?.goals ?? [],
      next_steps: state?.next_steps ?? [],
      open_todos: state?.open_todos ?? [],
      assumptions: state?.assumptions ?? [],
      mode: (context.workspaceState.get("acc.mode") as Mode) ?? "balanced",
    };

    FlowPanel.render(context, flow, mdPath);
  });

  const exportState = vscode.commands.registerCommand(
    "acc.exportState",
    async () => {
      const root = await ensureWorkspaceRoot();
      if (!root) {
        return;
      }
      await ensureDirs(root);

      const jsonPath = path.join(root, STATE, STATE_JSON);
      const mdPath = path.join(root, STATE, STATE_MD);
      const docsReadme = path.join(root, DOCS, README);
      const docsChangelog = path.join(root, DOCS, CHANGELOG);

      // current version
      const curr = (await readJSONSafe(jsonPath)) ?? {};
      const version = curr.version ?? "v1.0.0";
      const date = new Date().toISOString().slice(0, 10);

      const j = {
        version,
        date,
        name: "Agentic Code Companion",
        stage: "stable",
        goals: curr.goals ?? [],
        architecture: curr.architecture ?? {
          modes: ["balanced", "terse", "review", "scalability", "security"],
          core_components: [
            "flow_manager",
            "versioning_engine",
            "state_exporter",
            "changelog_generator",
            "quality_enforcer",
          ],
          response_format: ["PLAN", "PATCH", "NOTES", "TESTS", "NEXT"],
        },
        quality_gates: curr.quality_gates ?? {
          typing: "TypeScript strict",
          linting: "ESLint + Prettier",
          ci_pipeline: ["lint", "test", "build"],
          security: ["env_example", "dependency_audit"],
        },
        open_todos: curr.open_todos ?? [],
        next_steps: curr.next_steps ?? [],
        metadata: {
          author: "Agentic Code Companion",
          version_system: "semantic",
          auto_diff: true,
          show_flow: true,
        },
      };

      await fs.writeFile(jsonPath, JSON.stringify(j, null, 2), "utf8");
      const md = `# Project State — Agentic Code Companion ${version}
**Date:** ${date}
**Version:** ${version}

## Overview
Exported project state.

## Goals
${(j.goals as string[]).map((x) => `- ${x}`).join("\n") || "- (none)"}

## Next Steps
${(j.next_steps as string[]).map((x) => `- ${x}`).join("\n") || "- (none)"}
`;
      await fs.writeFile(mdPath, md, "utf8");

      // ensure docs exist minimally
      if (!(await exists(docsReadme))) {
        await fs.writeFile(
          docsReadme,
          `# Agentic Code Companion ${version}\n\nSee CHANGELOG.md for details.\n`,
          "utf8"
        );
      }
      if (!(await exists(docsChangelog))) {
        await fs.writeFile(
          docsChangelog,
          `# CHANGELOG\n\n## [${version}] – ${date}\n\n### Added\n- Initialized project state.\n`,
          "utf8"
        );
      }

      vscode.window.showInformationMessage(
        `ACC: Exported state (Markdown/JSON) for ${version}.`
      );
    }
  );

  const importState = vscode.commands.registerCommand(
    "acc.importState",
    async () => {
      const root = await ensureWorkspaceRoot();
      if (!root) {
        return;
      }
      await ensureDirs(root);

      const pick = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: "Import",
        filters: { "State Files": ["json", "md"], "All Files": ["*"] },
      });
      if (!pick || !pick[0]) {
        return;
      }

      const fp = pick[0].fsPath;
      if (fp.toLowerCase().endsWith(".json")) {
        const buf = await fs.readFile(fp, "utf8");
        const parsed = JSON.parse(buf);
        await fs.writeFile(
          path.join(root, STATE, STATE_JSON),
          JSON.stringify(parsed, null, 2),
          "utf8"
        );
        vscode.window.showInformationMessage(
          `ACC: Imported JSON state ${parsed.version ?? ""}.`
        );
      } else {
        const buf = await fs.readFile(fp, "utf8");
        await fs.writeFile(path.join(root, STATE, STATE_MD), buf, "utf8");
        vscode.window.showInformationMessage("ACC: Imported Markdown state.");
      }
    }
  );

  const bumpVersion = vscode.commands.registerCommand(
    "acc.bumpVersion",
    async () => {
      const root = await ensureWorkspaceRoot();
      if (!root) {
        return;
      }
      await ensureDirs(root);

      const jsonPath = path.join(root, STATE, STATE_JSON);
      const curr = (await readJSONSafe(jsonPath)) ?? { version: "v1.0.0" };
      const suggestion = suggestBump(curr.version ?? "v1.0.0", "patch");

      const pick = await vscode.window.showQuickPick(
        [
          {
            label: `patch → ${suggestion.patch}`,
            description: "Backward compatible fixes",
          },
          {
            label: `minor → ${suggestion.minor}`,
            description: "Backward compatible features",
          },
          {
            label: `major → ${suggestion.major}`,
            description: "Breaking changes",
          },
          { label: "custom", description: "Enter your own version" },
        ],
        { placeHolder: `Current ${curr.version}. Choose bump:` }
      );
      if (!pick) {
        return;
      }

      let newVer = "";
      if (pick.label.startsWith("custom")) {
        const inp = await vscode.window.showInputBox({
          prompt: "Enter version (vX.Y.Z)",
          value: curr.version,
        });
        if (!inp) {
          return;
        }
        newVer = normalizeVersion(inp);
      } else {
        newVer = pick.label.split("→")[1].trim();
      }

      curr.version = newVer;
      curr.date = new Date().toISOString().slice(0, 10);
      await fs.writeFile(jsonPath, JSON.stringify(curr, null, 2), "utf8");

      const changePath = path.join(root, "docs", "CHANGELOG.md");
      const existing = (await exists(changePath))
        ? await fs.readFile(changePath, "utf8")
        : "# CHANGELOG\n";
      const entry = `\n## [${newVer}] – ${curr.date}\n\n### Changed\n- Version bump.\n`;
      await fs.writeFile(changePath, existing + entry, "utf8");

      vscode.window.showInformationMessage(`ACC: Bumped version to ${newVer}.`);
    }
  );

  const generateChangelog = vscode.commands.registerCommand(
    "acc.generateChangelog",
    async () => {
      const root = await ensureWorkspaceRoot();
      if (!root) {
        return;
      }

      const from = await vscode.window.showInputBox({
        prompt: "From version (vX.Y.Z)",
        value: "v1.0.0",
      });
      if (!from) {
        return;
      }
      const to = await vscode.window.showInputBox({
        prompt: "To version (vX.Y.Z)",
        value: await currentVersion(root),
      });
      if (!to) {
        return;
      }

      const changePath = path.join(root, "docs", "CHANGELOG.md");
      const date = new Date().toISOString().slice(0, 10);
      const entry = `\n## [${normalizeVersion(
        to
      )}] – ${date}\n\n### Added\n- Summary between ${normalizeVersion(
        from
      )} → ${normalizeVersion(to)}.\n`;
      const existing = (await exists(changePath))
        ? await fs.readFile(changePath, "utf8")
        : "# CHANGELOG\n";
      await fs.writeFile(changePath, existing + entry, "utf8");
      vscode.window.showInformationMessage(
        `ACC: Appended changelog for ${to}.`
      );
    }
  );

  const bundleZip = vscode.commands.registerCommand(
    "acc.bundleZip",
    async () => {
      const root = await ensureWorkspaceRoot();
      if (!root) {
        return;
      }
      await ensureDirs(root);

      const version = await currentVersion(root);
      const manifest = await generateManifest(root, version);
      const zipName = `agentic_state_bundle_${version}.zip`;
      const outPath = path.join(root, zipName);

      const zip = new JSZip();
      const docs = path.join(root, DOCS);
      const state = path.join(root, STATE);

      await addIfExists(zip, `docs/${README}`, path.join(docs, README));
      await addIfExists(zip, `docs/${CHANGELOG}`, path.join(docs, CHANGELOG));
      await addIfExists(zip, `state/${STATE_MD}`, path.join(state, STATE_MD));
      await addIfExists(
        zip,
        `state/${STATE_JSON}`,
        path.join(state, STATE_JSON)
      );
      zip.file("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2)));

      const buf = await zip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
      });
      await fs.writeFile(outPath, buf);
      vscode.window.showInformationMessage(`ACC: Bundled → ${zipName}`);
    }
  );
  context.subscriptions.push(
    setMode,
    showFlow,
    exportState,
    importState,
    bumpVersion,
    generateChangelog,
    bundleZip,
    openChat,
    toggleChatMode,
    status
  );
}

export function deactivate() {}

async function ensureWorkspaceRoot(): Promise<string | null> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    vscode.window.showErrorMessage("ACC: Open a workspace/folder first.");
    return null;
  }
  return folders[0].uri.fsPath;
}
async function ensureDirs(root: string) {
  await fs.mkdir(path.join(root, "docs"), { recursive: true });
  await fs.mkdir(path.join(root, "state"), { recursive: true });
}
async function exists(p: string) {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}
function normalizeVersion(v: string) {
  const m = v.match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  if (!m) {
    throw new Error("Invalid version");
  }
  return `v${m[1]}.${m[2]}.${m[3]}`;
}
function suggestBump(v: string, defaultKind: "major" | "minor" | "patch") {
  const m = v.match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  const [maj, min, pat] = m ? m.slice(1).map(Number) : [1, 0, 0];
  return {
    patch: `v${maj}.${min}.${pat + 1}`,
    minor: `v${maj}.${min + 1}.0`,
    major: `v${maj + 1}.0.0`,
    default: defaultKind,
  };
}
async function readJSONSafe(fp: string) {
  try {
    const s = await fs.readFile(fp, "utf8");
    return JSON.parse(s);
  } catch {
    return null;
  }
}
async function currentVersion(root: string) {
  const j = await readJSONSafe(path.join(root, STATE, STATE_JSON));
  return j?.version ?? "v1.0.0";
}
async function generateManifest(root: string, version: string) {
  const files = [
    path.join(root, "docs", README),
    path.join(root, "docs", CHANGELOG),
    path.join(root, "state", STATE_MD),
    path.join(root, "state", STATE_JSON),
  ];
  const entries: any[] = [];
  for (const fp of files) {
    if (await exists(fp)) {
      const buf = await fs.readFile(fp);
      const sha = await sha256(buf);
      entries.push({
        path: path.relative(root, fp),
        size: buf.length,
        sha256: sha,
      });
    }
  }
  return {
    name: "agentic_state_bundle",
    version,
    generated_at: new Date().toISOString(),
    files: entries,
  };
}
async function sha256(buf: Buffer): Promise<string> {
  // Node 18+ subtle crypto; fallback to createHash if needed
  const nodeCrypto = await import("crypto");
  return nodeCrypto.createHash("sha256").update(buf).digest("hex");
}
async function addIfExists(zip: JSZip, zipPath: string, filePath: string) {
  try {
    const data = await fs.readFile(filePath);
    zip.file(zipPath, data);
  } catch {
    /* ignore */
  }
}
