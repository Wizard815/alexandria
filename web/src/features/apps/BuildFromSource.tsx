// No build of the server's version for this kind of computer yet (the usual Mac case: nobody had a
// Mac to make one). One Terminal command downloads the source, builds the app here, installs it,
// and hands the finished build to the server, so the next person on this platform just updates.
// librarian/src/features/appbuilds/build-from-source.sh is the script it runs.
import { useState } from 'react';
import { CopyButton } from '../../lib/copy.tsx';
import type { AppPlatform, BuildTicket } from '../../lib/nativeApp.ts';
import { ErrorBox, useAction } from '../../ui/index.tsx';
import { PLATFORM_NAMES } from './useBuilds.ts';

export function BuildFromSource({ platform, version, pending, buildTicket }: { platform: AppPlatform; version: string; pending: boolean; buildTicket: (p: AppPlatform) => Promise<BuildTicket> }) {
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
          : `You can build it on this computer from the source. It installs here, and the finished app goes to the server so the next ${name} player just presses Update.`}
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
