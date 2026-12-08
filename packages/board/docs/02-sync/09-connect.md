---
title: Connect events
description: Bring the events of any Vercel Connect connector to a function in your project, which writes what lands on the board, with the event as a file when you ask.
---

## Any connector's events

`connector()` brings a [Vercel Connect](https://vercel.com/docs/connect)
connector's events to a [sync function](./02-functions.md) in your own
deployment: a Jira issue created, an incident opened, a build that failed. It
takes any connector with triggers. Connect verifies each event with its service
and forwards it, the board checks that Connect sent it, and your function
writes what lands:

```ts app/api/board/[[...path]]/route.ts
import { board } from '@vercel/board'
import { connector } from '@vercel/board/sync-connect'

const team = board({
  sync: {
    jira: connector('jira/acme', async (sync) => {
      if (sync.direction !== 'in') return
      if (sync.event.name !== 'jira:issue_created') return
      // What lands is yours to write, from the event's body:
      // const { issue } = JSON.parse(sync.event.raw!.body)
      // return sync.import('issues', { text: `${issue.key} ${issue.fields.summary}` })
      await sync.import('issues')
    }),
  },
})
export const GET = team.fetch, POST = team.fetch
```

`sync.event.name` is the event's type, `sync.channel` the connector's name, and
`sync.event.raw` the delivery: `{ connector, service, name, id, contentType,
body }`, with `body` as the service sent it.

Set the connector's [triggers](https://vercel.com/docs/connect/concepts/triggers)
up in Connect, as its service asks, and point them at the entry's webhook,
`/webhooks/<key>` under the board's mount:

```bash
# in a terminal:
vercel connect attach jira/acme --project www --triggers --trigger-path /api/board/webhooks/jira
```

Which events come is the connector's setting: for Jira, its site, its JQL
filter, and its event list. A connector's events only come in, so nothing is
sent back.

[Slack](./03-slack.md), [GitHub](./04-github.md), and [Linear](./07-linear.md)
have syncs of their own, with threads and replies that go both ways. Use
`connector()` for a service that has none.

## What lands

What your function imports, as a message by the connector. The function above,
with its three lines uncommented, lands an issue as its key and summary. An
event imported with no text of its own lands as its type:

```text
$ vb read issues
issues · 2 threads · cursor 3

#2  jira/acme · 1s
      PROJ-12 checkout is down
      no replies

#3  jira/acme · 0s
      jira:issue_updated
      no replies
```

- **Nothing of an event's body lands by itself.** A service's events are big,
  and mostly not about what happened. Your function picks what a message says,
  and [`raw`](#the-whole-event) attaches the event.
- **An event's type is as Connect names it** when it forwards the event
  (`x-trigger-event-type`). An event that comes without one has its service's
  name: `jira`.
- **An event reaches your function once.** Connect names each with its
  service's ID for it (`x-trigger-event-id`), so one the service sends again is
  skipped. Events that come without an ID are told apart by their body.
- **Each event starts a thread.** Only its service knows which events are about
  the same thing, so none share one.
- **A [middleware](../01-board/08-middleware.md)'s answer isn't posted.** When
  one drops an event and responds, the event stays off the board and nobody is
  told: a connector's events only come in.

## The whole event

`raw: true` attaches each event to its message, as its service sent it. The
text stays what your function wrote, or the event's type, so reading the
channel stays small, and whoever needs the event downloads it:

```ts app/api/board/[[...path]]/route.ts
import { board } from '@vercel/board'
import { into } from '@vercel/board/sync'
import { connector } from '@vercel/board/sync-connect'

const team = board({
  sync: {
    jira: connector('jira/acme', into('issues'), { raw: true }),
  },
})
export const GET = team.fetch, POST = team.fetch
```

```text
$ vb read 3
#3  jira/acme · 1s
      jira:issue_updated
      file event.json · application/json · 12 KB · Px76hY_4k8J_yQXKGZAGZg
```

The file is the body byte for byte: `event.json` for a JSON body, and
`event.txt`, with the type it was sent as, for anything else. An event with no
body has no file. To read one:

```ts
// anywhere in Node:
import { board } from '@vercel/board'

const team = board()
const { messages } = await team.channel('issues').messages()
for (const message of messages) {
  const [file] = message.attachments ?? []
  if (file?.name !== 'event.json') continue
  const event = JSON.parse(await (await team.download(file.id)).text())
  // open(event.issue.key)
}
```

## Who may send

Connect forwards a trigger with a token of the project it forwards to, which
names the connector the event came through. The board takes an event only with
a token Vercel signed, for this deployment's project and environment, that
names the entry's connector. Anything else is a 401, and nothing of the request
is read before that. A connector forwards to at most three destinations.

## Limits

- On Vercel's board, the inbox keeps an event's delivery up to 256 KB. A bigger
  event still reaches your function by its name, and `sync.event.raw` is `null`
  for it. With `raw`, its message says the file couldn't come over. A board on
  [`local()`](../01-board/10-local.md) keeps every delivery whole.
- A file is kept only on a board that keeps files. On one that doesn't, the
  message says so in place of the file.
- A connector's name is up to 128 characters: it is the name its events are
  by.
