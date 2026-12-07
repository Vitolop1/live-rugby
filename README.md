# live-rugby

A small rugby live-score collector. Each pass:

1. reads the matches that are about to start, in play or just finished from a database;
2. asks several sources for their current reading;
3. applies the rules below and stores only what they allow.

| Source | Role |
|---|---|
| Flashscore | primary |
| Sofascore | fallback |
| World Rugby | official (international fixtures) |

## Rules

- **Live:** any working source may update a live score. If sources disagree, the official one wins; otherwise the one with the more advanced clock; otherwise nothing is published.
- **Final:** published when an official source says so, when two different sources report the same final score, or when a single source has reported the same final for 10 minutes with no other source contradicting it. A disagreement publishes nothing until the sources agree.
- A finished match never goes back to live. A "not started" reading never overwrites a live match.
- Nothing is invented: no score, minute or status that no source reported. Minutes are never computed from the clock.

The rules live in [`src/reconcile.ts`](src/reconcile.ts) and are covered by `npm test`.

## Running

The `collect` workflow is started on demand (`workflow_dispatch`). It needs two repository
secrets: `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Locally:

```sh
npm ci
DRY_RUN=1 SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm run collect
```

`DRY_RUN=1` reads everything and prints the decisions without writing.
