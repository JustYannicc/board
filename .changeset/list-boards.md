---
'@vercel/board': minor
---

`listBoards({ team })` lists the team's boards your credentials may use in Vercel's API, every page of them, with the ID of its default board: what `vb list` lists, for code that picks a board at runtime and opens it with `board({ name, ensure: false })`. In Node it finds credentials and the team as `board()` does; elsewhere, pass `team` and a `fetch`.
