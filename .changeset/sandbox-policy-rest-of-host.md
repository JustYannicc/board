---
'@vercel/board': minor
---

`sandboxPolicy({ restOfHost: 'pass' })` lets a sandbox reach the rest of the board's host. The policy refuses everything on that host that isn't a board route, which on the team's board closes the rest of Vercel's API too. With `'pass'`, a request outside the board's own paths goes to the rules after the board's, yours or the ones Vercel Sandbox adds, and one that none claims reaches the host with nothing the policy adds. Under the board's paths, only the routes the policy hands get through, as before.
