---
'@vercel/board': minor
---

The inspector's page ships as source, to start a UI of your own from: `node_modules/@vercel/board/inspector` holds its React components, its state, and its stylesheet, and imports board only as an app can (`@vercel/board`, `@vercel/board/access`, `@vercel/board/schemas`). Copy the folder, install what it imports, and render `<App team={team} />` on a handle of yours, such as `board({ team, fetch })` in a browser. `vb inspect` and `@vercel/board/inspect` serve the same files as before, built.
