# PapiFlix

PapiFlix is a Next.js catalog and player launcher for Vidking that now uses readable, editable slugs instead of a hardcoded page-local library.

## Architecture

```text
app/
   api/media/              HTTP endpoints for catalog and detail lookups
   watch/[slug]/           Canonical slug-based player route
content/
   media/                  Editable movie and TV catalog entries
components/
   media/                  Client-side page shells
lib/
   media/                  Catalog resolution and embed URL helpers
   slugs/                  Slug normalization and alias handling
infrastructure/
   README.md               Deployment and environment notes
```

## Local development

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env.local` and add `TMDB_API_TOKEN` or `TMDB_API_KEY` if you want live TMDB metadata lookup for numeric IDs.
3. Start the dev server with `npm run dev`.
4. Validate the project with `npm run validate`.

## Managing the catalog

- Update movies in `content/media/movies.ts`.
- Update series in `content/media/series.ts`.
- Keep canonical slugs in `slug` and preserve old URLs with `aliases`.
- Catalog-backed entries resolve to clean `/watch/<slug>` routes.
- Direct TMDB IDs still work when entered manually from the home page.

## API routes

- `GET /api/media` returns the full catalog.
- `GET /api/media?type=movie` filters by media type.
- `GET /api/media?q=the-boys` searches the slug index.
- `GET /api/media/<slug>` resolves a single entry by slug, alias, or TMDB ID.
- `GET /api/media/<tmdb-id>?type=tv` hydrates live TMDB metadata, including season and episode counts, when credentials are configured.

## Deployment

For editing the live `papiflix.vercel.app` site using Vercel's existing server environment:

1. Sign in with `vercel login` and link the existing project with `vercel link --project papiflix`.
2. Run `npm run dev:live`. It deploys once, then watches application source and deploys again after saves settle for three seconds. Changes saved during a build queue a subsequent deployment.
3. Refresh the live domain after Vercel reports that the deployment is ready. Each update requires a cloud build; this command publishes production changes for all visitors.

This workflow uses the environment settings already configured on Vercel and does not require downloading or creating local environment files. The Vercel CLI must be installed and authenticated. Use `npm run deploy:live` for a single deployment, or `npm run dev` for localhost hot reload, which still requires local server dependencies and configuration.

- Use the root `Dockerfile` for container-based deployment.
- Use `.github/workflows/validate.yml` as the validation gate in CI.
- See `infrastructure/README.md` for environment variables and deployment notes.

## Automated maintenance

| Workflow | Runs | Does |
| --- | --- | --- |
| `validate.yml` | Every PR and push to `main` | Tests, types, lint, production build and the page JavaScript budget |
| `claude-review.yml` | Every push to a PR | Reviews correctness, security and performance; fails on findings that must be fixed |
| `claude-autofix.yml` | When either check above fails on a PR | Claude pushes a fix to the PR branch, at most twice |
| `site-health.yml` | Every 3 hours; performance review on Mondays | Probes production, tracks problems in a `site-health` issue, and has Claude open a PR when the code is at fault |

Claude never merges. Setup, once:

1. Install the [Claude GitHub App](https://github.com/apps/claude) on this repository.
2. Add one repository secret: `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`, uses a Claude subscription) or `ANTHROPIC_API_KEY` (billed per use). Without it the Claude steps skip with a notice and everything else still runs.
3. Optionally set the `PRODUCTION_URL` repository variable; the default is `https://papiflix.vercel.app`.

The workflows take effect once they are on `main`. To run the probe by hand, use `node scripts/health-check.mjs [url]`.

## Database

The web app uses Couchbase Capella for user accounts, OAuth accounts, bookmarks, comments, and watch progress. Configure `COUCHBASE_CONNECTION_STRING`, `COUCHBASE_USERNAME`, `COUCHBASE_PASSWORD`, `COUCHBASE_BUCKET`, and `COUCHBASE_SCOPE` in the server environment. The `identity` collection holds shared users, OAuth accounts, sessions, and verification tokens. The `papiflix`, `papianime`, and `mangadex` collections hold each experience's bookmarks, comments, and watch history/progress. `papimanga` records are stored in `mangadex`.

To split a legacy `_default` collection, preview with `npm run db:split:couchbase`, then copy and verify with `npm run db:split:couchbase -- --apply`. The source collection remains intact. For a legacy Postgres import, keep `DATABASE_URL` available only to the migration utilities. Review the dry run with `npm run db:migrate:couchbase`, then copy records with `npm run db:migrate:couchbase -- --apply` and compare source and destination using `npm run db:verify:couchbase`. Set `COUCHBASE_MIGRATION_AUDIT_LOG` to choose the operation log destination; by default, the scripts append to `couchbase-migration-audit.log` in the repository. Query indexes are defined in `lib/db/couchbase-indexes.mjs`. The daily job below creates any that are missing; `npm run db:indexes:couchbase` does the same by hand.

### Staying awake

Couchbase turns a free cluster off after 72 hours without activity. `vercel.json` schedules `/api/cron/database` once a day (around 21:30 UTC, production only) to write, read and query the database, then create missing indexes. It needs `CRON_SECRET` in the production environment, which Vercel sends automatically. The job cannot wake a cluster that is already off; turn it on in Capella. Hosts other than Vercel need their own scheduler.

`vercel.json` also runs the server functions in Singapore (`sin1`), close to the database. The job logs its connect, write, read and query times as `Database keep-awake`; if the cluster moves, choose the region where `readMs` is lowest.

### Official availability

`/api/cron/availability` runs every six hours and records where each catalogue title can be streamed, rented or bought: movies and shows from TMDB's watch providers (data by JustWatch, which must stay credited on screen), anime from AniList's official streaming links. `/api/availability` answers for the visitor's country and checks titles the job has not reached. Titles with no official option in that country are hidden from browsing and search, but stay in a viewer's own history and lists. A failed check never hides a title. The job needs `TMDB_API_TOKEN` or `TMDB_API_KEY`, and `CRON_SECRET`.

### Live updates

Saves to watch history, My List, likes and trailers are published to a private per-account Ably channel (`ABLY_API_KEY`), so the account's other open tabs and devices update without a reload. Without the key, they refresh on focus and once a minute as before.

## Google sign-in

- The web app already exposes Google sign-in through Auth.js and the account modal.
- Production needs valid `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, and `AUTH_SECRET` values on the deployed environment.
- In Google Cloud Console, add the PapiFlix redirect URI as `https://<your-papiflix-domain>/api/auth/callback/google`.
- Do not leave `AUTH_URL` pointed at `localhost` or an old domain in production. If you set it explicitly, it should match the live PapiFlix origin.
