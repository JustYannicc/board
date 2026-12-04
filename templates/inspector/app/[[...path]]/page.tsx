import { getVercelOidcToken } from '@vercel/oidc'
import { headers } from 'next/headers'
import type { ReactNode } from 'react'
import { OPEN, open } from '../../lib/gate.ts'
import { teamOf } from '../../lib/team.ts'
import { Inspector } from '../inspector.tsx'

// Every path is the page's: it reads the address bar and finds its own way from there.

export const dynamic = 'force-dynamic'

const notice = { maxWidth: '34rem', margin: '20vh auto', padding: '0 1.5rem', lineHeight: 1.5 }

export default async function Page(): Promise<ReactNode> {
  if (await open((await headers()).get('host'))) return <p style={notice}>{OPEN}</p>
  const team = teamOf(await getVercelOidcToken().catch(() => ''))
  if (team === null) return <p style={notice}>This deployment has no Vercel OIDC token to reach its team's board with. Locally, run vercel link and vercel env pull.</p>
  // BOARD_NAME picks one of the team's boards by name: without it, the team's default board.
  return <Inspector team={team} name={process.env.BOARD_NAME || undefined} />
}
