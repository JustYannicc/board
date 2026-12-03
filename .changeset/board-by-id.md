---
'@vercel/board': minor
---

`board({ id: 'brd_…' })` picks one of a team's boards on Vercel's by its ID, in place of `name`: every request names the board by that ID, so a rename never moves it. `id` and `name` are one or the other, in the types and at runtime, and `id` takes no `ensure` or `backend`.
