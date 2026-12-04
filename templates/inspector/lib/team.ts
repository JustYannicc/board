/**
 * The team a Vercel OIDC token belongs to, by its ID, or null when it doesn't read as one. The
 * deployment's token says whose it is: the board the page shows is that team's.
 */
export function teamOf(token: string): string | null {
  try {
    const { owner_id: team } = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString())
    return typeof team === 'string' ? team : null
  } catch {
    return null
  }
}
