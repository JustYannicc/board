---
'@vercel/board': patch
---

A Slack message an app posts with no user of its own, as it answers a slash command or through an incoming webhook, came in from `unknown` unless it set a username. It now comes in under the app's name and picture: what the message says of the app, then Slack's record of the bot (`bots.info`, under the `users:read` scope the sync already uses for names), then its bot ID.
