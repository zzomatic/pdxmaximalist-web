import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server'

// Counts every flyer PDF download server-side, whatever the source (site button,
// email link, QR code, a pasted URL). Email links run no JavaScript, so this is the
// only place those downloads can be seen. The file response is never delayed:
// the PostHog call runs in the background via waitUntil.

const POSTHOG_TOKEN = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN
// Server-only override, used to point local tests at a mock capture server.
const CAPTURE_HOST = process.env.POSTHOG_CAPTURE_HOST || 'https://us.i.posthog.com'
const FLYER_VERSION = process.env.NEXT_PUBLIC_FLYER_VERSION || 'unknown'

const SOURCES = new Set(['site', 'email', 'qr'])
// Campaign labels like 2026-12-11 or dec-week-2. Anything else (e.g. an email address) is dropped.
const CAMPAIGN_RE = /^[A-Za-z0-9._-]{1,64}$/
// Known crawlers, link-preview fetchers, email link scanners and HTTP libraries.
// Some scanners send a normal browser UA and can't be detected this way.
const BOT_UA_RE =
  /bot|crawl|spider|slurp|preview|scanner|facebookexternalhit|whatsapp|slack-imgproxy|embedly|microsoft office|safelinks|proofpoint|mimecast|barracuda|headless|phantom|lighthouse|curl|wget|python|go-http-client|node-fetch|undici|axios|okhttp|java\/|libwww|httpclient/i

export function proxy(request: NextRequest, event: NextFetchEvent) {
  if (shouldCount(request)) {
    event.waitUntil(captureDownload(request))
  }
  return NextResponse.next()
}

// The proxy only runs for PDFs directly under /latest-flyer/. Every other request
// on the site skips it entirely (the matcher is compiled into the build manifest).
export const config = {
  matcher: '/latest-flyer/:file([^/]+\\.pdf)',
}

function shouldCount(request: NextRequest): boolean {
  if (!POSTHOG_TOKEN) return false
  if (request.method !== 'GET') return false // skips HEAD, OPTIONS, etc.
  // Chrome's PDF viewer fetches in chunks. Count the request that starts at byte 0
  // (or has no Range at all); skip the follow-up chunks.
  const range = request.headers.get('range')
  if (range && !/^bytes=\s*0-/i.test(range)) return false
  return true
}

async function captureDownload(request: NextRequest): Promise<void> {
  try {
    const params = request.nextUrl.searchParams
    const src = params.get('src')
    const campaign = params.get('c')
    const userAgent = request.headers.get('user-agent') ?? ''
    const visitor = readPostHogCookie(request)
    const ip = clientIp(request)

    const properties: Record<string, unknown> = {
      source: src === null ? 'direct' : SOURCES.has(src) ? src : 'other',
      file: request.nextUrl.pathname.split('/').pop(),
      version: FLYER_VERSION,
      vercel_env: process.env.VERCEL_ENV ?? 'local',
      referrer: stripQuery(request.headers.get('referer')),
      user_agent: userAgent,
      is_bot: userAgent === '' || BOT_UA_RE.test(userAgent),
      $lib: 'pdxmaximalist-proxy',
      // Only identified visitors get person profiles (matches posthog-js
      // person_profiles: 'identified_only'). Anonymous downloads never create one.
      $process_person_profile: visitor?.identified === true,
    }
    // Geolocate the visitor, not Vercel's server (which is what PostHog would see).
    // No visitor IP (e.g. local dev): skip GeoIP rather than locate the server.
    if (ip) properties.$ip = ip
    else properties.$geoip_disable = true
    if (campaign && CAMPAIGN_RE.test(campaign)) properties.campaign = campaign
    if (visitor?.sessionId) properties.$session_id = visitor.sessionId

    const res = await fetch(`${CAPTURE_HOST}/i/v0/e/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: POSTHOG_TOKEN,
        event: 'flyer_download',
        distinct_id: visitor?.distinctId ?? crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        properties,
      }),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) console.error(`flyer_download capture failed: HTTP ${res.status}`)
  } catch (err) {
    console.error('flyer_download capture failed:', err)
  }
}

type Visitor = { distinctId: string; sessionId?: string; identified: boolean }

// posthog-js stores its state in a cookie named ph_<token>_posthog (URL-encoded JSON).
function readPostHogCookie(request: NextRequest): Visitor | null {
  const raw = request.cookies.get(`ph_${POSTHOG_TOKEN}_posthog`)?.value
  if (!raw) return null
  try {
    const data = JSON.parse(decodeURIComponent(raw))
    if (typeof data?.distinct_id !== 'string' || data.distinct_id === '') return null
    // $sesid is [lastActivityTimestamp, sessionId, sessionStartTimestamp]
    const sessionId = Array.isArray(data.$sesid) && typeof data.$sesid[1] === 'string' ? data.$sesid[1] : undefined
    return { distinctId: data.distinct_id, sessionId, identified: data.$user_state === 'identified' }
  } catch {
    return null
  }
}

// On Vercel, x-real-ip and x-forwarded-for are set by the platform (client-sent values
// are overwritten), so they can't be spoofed. First address = the original client.
function clientIp(request: NextRequest): string | undefined {
  const ip =
    request.headers.get('x-real-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return ip || undefined
}

// Keep origin + path only; query strings on referrers can carry personal data.
function stripQuery(referrer: string | null): string | null {
  if (!referrer) return null
  try {
    const u = new URL(referrer)
    return `${u.origin}${u.pathname}`
  } catch {
    return null
  }
}
