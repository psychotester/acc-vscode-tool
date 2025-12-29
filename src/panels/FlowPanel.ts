import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';

export class FlowPanel {
  public static current: vscode.WebviewPanel | undefined;

  static render(context: vscode.ExtensionContext, flow: any, mdPath: string) {
    const column = vscode.ViewColumn.Beside;
    if (FlowPanel.current) {
      FlowPanel.current.reveal(column);
      FlowPanel.current.webview.html = FlowPanel.html(context, flow);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'accFlow',
      'Agentic Flow',
      column,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    panel.webview.html = FlowPanel.html(context, flow);

    panel.webview.onDidReceiveMessage(async (msg) => {
      if (msg.type === 'open-md') {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(mdPath));
        vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      }
    });

    panel.onDidDispose(() => FlowPanel.current = undefined);
    FlowPanel.current = panel;
  }

  static html(context: vscode.ExtensionContext, flow: any) {
    const cssUri = FlowPanel.mediaUri(context, 'flowView.css');
    const goals = (flow.goals ?? []).map((g: string) => `<li>${escapeHtml(g)}</li>`).join('') || '<li>(none)</li>';
    const nexts = (flow.next_steps ?? []).map((g: string) => `<li>${escapeHtml(g)}</li>`).join('') || '<li>(none)</li>';
    const todos = (flow.open_todos ?? []).map((g: string) => `<li>${escapeHtml(g)}</li>`).join('') || '<li>(none)</li>';

    return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' ${FlowPanel.cspSource(context)}; img-src ${FlowPanel.cspSource(context)} https: data:; script-src 'nonce-acc';">
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link href="${cssUri}" rel="stylesheet" />
  <title>Agentic Flow</title>
</head>
<body>
  <h1>Agentic Flow <span class="tag">${escapeHtml(flow.mode ?? 'balanced')}</span></h1>
  <div class="section kv">
    <div>Version</div><div>${escapeHtml(flow.version)}</div>
    <div>Date</div><div>${escapeHtml(flow.date)}</div>
  </div>

  <div class="section">
    <strong>Goals</strong>
    <ul>${goals}</ul>
  </div>

  <div class="section">
    <strong>Next Steps</strong>
    <ul>${nexts}</ul>
  </div>

  <div class="section">
    <strong>Open TODOs</strong>
    <ul>${todos}</ul>
  </div>

  <div class="section">
    <button onclick="vscode.postMessage({type:'open-md'})">Open project_state.md</button>
  </div>

  <script nonce="acc">
    const vscode = acquireVsCodeApi();
  </script>
</body>
</html>`;
  }

  static mediaUri(context: vscode.ExtensionContext, file: string) {
    const onDisk = vscode.Uri.file(path.join(context.extensionPath, 'media', file));
    return onDisk.with({ scheme: 'vscode-resource' });
  }

  static cspSource(context: vscode.ExtensionContext) {
    // For modern VS Code, use panel.webview.cspSource ideally; kept simple here.
    return 'vscode-resource:';
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (m) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'} as any)[m]);
}
