# Cloudflare Worker — man-lot-dashboard

Live at https://man-lot-dashboard.manishx112.workers.dev

- `src/index.js` — every 10 min (10:30 AM–7 PM IST) pulls the Apps Script sheet into KV; serves `/api/meta`, `/api/data`, `/api/sync-now`.
- `public/index.html` — the dashboard page. It is the root `index.html` with one difference: it reads `/api/meta` + `/api/data` from this Worker instead of calling Apps Script directly. **A UI change to the root `index.html` must be made here too.**
- `public/stage-output.js` is not stored here; `npm run deploy:worker` copies it from the root before deploying.

Deploy from the repo root:

```
npx wrangler login        # once
npm run deploy:worker
```

`SYNC_TOKEN` is a Worker secret (`cd worker && npx wrangler secret put SYNC_TOKEN`); deploys keep it.
