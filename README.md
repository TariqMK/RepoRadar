# RepoRadar

RepoRadar keeps the full visitor, clone, star and download history of your public GitHub repos, past GitHub's 14-day limit. Free to run. No tracking.

**Contents:** [What it does](#what-it-does) · [Privacy](#privacy) · [Open it](#open-it) · [Set it up](#set-it-up) · [How to use](#how-to-use) · [For developers](#for-developers)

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

### A dashboard for all your repos

The dashboard shows the saved history on one page:

- Views, daily visitors, clones, new stars and downloads for the selected date range, with the change against the previous period of the same length. Select **All** to see the total stars and downloads
- Views that came from links on other sites, such as search engines. This is the most reliable sign of other people. GitHub gives this as a 14-day total only, so it does not follow the date range
- A short guide, **How to read these numbers**, that says what each figure counts
- A daily chart of views, clones or downloads. Point at a day to see its numbers
- The most viewed, most cloned or most downloaded repos, ranked. The list follows the chart
- A table of all repos with a small chart of views per day. Select a column heading to sort by it
- A date range of 1 day (the latest full day with data), 7 days, 30 days, 90 days or all time
- The date the history starts, marked **Logged since**

It works on a phone, a tablet and a desktop screen.

### A page for each repo

Select a repo in the table or in the ranked list to open its page. The page shows:

- The same figures, for that repo only
- Views, clones or downloads per day, with a dashed line on each day a release was published. Use it to see if a release caused a spike
- Downloads for each release, newest first. Point at a release to see the count for each file
- The sites that send visitors, with a small chart of how each one changes over time
- Stars over time, with the same release lines
- The 10 most visited pages of the repo

Select **All repos** to go back. The address of the page includes the repo and the date range, so you can bookmark it.

> [!NOTE]
> GitHub gives only a running total of downloads. RepoRadar compares daily snapshots to get the downloads per day, so this chart starts on the second day of tracking.

> [!NOTE]
> GitHub counts your own page views, and most clones come from automated tools. Use **From other sites, 14 days** to see visits from other people.

### Alerts when views jump

When a repo gets more than 3 times its usual daily views, RepoRadar opens an issue in this repo. GitHub then sends you a notification. The issue shows the views, the sites that sent the visitors, the most visited pages, and any release from that day.

### A stats card for your profile

RepoRadar makes a small card with your views, stars and downloads, and a line of daily views. Put it in your GitHub profile README. It updates after each daily run.

### Free to run

RepoRadar runs on GitHub Actions and GitHub Pages. You need no server and no paid account.

## Privacy

- RepoRadar collects data about your public repos only. Private repos are never read or saved.
- The collector connects to GitHub only (api.github.com). It sends your access token to GitHub and to nothing else.
- The token is read-only. It cannot change your repos.
- The saved data is public. GitHub normally shows traffic numbers only to the repo owner. RepoRadar stores them in this repo, where anyone can see them.
- No tracking, no analytics, no adverts.
- The dashboard loads nothing from other sites. Its chart code and fonts are part of the page.
- GitHub hosts the dashboard (GitHub Pages). GitHub's own privacy policy applies to visits.
- Alert issues are public, like the rest of this repo. They show only numbers that the dashboard shows too.
- The stats card is a picture of totals for your public repos only.

## Open it

Open the dashboard at **https://tariqmk.github.io/RepoRadar/**.

The dashboard updates after each daily run.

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

### 4. Turn on the dashboard

1. Open **Settings → Pages** in the repo.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. Open the **Actions** tab, select **Deploy dashboard**, then select **Run workflow**.
4. When the run finishes, open the address shown on the **Settings → Pages** page.

### 5. Set the link preview (optional)

When you share a link to the dashboard, chat and social apps show `assets/social-card.png`. To show the same picture for links to the repo:

1. Open **Settings → General** in the repo.
2. Under **Social preview**, select **Edit → Upload an image**.
3. Select `assets/social-card.png`.

## How to use

### Run it now

1. Open the **Actions** tab of the repo.
2. Select **Collect stats**.
3. Select **Run workflow**, then **Run workflow** again.
4. Wait for the run to finish. A green tick shows that it worked.
5. Open the `data` branch to see the saved files.

After each **Collect stats** run, **Deploy dashboard** starts by itself and updates the dashboard.

### Daily runs

Everything runs on GitHub. Your computer does not need to be on.

| When | What runs | What it does |
|---|---|---|
| 06:17 UTC each day | **Collect stats** | Saves the day's numbers to the `data` branch. Then checks for views spikes and opens an issue for each new one |
| 18:17 UTC each day | **Collect stats** (backup) | The same steps again. It replaces that day's numbers with newer ones |
| After each **Collect stats** run | **Deploy dashboard** | Publishes the dashboard with the new data and makes a new stats card |
| When `site/`, `collector/card.py` or `assets/social-card.png` changes on `main` | **Deploy dashboard** | Publishes the changed dashboard or card |
| When you select **Run workflow** | Either workflow | Runs it now |

UTC is the same as UK time in winter. In British Summer Time, the runs are at 07:17 and 19:17 UK time.

GitHub can start scheduled runs many hours late, and sometimes skips them. The backup run makes sure each day gets saved. Running more than once on a day is safe: the newest numbers replace the older ones for that day.

> [!IMPORTANT]
> GitHub turns off scheduled runs in a public repo after 60 days with no activity. If this happens, open **Actions → Collect stats** and select **Enable workflow**.

### Spike alerts

Each run checks the last 3 complete days (UTC) of every repo. A day is a spike when both are true:

- Its views are more than 3 times the average of the 14 days before it.
- It has at least 10 views.

For each spike, RepoRadar opens one issue with the label `spike`. It never opens a second issue for the same repo and day. Close the issue when you have read it.

To change the rule, edit the **CONFIG** section at the top of `collector/alerts.py`.

> [!NOTE]
> GitHub can fill in a day's traffic some hours late. That is why each run checks 3 days, and why an alert can come 1 or 2 days after the spike.

### Add the stats card to your profile

1. Open your profile repo (the repo with the same name as your user name).
2. Add these lines to its `README.md`. They show the card in the centre of the page:

   ```html
   <p align="center">
     <a href="https://tariqmk.github.io/RepoRadar/"><img src="https://tariqmk.github.io/RepoRadar/card.svg" alt="RepoRadar stats"></a>
   </p>
   ```

3. Commit the change.

The card links to the dashboard. A new card is made after each **Collect stats** run. GitHub keeps its own copy of profile pictures for some hours, so your profile can show the new numbers late.

> [!TIP]
> For a card on the left, use one line of Markdown instead: `[![RepoRadar stats](https://tariqmk.github.io/RepoRadar/card.svg)](https://tariqmk.github.io/RepoRadar/)`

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
<summary><strong>Preview the dashboard</strong></summary>

The dashboard is plain HTML, CSS and JavaScript in `site/`. It has no build step.

1. Copy the data into the site folder. `site/data/` is git-ignored.

   ```bash
   git fetch origin data && git archive origin/data data/index.json data/repos | tar -x -C site
   ```

2. Start a local web server:

   ```bash
   python3 -m http.server 8000 --directory site
   ```

3. Open http://localhost:8000.

Bundled files and their licences are listed in `site/THIRD-PARTY-LICENSES.txt`.

</details>

<details>
<summary><strong>Remake the social card</strong></summary>

`assets/make_assets.py` makes `assets/social-card.png` from the icon in `assets/icon/reporadar.svg` and the fonts in `site/fonts/`. The name and tagline are in its **CONFIG** section. It needs PySide6, which the collector does not use, so install it in a separate virtual environment:

```bash
python3 -m venv .venv && .venv/bin/pip install PySide6
```

```bash
.venv/bin/python assets/make_assets.py
```

The script checks that the text stays 80 px inside each edge. Commit the new PNG. **Deploy dashboard** then publishes it. If you set it as the repo's social preview, upload it again.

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
    A[Schedule 06:17 + 18:17 UTC<br>or manual run] --> B[collect.py]
    B -- read-only token --> C[(GitHub API)]
    B --> D[data branch<br>index.json, repos/*.json, logs/]
    B --> H[alerts.py<br>opens spike issues]
    D --> E[Deploy dashboard workflow<br>card.py makes card.svg]
    F[site/ on main] --> E
    E --> G[Dashboard on GitHub Pages]
```

- The workflow checks out `main` for the code and the `data` branch for the history. It creates the `data` branch on the first run.
- The collector pushes with the workflow's own `GITHUB_TOKEN`. The `REPORADAR_TOKEN` is used for reading only.
- `main` gets no automatic commits.
- **Deploy dashboard** copies `site/` and `assets/social-card.png` from `main` and `data/index.json` plus `data/repos/` from the `data` branch, then publishes them. It starts when **Collect stats** finishes, when `site/`, `collector/card.py` or the social card changes on `main`, or by hand.
- The dashboard compares a period with the period of the same length before it. Today is still counting, so it is left out of that comparison.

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
