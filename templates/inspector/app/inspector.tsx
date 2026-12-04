'use client'

import dynamic from 'next/dynamic'
import type { ReactNode } from 'react'

// The page reads the address bar and local storage, so it loads in the browser alone.
const InBrowser = dynamic(() => import('./in-browser.tsx'), { ssr: false })

export const Inspector = (props: { team: string; name?: string | undefined }): ReactNode => <InBrowser {...props} />
