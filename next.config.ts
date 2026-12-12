import type { NextConfig } from 'next'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Block production deploys that would ship without analytics. Local dev and
// Preview builds are unaffected (VERCEL_ENV is unset locally, 'preview' on previews).
if (process.env.VERCEL_ENV === 'production' && !process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN) {
  throw new Error(
    'NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN is not set for this Production build. ' +
      'Add it in Vercel → Settings → Environment Variables (Production), then redeploy.'
  )
}

// One flyer = one version: a short hash of the PDF's bytes. Used to bust browser
// caches on the download link and reported as `version` on flyer_download events.
const flyerVersion = createHash('sha256')
  .update(readFileSync(join(process.cwd(), 'public/latest-flyer/PDXmaximaLIST.pdf')))
  .digest('hex')
  .slice(0, 8)

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_FLYER_VERSION: flyerVersion,
  },
  async rewrites() {
    return [
      {
        source: "/ingest/static/:path*",
        destination: "https://us-assets.i.posthog.com/static/:path*",
      },
      {
        source: "/ingest/array/:path*",
        destination: "https://us-assets.i.posthog.com/array/:path*",
      },
      {
        source: "/ingest/:path*",
        destination: "https://us.i.posthog.com/:path*",
      },
    ]
  },
  skipTrailingSlashRedirect: true,
  devIndicators: false,
}

export default nextConfig
