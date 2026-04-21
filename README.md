# ProjectsManager

Local GitHub portfolio dashboard focused on Projects, pull requests, blockers, and stale work.

## What It Does

- Loads GitHub Projects v2 from the authenticated user account.
- Loads accessible GitHub Projects v2 from organizations the authenticated user belongs to.
- Maps open pull requests to projects by repository.
- Highlights urgency per project:
  - `Immediate`
  - `Review`
  - `Low Priority`
  - `Closed`
- Filters the dashboard to projects with activity in the last 100 days.
- Uses fast cached responses with background refresh so the UI stays responsive.

## Runtime Model

This project does **not** store GitHub credentials in the repository.

Authentication is delegated to the locally installed GitHub CLI:

- `gh auth login`
- local keychain / credential store managed by `gh`

The server shells out to `gh api graphql` at runtime. No token is committed to the codebase.

## Requirements

- Node.js 20+
- GitHub CLI (`gh`)
- Authenticated GitHub CLI session:

```bash
gh auth status
```

## Run

```bash
npm start
```

Then open:

```text
http://localhost:3017
```

## Notes

- The repo intentionally ignores local planning artifacts and generated `.tasks/` previews.
- The first load after a fresh server start may be slower because the cache needs to warm.
- After warm-up, requests are served from cache and refreshed in the background.
