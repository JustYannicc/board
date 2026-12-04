import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'
import '../inspector/style.css'

export const metadata: Metadata = { title: 'board', description: "Your team's board, in a page of your own." }

export const viewport: Viewport = { colorScheme: 'light dark' }

export default function RootLayout({ children }: { children: ReactNode }): ReactNode {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
