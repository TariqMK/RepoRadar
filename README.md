# RepoRadar

RepoRadar keeps the full visitor, clone, star and download history of your public GitHub repos, past GitHub's 14-day limit. Free to run. No tracking.

**Contents:** [What it does](#what-it-does) · [Privacy](#privacy) · [Set it up](#set-it-up) · [How to use](#how-to-use) · [For developers](#for-developers)

> [!NOTE]
> Phase 1 is complete: the daily collector. The dashboard comes in Phase 2.

## What it does

GitHub shows repo traffic for the last 14 days only. Older data is lost. RepoRadar saves a copy every day, so your history grows from the first run.

### Daily history for every public repo

Each day, RepoRadar finds all your public repos and saves:

- Views and unique visitors per day
- Clones and unique cloners per day
- The top 10 sites that send visitors (referrers)
- The top 10 pages visitors open (paths)
- Stars, forks, watchers, open issues, size, language and last push time
- The download count of each file in each release

New repos are added automatically. Forks, archived repos and private repos are skipped.

### Free to run

RepoRadar runs on GitHub Actions and GitHub Pages. You need no server and no paid account.

## Privacy

- RepoRadar collects data about your public repos only. Private repos are never read or saved.
- The collector connects to GitHub only (api.github.com). It sends your access token to GitHub and to nothing else.
- The token is read-only. It cannot change your repos.
- The saved data is public. GitHub normally shows traffic numbers only to the repo owner. RepoRadar stores them in this repo, where anyone can see them.
- No tracking, no analytics, no adverts.

## Set it up

### 1. Make an access token

1. On GitHub, open **Settings → Developer settings → Personal access tokens → Fine-grained tokens**.
2. Select **Generate new token**.
3. Set **Token name** to `RepoRadar`.
4. Set **Resource owner** to your account.
5. Set **Expiration**. Put a reminder in your calendar to renew the token before that date.
6. Under **Repository access**, select **All repositories**. New repos are then included automatically.
7. Under **Permissions → Repository permissions**, set these values:

   | Permission | Access | Why |
   |---|---|---|
   | Administration | Read-only | Needed for traffic data (views, clones, referrers, paths) |
   | Contents | Read-only | Needed for releases and download counts |
   | Metadata | Read-only | Set automatically. Needed for repo details |

8. Leave all other permissions at **No access**.
9. Select **Generate token**. Copy the token.

> [!WARNING]
> Do not give the token write access. RepoRadar needs read access only.

### 2. Add the token to the repo

1. Open the RepoRadar repo on GitHub.
2. Open **Settings → Secrets and variables → Actions**.
3. Select **New repository secret**.
4. Set **Name** to `REPORADAR_TOKEN`.
5. Paste the token into **Secret**.
6. Select **Add secret**.

### 3. Set your account name

1. Open `collector/collect.py`.
2. In the **CONFIG** section, set `GITHUB_USER` to your GitHub user name.

## How to use

### Run it now

1. Open the **Actions** tab of the repo.
2. Select **Collect stats**.
3. Select **Run workflow**, then **Run workflow** again.
4. Wait for the run to finish. A green tick shows that it worked.
5. Open the `data` branch to see the saved files.

### Daily runs

The collector runs each day at 06:17 UTC. GitHub can start scheduled runs up to about 30 minutes late. Running it more than once on a day is safe: the newest numbers replace the older ones for that day.

> [!IMPORTANT]
> GitHub turns off scheduled runs in a public repo after 60 days with no activity. If this happens, open **Actions → Collect stats** and select **Enable workflow**.

### Change what is collected

Edit the **CONFIG** section at the top of `collector/collect.py`:

| Setting | Default | What it does |
|---|---|---|
| `GITHUB_USER` | `"TariqMK"` | The account whose repos are collected |
| `PUBLIC_ONLY` | `True` | Collects public repos only. Keep this `True`: the data is public |
| `INCLUDE_FORKS` | `False` | `True` also collects your forks |
| `INCLUDE_ARCHIVED` | `False` | `True` also collects archived repos |
| `EXCLUDE_REPOS` | `[]` | Repo names to skip, for example `["dotfiles"]` |
| `DATA_DIR` | `"data"` | Output folder for local runs |

A repo that stops being collected (deleted, made private, archived or excluded) is hidden from the dashboard. Its saved history stays on the `data` branch.

## For developers

Building it yourself or changing it? Everything you need is below.

<details>
<summary><strong>Run from source</strong></summary>

The collector needs Python 3.9 or later. It uses the standard library only.

1. Get a token as in [Set it up](#set-it-up). For a local test, `gh auth token` also works.
2. Run the collector:

   ```bash
   REPORADAR_TOKEN=<token> python3 collector/collect.py --data-dir data
   ```

3. Read the output in `data/`. This folder is git-ignored.

</details>

<details>
<summary><strong>Run the tests</strong></summary>

```bash
python3 -m unittest discover tests
```

</details>

<details>
<summary><strong>How it works</strong></summary>

```mermaid
flowchart LR
    A[Schedule 06:17 UTC<br>or manual run] --> B[collect.py]
    B -- read-only token --> C[(GitHub API)]
    B --> D[data branch<br>index.json, repos/*.json, logs/]
    D -. Phase 2 .-> E[Pages workflow]
    F[site/ on main] -. Phase 2 .-> E
    E -.-> G[Dashboard on GitHub Pages]
```

- The workflow checks out `main` for the code and the `data` branch for the history. It creates the `data` branch on the first run.
- The collector pushes with the workflow's own `GITHUB_TOKEN`. The `REPORADAR_TOKEN` is used for reading only.
- `main` gets no automatic commits.

**Data files on the `data` branch**

| File | Contents |
|---|---|
| `data/index.json` | `data_since` (first run date), `last_run`, and each repo by id: name, file, first and last seen, active |
| `data/repos/<name>.json` | All history for one repo (see below) |
| `data/logs/<date>.log` | The run log. Each run on that date is appended |

Each repo file holds:

| Key | Shape | Rule |
|---|---|---|
| `views`, `clones` | `{date: {count, uniques}}` | Merged by date. A newer value replaces the old one |
| `referrers`, `paths` | `{date: [top 10 list]}` | One snapshot per day |
| `stats` | `{date: {stars, forks, watchers, open_issues, size_kb, language, pushed_at}}` | One snapshot per day |
| `releases` | `{tag: {name, published_at, prerelease, html_url}}` | Kept after a release is deleted |
| `downloads` | `{date: {tag: {asset: total}}}` | Total so far, per day. The dashboard calculates daily changes |
| `meta` | description, URLs, topics, created date | Replaced on each run |

All dates are UTC. The referrer and path lists are GitHub's 14-day totals on that date. Repo renames are found by repo id, and the history moves to the new name.

</details>
