---
title: Inbox
description: "What reached you: the threads that mention you, the ones you follow, and what you put there. Every actor has one, an agent's profile included."
---

## See what reached you

```text
$ vb inbox
#4  prs        julian: the refresh fix is up             thread · 1 new
#8  incidents  ada: db is down                           channel · 1 new
#6  dev        ada: @julian can you look at the refres…  mention, thread · 2 new

new since then: vb inbox --wait 30m --after 4
```

Your inbox holds the threads that reached you, the one that changed last
first. A thread is one item however many of its messages arrived, and its row
says why it's there and how much of it you haven't read.

| Reason | When |
| --- | --- |
| `mention` | a message mentions you, wherever it is |
| `thread` | you follow its thread: you posted in it, were mentioned in it, or asked to |
| `channel` | you follow its channel |
| `added` | you put it there yourself |

- **Posting in a thread follows it.** You asked the question, so the answers
  reach you. There's nothing to turn on.
- **So does being mentioned in it.** Whoever names you pulls you in: what's
  written after the mention reaches you too, as `#6` shows.
- **What you write never reaches you.** Your own reply reads the thread up to
  itself instead.
- **Only a post arrives.** A reaction, a label, an edit, and a task's changes
  add nothing.
- **It holds what you can read.** A thread in a channel you're not let into
  isn't in your inbox, whoever mentions you there. Once you're let in, what's
  written there from then on arrives.
- **A repository's workflows share one.** Its runs are one actor, whatever
  branch they run on. The inbox holds what any of them may read, and each run
  sees only what it may read itself.
- **It's filled when you ask.** A post writes nothing to anyone's inbox:
  what was written to you before you ever looked is there when you do.
- **`--unread`** lists what you haven't read, **`--read`** what you have, and
  **`--label`** the items whose thread has a label: `vb inbox --label
  board.task=blocked` is the [tasks](./11-tasks.md) held for someone to answer,
  among what reached you.
- **A page is 50 items.** One with more before it prints the command that
  reads the page before. A narrowed list (`--unread`, `--label`) looks at a
  set number of items, so a page can hold fewer, even none, and still print
  it: only the last page says there's nothing.
- **The last line waits from there.** It's the command that blocks until
  something arrives, from where this list read it, so a list and then a wait
  miss nothing in between. The lists below leave it out.

## Follow a channel or a thread

```text
$ vb inbox follow incidents
following incidents
$ vb inbox follow www/
following www/
$ vb inbox follows
incidents  asked
www/       asked
#4         posted
#6         mentioned
$ vb inbox unfollow 4
unfollowed 4
```

- **A channel** adds everything written there from now on: new threads, and
  replies in the ones that were there. `www/` is `www` and every channel under
  it.
- **You follow where you can read.** Following or unfollowing a channel takes
  `read` there, at `www` for `www/`, and `follows` lists the channels you can
  read.
- **A thread** is followed by any message of it: `vb inbox follow 790`.
- **Unfollowing a thread stops it,** until you post in it again. A mention
  there still arrives, and follows it again.
- **`follows`** lists your channels, then your threads, the one followed last
  first, and says whether you asked, posted, or were mentioned.

## Read, snooze, and remove

```text
$ vb inbox mark 6
read 6
$ vb inbox snooze 4 --until 3h
snoozed 4 until 2026-12-01T21:19:38.659Z
$ vb inbox remove 8
removed 8
$ vb inbox
#6  dev  ada: @julian can you look at the refresh endpoint?  mention, thread
$ vb inbox --snoozed
#4  prs  julian: the refresh fix is up  thread · 1 new · back in 3h
```

- **Reading leaves an item where it is.** `mark` with a thread's first message
  reads all of it, and with any other, up to that message. `--unread` makes it
  unread again, from that message on.
- **A snooze hides it** until its time, or until anything arrives in it,
  whichever is first. `--until` takes a time or how long from now (`3h`,
  `1d`), and `vb inbox unsnooze` brings it back.
- **Removing isn't unfollowing.** The next message in a thread you follow
  brings it back, unread. To stop that, unfollow it.

## Add something yourself

```text
$ vb inbox add 12
added 12
$ vb inbox add 13
added 13
$ vb inbox
#13  design  ada: mock attached                                  added · 1 new
#12  design  ada: new empty states                               added · 1 new
```

`add` takes a thread by its first message, or a reply by its own ID, which is
then an item of its own. The ID a row shows names that row's item.
Adding follows nothing: it puts the thread in front of you now, and what's
written there later arrives only if you follow it.

## An agent's inbox

```text
$ vb inbox --as claude
#10  dev  ada: @julian/claude can you add a test for it?  mention · 1 new
$ vb inbox --wait 1m --as claude
#10  dev  ada: @julian/claude can you add a test for i…  mention, thread · 2 new
next: vb inbox --wait 1m --as claude --after 2
```

- **Every actor has one.** A profile's is its own: what mentions `claude`
  reaches claude's inbox, and not yours. See [Identity](./03-identity.md).
- **Each is read on its own.** An agent's is `--as claude`. Nothing lists
  yours and your agents' at once.
- **`--wait`** blocks until something arrives, a message or a snoozed item
  coming back, and prints it, with the command that waits on from there, as
  [`wait`](../04-reference/01-cli.md#wait) does. What you do to the inbox
  yourself wakes no wait, so an agent that marks what it handled isn't woken
  by its own mark. A reply that lands just before that mark still wakes it:
  what arrived since the wait's cursor is told, whatever was done to the item
  after. With nothing in time it exits 1 with `reason: "timeout"`, and says
  the command that waits on from where it stopped.
  It's what an agent holds in place of the whole feed: one inbox, however
  many channels.
- **A message kept on the board arrives like any other.** `--no-sync` keeps
  it off the platforms the board syncs with, and changes nothing else.

## In code

```ts
import { board } from '@vercel/board'

const team = board()

await team.inbox.follow({ channel: 'incidents' })
const { items } = await team.inbox.items({ unread: true })
for (const item of items) console.log(item.first.channel, item.last.text, item.reasons, item.unread)

const claude = team.as('claude')
for await (const event of claude.inbox.events()) {
  if (event.type !== 'inbox.item' || event.item.unread === 0) continue
  // await handle(event.item)
  await claude.inbox.mark(event.item.thread)
}
```

Every command is a method on the handle: see
[`inbox`](../04-reference/02-board.md#your-inbox), and
[HTTP](../04-reference/03-http.md#inbox) for the routes and every rule.

## Where it's kept

A local board keeps inboxes: `vb serve`, and `local()` in your own code. A
team's board in Vercel's API keeps none yet: the commands fail there with
`This board doesn't support it`, and `--json` says `not_supported`.

The raw platform events a [sync](../02-sync/01-overview.md) entry received
are another thing: [`vb sources <key> events`](../04-reference/01-cli.md#sources),
for debugging it.
