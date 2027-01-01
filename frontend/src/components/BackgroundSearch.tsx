import { useState } from 'react'
import { ExternalLink, Globe, Loader2, Search, Sparkles } from 'lucide-react'
import { generateBackground, loadBackgroundFromUrl } from '../actions'
import { type SearchResult, searchBackgrounds } from '../lib/api'
import { useEditor } from '../store'

const QUICK = [
  'beach sunset', 'city street', 'office interior', 'mountains', 'forest path', 'modern living room',
  'studio backdrop', 'night city lights', 'cafe', 'snow landscape', 'wedding venue', 'desert',
]

/** Opens Google Images for the query (large pictures only) in a new tab. */
function googleImagesUrl(q: string): string {
  return `https://www.google.com/search?${new URLSearchParams({ q, tbm: 'isch', tbs: 'isz:l' })}`
}

function shortLicense(l: string): string {
  return l.replace(/^CC /, '').replace(/ License$/, '')
}

export function BackgroundSearch() {
  const health = useEditor((s) => s.health)
  const [q, setQ] = useState('')
  const [chosenProvider, setProvider] = useState('')
  const [orientation, setOrientation] = useState('any')
  const [license, setLicense] = useState('any')
  const [results, setResults] = useState<SearchResult[]>([])
  const [broken, setBroken] = useState<Set<string>>(new Set())
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [lastQuery, setLastQuery] = useState('')
  const [queryUsed, setQueryUsed] = useState<string | null>(null)

  const provider = chosenProvider || health?.default_provider || 'all'

  if (!health) {
    return (
      <p className="muted">
        Online search needs the backend. Start it with <code>start.bat</code> and this panel activates automatically.
        Meanwhile you can drag a picture from any web page onto the canvas, or copy it and press Ctrl+V.
      </p>
    )
  }

  const run = async (query: string, p = 1) => {
    if (!query.trim()) return
    setLoading(true)
    setError(null)
    setNotice(null)
    try {
      const res = await searchBackgrounds(query, provider, p, orientation, license)
      setResults(p === 1 ? res.results : [...results, ...res.results])
      if (p === 1) setBroken(new Set())
      setHasMore(res.has_more)
      setPage(p)
      setLastQuery(query)
      setQueryUsed(res.query_used && res.query_used.toLowerCase() !== query.trim().toLowerCase() ? res.query_used : null)
      if (res.warnings?.length) setNotice(res.warnings[0])
      if (p === 1 && res.results.length === 0) setError('No results here. Try other words, or search Google Images below.')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  const pick = (r: SearchResult) =>
    loadBackgroundFromUrl(
      r.full,
      { provider: r.source || r.provider, author: r.author, authorUrl: r.author_url, sourceUrl: r.source_url, license: r.license },
      r.track_url,
    )

  const key = (r: SearchResult) => `${r.provider}-${r.id}`
  const visible = results.filter((r) => !broken.has(key(r)))
  const webQuery = (q || lastQuery).trim()

  return (
    <div className="bg-search">
      <form
        className="search-row"
        onSubmit={(e) => {
          e.preventDefault()
          run(q)
        }}
      >
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Describe the place, e.g. Minar e Pakistan at sunset"
        />
        <button className="btn primary icon" type="submit" disabled={loading} title="Search">
          {loading ? <Loader2 size={15} className="spin" /> : <Search size={15} />}
        </button>
      </form>
      <div className="search-opts">
        <select value={provider} onChange={(e) => setProvider(e.target.value)} title="Photo library">
          {/* libraries that need a key the owner has not added are simply not offered */}
          {health.providers
            .filter((p) => p.enabled)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
        </select>
        <select value={orientation} onChange={(e) => setOrientation(e.target.value)} title="Orientation">
          <option value="any">Any shape</option>
          <option value="landscape">Landscape</option>
          <option value="portrait">Portrait</option>
          <option value="square">Square</option>
        </select>
      </div>
      <select value={license} onChange={(e) => setLicense(e.target.value)} title="Licence filter">
        <option value="any">Any licence (personal use)</option>
        <option value="reusable">Free for commercial use & editing</option>
      </select>
      <div className="chips">
        {QUICK.map((c) => (
          <button
            key={c}
            className="chip"
            onClick={() => {
              setQ(c)
              run(c)
            }}
          >
            {c}
          </button>
        ))}
      </div>
      {(health.ai?.enabled || health.free_ai?.available) && (
        <button
          className="btn full"
          disabled={!webQuery}
          title="Creates a brand-new photo of this place with AI. For a real landmark, pick a real photo instead: AI only draws something similar."
          onClick={() =>
            generateBackground(webQuery, orientation === 'portrait' ? '2:3' : orientation === 'square' ? '1:1' : '3:2')
          }
        >
          <Sparkles size={14} /> Generate “{webQuery || '...'}” with AI
        </button>
      )}
      {queryUsed && <p className="query-used">Showing photos for: <b>{queryUsed}</b></p>}
      {error && <p className="error-text">{error}</p>}
      {notice && !error && <p className="muted small">Some libraries did not answer: {notice}</p>}
      <div className="results">
        {visible.map((r) => (
          <button key={key(r)} className="result" onClick={() => pick(r)} title={`${r.title || 'Untitled'}\n${r.author ? `by ${r.author}` : ''}`}>
            <img
              src={r.thumb}
              alt={r.title}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setBroken((b) => new Set(b).add(key(r)))}
            />
            <span className="result-badges">
              {r.source && <span>{r.source}</span>}
              {Math.max(r.width, r.height) >= 1920 && <span className="hd">HD</span>}
            </span>
            <span className="result-meta">
              {r.width > 0 && `${r.width}x${r.height}`} · {shortLicense(r.license)}
              <a
                href={r.source_url}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                title="Open source page"
              >
                <ExternalLink size={11} />
              </a>
            </span>
          </button>
        ))}
      </div>
      {hasMore && (
        <button className="btn full" disabled={loading} onClick={() => run(lastQuery, page + 1)}>
          {loading ? 'Loading...' : 'Load more'}
        </button>
      )}

      <div className="web-search">
        <a
          className={`btn full ${webQuery ? '' : 'disabled'}`}
          href={webQuery ? googleImagesUrl(webQuery) : undefined}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => {
            if (!webQuery) e.preventDefault()
          }}
        >
          <Globe size={14} /> Search “{webQuery || '...'}” on Google Images
        </a>
        <p className="muted small">
          Found a better picture on the web? Open it, then <b>drag it onto the canvas</b>, or right-click it →
          <b> Copy image</b> and press <kbd>Ctrl</kbd>+<kbd>V</kbd> here. No need to save it first. Check that you
          may use it.
        </p>
      </div>
    </div>
  )
}
