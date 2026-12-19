// Shows a fresh AI (MCP) connection once: the key, a config to paste into
// Claude / Cursor, and the Claude Code command.
import { CopyButton } from '../../lib/copy.tsx';

export interface McpConnection {
  url: string;
  key: string;
  access: 'read' | 'write';
  config: unknown;
  claudeCode: string;
  /** The Claude Desktop extension (.mcpb) to download. */
  desktopBundle?: string;
}

/** Claude Desktop: download the Alexandria extension, open it, paste the address and a scribe key. */
export function ClaudeDesktopSteps({ url, bundle, keyText }: { url: string; bundle: string; keyText?: string }) {
  return (
    <div className="stack tight">
      <span className="small"><strong>Claude Desktop</strong>: install the Alexandria extension.</span>
      <ol className="small" style={{ margin: 0, paddingLeft: 20 }}>
        <li>Download it and open the file (or drag it onto Claude Desktop's <em>Settings → Extensions</em> page).</li>
        <li>Press <strong>Install</strong>. The address is filled in: <span className="mono">{url}</span></li>
        <li>Paste {keyText ?? 'your scribe key'} into <strong>Scribe key</strong> and turn the extension on.</li>
      </ol>
      <p className="tiny muted" style={{ margin: 0 }}>It runs on your computer, so Alexandria can stay on your home network: that computer only needs to reach this address.</p>
      <div className="row"><a className="btn primary" href={bundle} download="alexandria.mcpb">Download for Claude Desktop</a></div>
    </div>
  );
}


export function McpCard({ mcp }: { mcp: McpConnection }) {
  const json = JSON.stringify(mcp.config, null, 2);
  return (
    <div className="card gold">
      <div className="card-head">
        <h2>Your AI connection</h2>
        <span className={`chip ${mcp.access === 'read' ? 'teal' : 'red'}`}>{mcp.access === 'read' ? 'Read-only' : 'Can make changes'}</span>
      </div>
      <p className="small muted">
        {mcp.access === 'read'
          ? 'Your AI app can look things up in this world: lore, people, the calendar, your inventory. It sees only what you can see, and it cannot change anything.'
          : 'This key lets your AI app make changes as the GM. Keep it to yourself.'}{' '}
        This is the only time the key is shown. You can make a new one any time under “Connect an AI”.
      </p>
      <ClaudeDesktopSteps url={mcp.url} bundle={mcp.desktopBundle ?? `${mcp.url}/claude-desktop.mcpb`} keyText="the key below" />
      <div className="row"><CopyButton text={mcp.key} label="Copy key" /></div>
      <div className="stack tight">
        <span className="small"><strong>Cursor, VS Code and other MCP apps</strong>: add this to the app's MCP settings.</span>
        <pre className="mono" style={{ margin: 0, padding: 10, borderRadius: 6, background: 'var(--input)', border: '1px solid var(--line)', overflowX: 'auto' }}>{json}</pre>
        <div className="row"><CopyButton text={json} label="Copy settings" /></div>
      </div>
      <div className="stack tight">
        <span className="small"><strong>Claude Code</strong>: run this once.</span>
        <pre className="mono" style={{ margin: 0, padding: 10, borderRadius: 6, background: 'var(--input)', border: '1px solid var(--line)', overflowX: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{mcp.claudeCode}</pre>
        <div className="row"><CopyButton text={mcp.claudeCode} label="Copy command" /></div>
      </div>
    </div>
  );
}
