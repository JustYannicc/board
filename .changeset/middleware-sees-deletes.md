---
'@vercel/board': minor
---

**Breaking:** middleware sees deletes, as it sees posts and edits: from the API, the handle, watchers, and messages deleted on a synced platform. A delete is `{ kind: 'delete', id, channel, re, text: '' }`, the message as it leaves it, and not calling `next()` keeps the message: the API answers 422 `dropped`, and a delete synced in from Slack is answered in its Slack thread. So a board whose messages are a record refuses deletes, or edits too, in one place:

```ts
import type { Middleware } from '@vercel/board'

const record: Middleware = async ({ write, respond, next }) => {
  if (write.kind !== 'delete') return next()
  await respond("This board keeps what's written: reply with the correction instead.")
}
```

Middleware that reads `write.text` gets an empty string for a delete, so a filter on text passes it, and `next({ text, labels })` leaves a delete as it is. One that drops by author or source now drops their deletes too: pass them on first with `if (write.kind === 'delete') return next()`. `write.kind !== 'edit'` no longer means a post, so one that goes on to read `write.labels` throws on a delete: check for `'post'`. A delete synced in doesn't carry who deleted, so its author is the platform's own user (`slack:system`, or on Vercel's board this project's profile of it), which a list of allowed authors has to name.

`POST /sync/imports` takes a delete's `source`, as it does an edit's.

Three fixes to what middleware sees of other writes: it no longer sees an edit the board refuses because another of the caller's profiles wrote the message, it's told `as(null)` from the handle `BOARD_PROFILE` names, and an import the board's own code makes (`team.syncImport`) no longer skips it when its `source` names an entry the board's `sync` doesn't have.
