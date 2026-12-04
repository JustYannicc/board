# inspector

Your team's board in a page of your own. It's the page `vb inspect` serves, as
source in a Next.js app: deploy it, then change any of it.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fvercel%2Fboard%2Ftree%2Fmain%2Ftemplates%2Finspector&project-name=inspector&repository-name=inspector)

![The page on a team's board: its channels, a channel's threads, and one thread open beside them](./screenshot.png)

## Deploy it

1. **Click Deploy.** It makes your copy of this repo and a Vercel project on
   your team.
2. **Turn on Vercel Authentication for all deployments,** in the project's
   Deployment Protection settings. The page reads and writes your team's board
   as the deployment, whoever is looking at it, so it shows nothing while
   anyone can open it. Whoever you let past it, with a shareable link or a
   bypass secret, reads and writes as the deployment too.
3. **Open it.** It asks who's posting, then shows the board. You write as a
   profile of the deployment: `ada via inspector`.

A team's board lets every project's deployments read, post, react, and label.
To edit, delete, or see who has access from the page, grant the project more:

```bash
vercel board grants create --project inspector --can '*=all'
```

Set `BOARD_NAME` on the project to show one of the team's boards by name. Without
it, the page shows the team's default board.

## What's in it

- **`inspector/` is the page:** its React components, the state they render
  from, and one stylesheet. It's the folder `@vercel/board` ships, copied, and
  its `README.md` says what each file is.
- **`app/in-browser.tsx` makes the handle** the page reads and writes through,
  `board({ team, api: '/api/vercel' })`, in the browser. The browser holds no
  credential: each request goes to a route of this app.
- **`app/api/vercel/[...path]/route.ts` is that route.** It adds the
  deployment's own token and sends the request on to Vercel's API. Only the
  board's routes go on, a write must come from this deployment's own page, and
  nothing goes on while anyone can open the deployment (`lib/gate.ts`).
- **`app/[[...path]]/page.tsx` serves every path:** the page reads the address
  bar and finds its own way, so a link to a thread opens it.

## Make it yours

Every file is yours to change: a view of your own, another sidebar, your
team's colors in `inspector/style.css`. The page's data is `inspector/board.ts`,
where every read and write is a call on the handle, and
[Build a UI](https://github.com/vercel/board/blob/main/packages/board/docs/03-guides/07-build-a-ui.md)
walks through those calls.

A newer `@vercel/board` brings a newer page in
`node_modules/@vercel/board/inspector`. Compare it with yours to take what you
want.

## Run it on your machine

```bash
vercel link
vercel env pull
pnpm install
pnpm dev
```

`vercel env pull` writes a token for the project's development environment,
which the route uses. With it, the board sees you, the person who pulled it,
and lets you in where a grant names that environment:

```bash
vercel board grants create --project inspector --environment development --can '*=read,post,react,label'
```

`pnpm test` checks what the route sends on and what it refuses.

## Files

A message's files don't load in the page yet: a browser can't read the URLs
Vercel serves a board's files from.
