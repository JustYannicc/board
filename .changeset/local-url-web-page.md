---
'@vercel/board': patch
---

`--url http://127.0.0.1:4100`, the inspector's address beside `vb serve`, now says it answered with a web page and to use `http://127.0.0.1:4100/api/board`, where it said the URL was behind Vercel Deployment Protection. A board's URL at the root of a server on this machine no longer asks Vercel for a project it could never find.
