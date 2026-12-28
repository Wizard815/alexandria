// Sound → Spotify, music tagger part (step 5): playlists the GM approves for picking by vibe, each with the GM's labels
// ("this playlist is tavern, joyful"), and the songs with their tags (the GM's own tag beats a playlist label, which
// beats a genre found on the web). From Spotify only the song name, the artists and the playlist are kept, and no
// model ever sees them. "Music comes from" switches the picker (signals, the music card, "What fits?") to Spotify.
import { useState } from 'react';
import { ErrorBox, Empty, useAction } from '../../ui/index.tsx';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { when } from '../../lib/format.ts';

interface Tag { id: string; group: string; name: string; on: boolean }
interface Playlist { id: string; name: string; tags: string[]; songs: number; syncedAt: string | null; error: string | null; url: string }
interface View { source: 'library' | 'spotify'; connected: boolean; playlists: Playlist[]; songs: number }
interface SongTag { id: string; name: string; p: number; src: 'gm' | 'playlist' | 'web'; state: 'on' | 'maybe' | 'off' }
interface WebSource { source: string; genres: string[]; url: string | null }
interface Song { id: string; name: string; artists: string; playlists: string[]; url: string; tags: SongTag[]; web: { sources: WebSource[] } | null }
const TAP = { minHeight: 40, minWidth: 40 };
const SRC: Record<SongTag['src'], string> = { gm: 'You set this', playlist: 'From a playlist label', web: 'From genres on the web (only ever a maybe)' };

