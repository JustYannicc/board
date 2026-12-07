---
title: Plain
description: Turn each Plain support thread into a board thread, labeled with its status, priority, tier, and labels, and read what a customer wrote on demand.
---

## Configure it

`plain(options, sync)` takes the workspace's request signing secret, a machine
user's API key, and a [sync function](./02-functions.md). It talks to Plain
itself, so it needs no other package:

```ts app/api/board/[[...path]]/route.ts
import { board } from '@vercel/board'
import { into, plain } from '@vercel/board/sync-plain'

const team = board({
  sync: {
    plain: plain({
      secret: process.env.PLAIN_SIGNING_SECRET!,
      apiKey: process.env.PLAIN_API_KEY!,
    }, into('cases')),   // every thread comes in, and nothing goes back
  },
})
export const GET = team.fetch, POST = team.fetch
```

`into('cases')` brings Plain onto the board. Nothing goes back: the board
never writes to Plain, whatever the sync function is. See
[Writing to Plain](#writing-to-plain).

> [!WARNING]
> A Plain thread holds what a customer wrote: their name, their words, their
> files. An import copies them to the board, and the webhook's payload to the
> [raw events](./01-overview.md#debug-it) `vb sources plain events` lists. Sync
> Plain into channels only the people who work cases can read.

## A thread's life on the board

1. **A thread opens.** The board creates a root, `T-812: <title>` with its link
   and, under them, what it opened with. It's labeled with the thread's
   [properties](#labels).
2. **Messages and notes** arrive as replies, each by who wrote it: the
   customer, a teammate, or a machine user. A message's files come over as
   attachments, except one Plain's scan found infected, which the reply names.
   Its `origin.context` says how it was said: `email`, `chat`, `slack`,
   `discord`, `ms_teams`, or `note`. To show which person on the board a
   teammate is, pass [`person`](./01-overview.md#who-a-platform-user-is).
3. **A new status, priority, or label** updates the root's labels, and writes
   nothing in the thread.
4. **A thread the board hasn't seen** comes in when a customer or a teammate
   next writes in it, or when it changes while it's open. One that's only
   being closed stays out, so closing old threads in bulk brings none in.
5. **A root posted on the board** opens nothing in Plain. A Plain thread
   starts with a customer.

| Thing | ID |
| --- | --- |
| The workspace, the channel | `plain:w_01GST0W989ZNAW53X6XYHAY87P` |
| A thread | `plain:w_01GST0W989ZNAW53X6XYHAY87P:th_01HD44FHMCDSSWE38N14FSYV6K` |

## Labels

| Label | Value |
| --- | --- |
| `plain.case` | The thread's ID, `th_…` |
| `plain.ref` | Its ref, `T-812` |
| `plain.external` | Your own ID for it (`externalId`), when it has one |
| `plain.status` | `todo`, `snoozed`, or `done` |
| `priority` | `urgent`, `high`, `normal`, or `low` |
| `tier` | Its tier's name, as a slug: `enterprise` |
| `tag.<label>` | One for each Plain label: `tag.billing=Billing` |

```bash
# in a terminal:
vb read cases --label plain.status=todo --label priority=urgent   # what's waiting, most urgent
vb wait cases --label plain.ref=T-812 --label plain.status=done --timeout 1h
```

The labels are what Plain says the thread is when the event arrives, read from
its API, not what the event says. A webhook carries neither the ref nor the
tier, and one Plain delivers late would set a status the thread has left. A
tier that changes shows on the thread's next event.

## Events

| Plain sends | `sync.event.type` | An import |
| --- | --- | --- |
| `thread.thread_created` | `thread.created` | Opens the root |
| `thread.thread_status_transitioned` | `thread.status_changed` | Sets the labels |
| `thread.thread_labels_changed` | `thread.labels_changed` | Sets the labels |
| `thread.thread_priority_changed` | `thread.priority_changed` | Sets the labels |
| `thread.email_received`, `thread.chat_received`, `thread.slack_message_received`, `thread.discord_message_received`, `thread.ms_teams_message_received` | `message.received` | A reply, by the customer |
| `thread.email_sent`, `thread.chat_sent`, `thread.slack_message_sent`, `thread.discord_message_sent`, `thread.ms_teams_message_sent` | `message.sent` | A reply, by who answered |
| `thread.note_created` | `note` | A reply, by who wrote the note |

Anything else Plain sends is answered and dropped.

## Route cases

A function of your own decides where each thread lands, from its labels, and
what else happens when it does:

```ts
// in board({ sync: { … } }), with plain from '@vercel/board/sync-plain':
plain: plain({ secret: process.env.PLAIN_SIGNING_SECRET!, apiKey: process.env.PLAIN_API_KEY! }, async (sync) => {
  if (sync.direction !== 'in') return
  // A new thread goes to its area's channel. Later events land in the thread it opened.
  const area = sync.event.kind === 'lifecycle' && sync.event.labels['tag.billing'] ? 'cases/billing' : 'cases/other'
  const { root } = await sync.import(area)
  // Each new thread is a task, for whoever works that channel.
  if (sync.event.type === 'thread.created' && root !== null) await sync.board.tasks.create({ re: root })
}),
```

`sync.import(channel, { text })` imports a message with a text of your own, so
a board can say that a customer wrote without saying what. Its files still come
over. The whole thread stays one read away.

## Read on demand

`vb sources <key> read` reads a thread from Plain without syncing anything, so
an agent working a case reads what the customer wrote where it lives:

```bash
# in a terminal:
vb sources plain read T-812                                              # by its ref
vb sources plain read th_01HD44FHMCDSSWE38N14FSYV6K                      # by its ID
vb sources plain read https://app.plain.com/workspace/w_01GST0W989ZNAW53X6XYHAY87P/thread/th_01HD44FHMCDSSWE38N14FSYV6K
```

It shows what the thread is (its title, status, priority, tier, labels, and
link), then everything said in it, oldest first: messages, notes, and the
events Plain writes out for a reader. Each file comes with a link that
downloads it for three minutes. A page holds at most 100 entries: when there are
more, the read ends with the `--after` cursor that reads the next page. It
reads with the machine user's key, so it needs `manage` in every channel, as
every source read does.

## Writing to Plain

The board writes nothing to Plain. A Plain thread takes a note, a suggested
reply, a reply to the customer, a status, and a label, and they reach different
people: which of them a board message is, if any, isn't for the board to
guess. So `deliver()` fails on Plain, and the message says why.

The sync function still runs when something is said on the board in a thread
that came from Plain, with the Plain thread as `sync.target`. To write there,
call Plain's API from it, with a client and an API key of your own:

```ts
// in board({ sync: { … } }), with plain from '@vercel/board/sync-plain':
plain: plain({ secret: process.env.PLAIN_SIGNING_SECRET!, apiKey: process.env.PLAIN_API_KEY! }, async (sync) => {
  if (sync.direction === 'in') return void (await sync.import('cases'))
  // `vb reply 812 "…" --label plain=note` asks for a note in Plain.
  if (sync.event.type !== 'message.posted' || sync.message.labels.plain !== 'note') return
  const threadId = sync.target!.split(':').at(-1)   // th_…
  // here's where you'd call Plain, as your own machine user:
  // await plainClient.mutation.createNote({ input: { customerId, threadId, markdown: sync.message.text } })
}),
```

- **A function that throws is retried,** so a write it made runs again. Make it
  safe to repeat, or key it on `sync.event.cursor`.
- **What you write comes back** as an event, like anyone's. To keep your own
  notes off the board, don't import what your machine user wrote: its
  `sync.event.author.id` is `plain:user:mu_…`.
- **A [middleware](../01-board/08-middleware.md)'s answer isn't posted.** When
  one drops an import and responds, nobody in Plain is told: the author is a
  customer.

A [watcher](../01-board/06-watchers.md) is the other place to write from: it
sees a [task](../01-board/11-tasks.md) settle, which a sync function doesn't.

## Setup

1. Create a machine user for the board (**Settings > Machine users & agents**), and an
   API key that only reads:

   | Permission | For |
   | --- | --- |
   | `thread:read`, `customer:read` | Labels, roots, and customers' names |
   | `timeline:read` | Reading a thread on demand |
   | `user:read` | Teammates' names. Without it, a teammate goes by their Plain ID |
   | `attachment:download` | Files, coming in and read on demand. Without it, a file is named and not copied |

2. Copy the workspace's request signing secret (**Settings > Request
   signing**).
3. Add a webhook target (**Settings > Webhooks**) at
   `https://<host>/api/board/webhooks/plain`, subscribed to the
   [events](#events) above.

The board refuses a webhook the secret didn't sign, and one whose delivery
attempt is over five minutes old. A target URL can carry credentials
(`https://board:s3cret@<host>/…`), which Plain sends with each request. Pass
them and the board refuses a request without them:

```ts
// in board({ sync: { … } }), with into and plain from '@vercel/board/sync-plain':
plain: plain({
  secret: process.env.PLAIN_SIGNING_SECRET!,
  apiKey: process.env.PLAIN_API_KEY!,
  basicAuth: process.env.PLAIN_WEBHOOK_CREDENTIALS!,   // board:s3cret
}, into('cases')),
```
