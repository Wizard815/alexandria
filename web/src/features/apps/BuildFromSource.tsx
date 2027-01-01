// No build of the server's version for this kind of computer yet (the usual Mac case: nobody had a
// Mac to make one). One Terminal command downloads the source, builds the app here, installs it,
// and hands the finished build to the server, so the next person on this platform just updates.
// librarian/src/features/appbuilds/build-from-source.sh is the script it runs.
import { useState } from 'react';
import { CopyButton } from '../../lib/copy.tsx';
import { inApp, type AppPlatform, type BuildTicket } from '../../lib/nativeApp.ts';
import { useAuth } from '../../lib/auth.tsx';
import { ErrorBox, useAction } from '../../ui/index.tsx';
import { PLATFORM_NAMES } from './useBuilds.ts';

export function BuildFromSource({ platform, version, pending, review, buildTicket }: { platform: AppPlatform; version: string; pending: boolean; review?: boolean; buildTicket: (p: AppPlatform) => Promise<BuildTicket> }) {
  const act = useAction();
  const [cmd, setCmd] = useState<string | null>(null);
  const name = PLATFORM_NAMES[platform] ?? platform;
  const origin = window.location.origin;
  const start = () => act.run(async () => {
    const t = await buildTicket(platform);
    setCmd(`curl -fsSL '${origin}${t.script}' | bash -s -- '${origin}'`);
  });
  return (
    <div className="stack tight" data-testid="build-from-source">
      <p className="small">
        <strong>No {name} build of {version} on this server yet.</strong>{' '}
        {pending
          ? `Someone already built one; it waits for an admin to approve it. After that, Update shows here. You can still build your own copy:`
          : `You can build it on this computer from the source. It installs here, and the finished app goes to the server${review ? `. Once an admin approves it, the next ${name} player just presses Update.` : ` so the next ${name} player just presses Update.`}`}
      </p>
      <ErrorBox error={act.error} />
      {!cmd ? (
        <div className="row">
          <button type="button" className="btn" disabled={act.busy} onClick={() => void start()} data-testid="build-start"><i className="fa-solid fa-hammer" aria-hidden="true" /> Build {version} on this computer</button>
        </div>
      ) : (
        <>
          <ol className="small">
            <li>Open <strong>Terminal</strong>{platform === 'macos' ? ' (Applications, Utilities)' : ''}.</li>
            <li>Paste this and press Return. The link works once, for 6 hours.</li>
          </ol>
          <pre className="small" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', userSelect: 'all' }} data-testid="build-command">{cmd}</pre>
          <div className="row"><CopyButton text={cmd} label="Copy the command" /></div>
          <p className="tiny faint">
            {platform === 'macos'
              ? 'It needs the Command Line Tools (it asks to install them the first time), then installs Rust and Node in your home folder if they are missing. The first build takes 10 to 30 minutes. Alexandria closes, is replaced, and opens again at the end.'
              : 'It needs WebKitGTK (it tells you the apt line if it is missing), then installs Rust and Node in your home folder if they are missing. The first build takes 10 to 30 minutes.'}
          </p>
        </>
      )}
    </div>
  );
}

/** A desktop browser on a Mac or a Linux PC (an iPad says "Macintosh" too, but has touch). */
export function browserPlatform(): AppPlatform | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent;
  if (/Android|iPhone|iPad/i.test(ua)) return null;
  if (/Macintosh/i.test(ua)) return navigator.maxTouchPoints > 1 ? null : 'macos';
  if (/Linux x86_64/i.test(ua)) return 'linux';
  return null;
}

/**
 * The Mac updater: a file on the Desktop that, on each double-click, installs the newest Alexandria
 * from this server over the old one, or builds it from source when the server has none (and shares
 * it). Made by curl in Terminal so macOS opens it with no "unidentified developer" stop.
 */
export function MacUpdater() {
  const { client } = useAuth();
  const act = useAction();
  const [key, setKey] = useState<string | null>(null);
  const origin = window.location.origin;
  const make = () => act.run(async () => { setKey((await client.request<{ key: string }>('POST', '/api/apps/source/macos/updater')).key); });
  const q = key ? `k=${encodeURIComponent(key)}&s=${encodeURIComponent(origin)}` : '';
  const f = `~/Desktop/'Update Alexandria.command'`;
  const cmd = key ? `curl -fsSL '${origin}/api/apps/source/updater.command?${q}' -o ${f} && chmod +x ${f} && open ${f}` : '';
  const zip = () => { const u = `${origin}/api/apps/source/updater.zip?${q}`; if (inApp()) window.open(u, '_blank'); else window.location.assign(u); };
  return (
    <section className="card stack tight" aria-labelledby="macupd-h" data-testid="mac-updater">
      <h2 id="macupd-h">Mac updater</h2>
      <p className="small">One file on your Desktop that you double-click to install or update Alexandria. It gets the newest Mac app from this server, or builds it on your Mac when the server has none yet (and shares it, so the next Mac player just downloads). It replaces the old version and opens the new one.</p>
      <ErrorBox error={act.error} />
      {!key ? (
        <div className="row"><button type="button" className="btn" disabled={act.busy} onClick={() => void make()} data-testid="mac-updater-make"><i className="fa-brands fa-apple" aria-hidden="true" /> Get the Mac updater</button></div>
      ) : (
        <>
          <ol className="small">
            <li>Open <strong>Terminal</strong> (Applications, Utilities), paste this once and press Return:</li>
          </ol>
          <pre className="small" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', userSelect: 'all' }} data-testid="mac-updater-command">{cmd}</pre>
          <div className="row"><CopyButton text={cmd} label="Copy the command" /></div>
          <ol className="small" start={2}>
            <li>It puts <strong>Update Alexandria</strong> on your Desktop and runs it now. From then on, double-click that file whenever an update is out.</li>
          </ol>
          <p className="tiny faint">
            The first build takes 10 to 30 minutes (it installs the Command Line Tools, Rust and Node if they are missing, all in your home folder). Downloading a finished build takes a minute.
            {' '}Rather download the file? <button type="button" className="btn small ghost" onClick={zip}>Download Update Alexandria.zip</button> (macOS asks the first time: open System Settings, Privacy &amp; Security, and press Open Anyway).
            {' '}Getting a new updater turns off the old one. It lasts a year.
          </p>
        </>
      )}
    </section>
  );
}
