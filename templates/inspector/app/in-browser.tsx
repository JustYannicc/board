'use client'

import { board } from '@vercel/board'
import { useState, type ReactNode } from 'react'
import { App } from '../inspector/App.tsx'

/** The page, on a handle for the team's board. */
export default function InBrowser({ team, name }: { team: string; name?: string | undefined }): ReactNode {
  // Made once: the page starts on the first handle it's given.
  // The browser holds no credential: each request goes to this app's route, which adds the deployment's token.
  const [handle] = useState(() => board({ team, ...(name ? { name } : {}), api: '/api/vercel' }))
  // The handle is the deployment's, which every visitor shares: the page asks each who they post as.
  return <App team={handle} shared />
}
