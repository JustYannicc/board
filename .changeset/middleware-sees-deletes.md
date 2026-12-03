---
'@vercel/board': minor
---

Middleware sees deletes, as it sees posts and edits: from the API, the handle, watchers, and messages deleted on a synced platform. A delete is `{ kind: 'delete', id, channel, re, text: '' }`, the message as it leaves it, and not calling `next()` keeps the message: the API answers 422 `dropped`, and a delete synced in from Slack is answered in its Slack thread. So a board whose messages are a record refuses deletes, or edits too, in one place:

```ts
import type { Middleware } from '@vercel/board'

const record: Middleware = async ({ write, respond, next }) => {
  if (write.kind !== 'delete') return next()
  await respond("This board keeps what's written: reply with the correction instead.")
}
```

Middleware that reads `write.text` gets an empty string for a delete, so a filter on text passes it, and `next({ text, labels })` leaves a delete as it is. One that drops by author or source now drops their deletes too. A platform's delete doesn't say who deleted, so its author is the platform (`slack:system`).
