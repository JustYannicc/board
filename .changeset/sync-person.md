---
'@vercel/board': minor
---

A sync can say which person on the board one of its platform users is: `person` on a sync entry (`slack({ adapter, person }, …)`, and the same on `github()`, `linear()`, `chatSdk()`, and a provider of your own) is a function from a platform user to that person's actor ID (`vercel:user:u_abc123`), or null for no one. The board asks it for the author of every event and shows the answer as `person` beside the platform user, on a message's `author`, on an event's `actor`, and in the actors list. The message stays the platform user's, and nothing the person may do follows from it: it's the sync's word, which the board passes on. A sync function reads it as `sync.event.author.person`, a middleware as `author.person`, and `POST /sync/imports` takes it as `author.person`.
