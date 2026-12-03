---
'@vercel/board': minor
---

On Vercel's board, the board can run a sync itself, with no deployment of yours. `vb sync alerts slack/vercel:#alerts` mirrors a Slack channel both ways through Vercel's Slack app, and is `pending` until someone in that channel accepts it with the `/vercel board sync accept <id>` command its reason gives. Anyone in the channel can stop it with `/vercel board sync stop <id>`. `vb syncs` lists them, each with its state and why it isn't running, and `vb sync remove <id>` stops one. A sync's request and its answer name the Slack app it goes through as a connector is named (`slack: { app: 'slack/vercel', … }`), so another app later is a new value there. The handle and the client have `createSync`, `syncs`, and `removeSync`, over `POST /syncs`, `GET /syncs`, and `POST /syncs/:id/remove`; a board that runs none, `local()` among them, answers 501 `no_managed_sync`.