function TagPicker({ tags, value, onChange, disabled, label }: { tags: Tag[]; value: string[]; onChange: (v: string[]) => void; disabled: boolean; label: string }) {
  const names = new Map(tags.map((t) => [t.id, t.name]));
  return (
    <span className="row" style={{ gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
      {value.map((id) => (
        <span key={id} className="chip">{names.get(id) ?? id}
          <button type="button" className="btn small ghost" style={TAP} disabled={disabled} aria-label={`Remove ${names.get(id) ?? id} from ${label}`} onClick={() => onChange(value.filter((x) => x !== id))}>×</button>
        </span>
      ))}
      <select aria-label={`Add a label to ${label}`} value="" disabled={disabled} onChange={(e) => { if (e.target.value) onChange([...value, e.target.value]); }}>
        <option value="">+ label</option>
        {tags.filter((t) => t.on && !value.includes(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </span>
  );
}

function SongLine({ s, tags, busy, onTag }: { s: Song; tags: Tag[]; busy: boolean; onTag: (tagId: string, yes: boolean | null) => void }) {
  const shown = new Set(s.tags.map((t) => t.id));
  const genres = s.web?.sources.filter((x) => x.genres.length) ?? [];
  return (
    <div className="card" style={{ marginTop: 6, padding: '6px 10px' }}>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong>{s.name}</strong><span className="tiny muted">{s.artists}</span>
        <span style={{ flex: 1 }} />
        <a className="tiny" href={s.url} target="_blank" rel="noreferrer">Open in Spotify</a>
      </div>
      <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
        {s.tags.map((t) => (
          <span key={t.id} className="chip" title={`${SRC[t.src]}: ${Math.round(t.p * 100)}%`} style={t.state === 'on' ? { borderColor: 'var(--accent)' } : t.state === 'maybe' ? { borderStyle: 'dashed' } : { textDecoration: 'line-through', opacity: 0.7 }}>
            {t.src === 'gm' && '✓ '}{t.name}{t.state === 'maybe' ? ' ?' : ''}
            {t.src === 'gm'
              ? <button type="button" className="btn small ghost" style={TAP} disabled={busy} aria-label={`Undo your tag ${t.name}`} onClick={() => onTag(t.id, null)}>↺</button>
              : <>
                  <button type="button" className="btn small ghost" style={TAP} disabled={busy} aria-label={`Yes, ${t.name}`} onClick={() => onTag(t.id, true)}>✓</button>
                  <button type="button" className="btn small ghost" style={TAP} disabled={busy} aria-label={`No, not ${t.name}`} onClick={() => onTag(t.id, false)}>✗</button>
                </>}
          </span>
        ))}
        <select aria-label={`Tag ${s.name}`} value="" disabled={busy} onChange={(e) => { if (e.target.value) onTag(e.target.value, true); }}>
          <option value="">+ tag</option>
          {tags.filter((t) => t.on && !shown.has(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </div>
      {genres.length > 0 && (
        <div className="tiny muted" style={{ marginTop: 4 }}>
          {genres.map((g) => <span key={g.source} style={{ marginRight: 8 }}>{g.source === 'discogs' ? 'Discogs' : 'Wikidata'}: {g.genres.join(', ')}{g.url && <> (<a href={g.url} target="_blank" rel="noreferrer">{g.source === 'discogs' ? 'Data provided by Discogs.' : 'source'}</a>)</>}</span>)}
        </div>
      )}
    </div>
  );
}

export function SpotifyPlaylists() {
  const { w } = useWorld();
  const act = useAction();
  const sv = useLoad(() => w.call<View>('GET', '/vibetag/spotify'), [w]);
  const tv = useLoad(() => w.call<{ vocab: Tag[] }>('GET', '/vibetag/tags'), [w]);
  const [link, setLink] = useState('');
  const [newTags, setNewTags] = useState<string[]>([]);
  const [filter, setFilter] = useState({ q: '', playlist: '' });
  const [limit, setLimit] = useState(30);
  const qs = new URLSearchParams({ limit: String(limit), ...(filter.q ? { q: filter.q } : {}), ...(filter.playlist ? { playlist: filter.playlist } : {}) });
  const songs = useLoad(() => w.call<{ total: number; songs: Song[] }>('GET', `/vibetag/spotify/songs?${qs}`), [w, qs.toString()]);
  const v = sv.data;
  const tags = tv.data?.vocab ?? [];
  const go = (fn: () => Promise<unknown>) => act.run(async () => { await fn(); sv.reload(); songs.reload(); });
  // The tagger is a plugin: a world that turned it off has no such page.
  if (sv.error && /not found|404/i.test(String((sv.error as any)?.message ?? sv.error))) return null;
  return (
    <div className="card">
      <div className="card-head"><h3 style={{ margin: 0 }}>Playlists for music by mood</h3><span className="tiny muted">Approve playlists and label them; the picker then plays songs from them on your Spotify by their tags. Only song names, artists and playlists are kept, and no AI model sees them.</span></div>
      <ErrorBox error={sv.error ?? act.error} />
      {v && (
        <>
          <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong className="small">Music comes from</strong>
            {(['library', 'spotify'] as const).map((s) => (
              <button key={s} type="button" className={`btn small${v.source === s ? ' primary' : ''}`} style={TAP} aria-pressed={v.source === s} disabled={act.busy || (s === 'spotify' && !v.connected)} onClick={() => go(() => w.call('PUT', '/vibetag/spotify', { source: s }))}>{s === 'library' ? 'The music library' : 'Spotify'}</button>
            ))}
            {!v.connected && <span className="tiny muted">Connect Spotify above first.</span>}
          </div>
          <p className="tiny muted" style={{ margin: '6px 0' }}>With Spotify, fights starting or ending, towns and "What fits?" pick from these songs. Minerva's play_music still plays the music library.</p>
          {v.playlists.length === 0 && <Empty>No playlists approved yet.</Empty>}
          {v.playlists.map((p) => (
            <div key={p.id} className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 }}>
              <a href={p.url} target="_blank" rel="noreferrer"><strong>{p.name}</strong></a>
              <span className="tiny muted">{p.songs} songs{p.syncedAt ? `, read ${when(p.syncedAt)}` : ''}</span>
              <TagPicker tags={tags} value={p.tags} disabled={act.busy} label={p.name} onChange={(t) => go(() => w.call('PUT', `/vibetag/spotify/playlists/${p.id}`, { tags: t }))} />
              <button type="button" className="btn small ghost" style={TAP} disabled={act.busy || !v.connected} onClick={() => go(() => w.call('POST', `/vibetag/spotify/playlists/${p.id}/sync`, {}))}>Read again</button>
              <button type="button" className="btn small ghost" style={TAP} disabled={act.busy} aria-label={`Remove ${p.name}`} onClick={() => go(() => w.call('DELETE', `/vibetag/spotify/playlists/${p.id}`))}>Remove</button>
              {p.error && <span className="tiny" style={{ color: 'var(--danger, #c33)' }}>{p.error}</span>}
            </div>
          ))}
          <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 10 }}>
            <input placeholder="https://open.spotify.com/playlist/…" aria-label="Playlist link to approve" value={link} onChange={(e) => setLink(e.target.value)} style={{ minWidth: 240 }} />
            <TagPicker tags={tags} value={newTags} disabled={act.busy} label="the new playlist" onChange={setNewTags} />
            <button type="button" className="btn small primary" style={TAP} disabled={act.busy || !link.trim() || !v.connected} onClick={() => go(async () => { await w.call('POST', '/vibetag/spotify/playlists', { link, tags: newTags }); setLink(''); setNewTags([]); })}>Approve playlist</button>
          </div>
          {v.songs > 0 && (
            <>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 12 }}>
                <strong className="small">Songs</strong>
                <select aria-label="Only songs in this playlist" value={filter.playlist} onChange={(e) => setFilter({ ...filter, playlist: e.target.value })}>
                  <option value="">All playlists</option>
                  {v.playlists.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <input placeholder="Search songs" aria-label="Search songs" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
                <span className="tiny muted">{songs.data ? `${songs.data.total} songs` : ''}</span>
              </div>
              <ErrorBox error={songs.error} />
              {songs.data?.songs.map((s) => <SongLine key={s.id} s={s} tags={tags} busy={act.busy} onTag={(tagId, yes) => go(() => w.call('PUT', `/vibetag/spotify/songs/${s.id}/${tagId}`, { yes }))} />)}
              {songs.data && songs.data.total > songs.data.songs.length && <button type="button" className="btn small" style={{ marginTop: 8 }} onClick={() => setLimit(limit + 30)}>Show more</button>}
            </>
          )}
        </>
      )}
    </div>
  );
}
