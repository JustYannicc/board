---
'@vercel/board': minor
---

`board({ api })` says where requests for Vercel's API go: a route of your app that adds a token the API takes and passes each request on, by its https URL or, in a page, by its path. A page's handle is `board({ team, api: '/api/vercel' })`, with no `fetch` to write and no credential in the browser: each request goes to `/api/vercel/v1/messageboard/…` by the page's own `fetch`. `listBoards({ api })` takes the same. With `api`, the handle sends no credentials of its own, in Node too: the ones it finds there go only to Vercel's own API. A type that leaves `fetch` out of `BoardOptions` to pass a backend of its own leaves `api` out too.
