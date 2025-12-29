import * as vscode from 'vscode';
import * as path from 'path';

export class ChatPanel {
  public static current: vscode.WebviewPanel | undefined;

  static open(context: vscode.ExtensionContext) {
    const column = vscode.ViewColumn.Beside;
    if (ChatPanel.current) {
      ChatPanel.current.reveal(column);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'accChat',
      'ACC Chat',
      column,
      { enableScripts: true, retainContextWhenHidden: true }
    );

    panel.webview.html = this.html(context);
    panel.onDidDispose(() => ChatPanel.current = undefined);
    ChatPanel.current = panel;
  }

  static post(msg: any) {
    ChatPanel.current?.webview.postMessage(msg);
  }

  private static html(context: vscode.ExtensionContext) {
    const csp = "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; script-src 'nonce-acc';";
    return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ACC Chat</title>
  <style>
    body { font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; margin:0; padding:12px; }
    #log { height: 58vh; overflow: auto; border: 1px solid rgba(255,255,255,.08); border-radius:8px; padding:8px; }
    #top { display:flex; align-items:center; gap:8px; margin:0 0 8px 0; }
    #bar { display:flex; gap:8px; margin-top:8px; }
    textarea { flex:1; height:110px; }
    .msg { margin:8px 0; }
    .user { color:#8ad; }
    .bot { color:#9f9; white-space: pre-wrap; }
    button { padding:6px 12px; }
    .hint { opacity:.7; font-size:12px; margin-top:6px; }
    select { padding:4px 8px; }
  </style>
</head>
<body>
  <div id="top">
    <label for="mode">Mode:</label>
    <select id="mode">
      <option value="code">Code (writes files)</option>
      <option value="general">Chat (no files)</option>
    </select>
  </div>
  <div id="log"></div>
  <div id="bar">
    <textarea id="prompt" placeholder="Describe what you want (e.g., create a TypeScript email validator with tests)."></textarea>
    <button id="send">Generate</button>
  </div>
  <div id="hint" class="hint">ACC will write files to your workspace (respects <code>acc.codegen.outputDir</code>). You can review diffs in SCM.</div>
  <script nonce="acc">
    const vscode = acquireVsCodeApi();
    const log = document.getElementById('log');
    const prompt = document.getElementById('prompt');
    const send = document.getElementById('send');
    const modeSel = document.getElementById('mode');
    const hint = document.getElementById('hint');

    function add(kind, text) {
      const div = document.createElement('div');
      div.className = 'msg ' + kind;
      div.textContent = text;
      log.appendChild(div);
      log.scrollTop = log.scrollHeight;
    }
 
    function setModeUI(mode) {
      modeSel.value = mode;
      hint.textContent = mode === 'code'
        ? 'ACC will write files to your workspace (respects acc.codegen.outputDir).'
        : 'ACC is in chat mode. It will not write files.';
    }

    // Initialize mode from extension
    setModeUI('code');
    vscode.postMessage({ type: 'chat:getMode' });

    modeSel.onchange = () => {
      const v = modeSel.value;
      setModeUI(v);
      vscode.postMessage({ type: 'chat:setMode', mode: v });
    };


    send.onclick = () => {
      const p = prompt.value.trim();
      if (!p) return;
      add('user', p);
      vscode.postMessage({ type: 'chat:send', prompt: p });
      prompt.value = '';
    };

    window.addEventListener('message', e => {
      const { type, text } = e.data || {};
      if (type === 'chat:reply') add('bot', text);
      if (type === 'chat:error') add('bot', 'Error: ' + text);
      if (type === 'chat:info') add('bot', text);
      if (type === 'chat:mode') setModeUI(e.data.mode);
    });
  </script>
</body>
</html>`;
  }
}
