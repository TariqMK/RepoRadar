// RepoRadar dashboard: loads data/index.json and each repo file, then draws the overview or one repo's page.
// Requires Chart.js (vendor/chart.umd.min.js). All dates are UTC. Address: #range=30d or #repo=Name&range=30d.

(() => {
  "use strict";

  // ---------- Constants ----------
  const RANGES = { "1d": 1, "7d": 7, "30d": 30, "90d": 90, all: null };
  const RANGE_NAMES = { "1d": "Latest full day", "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", all: "All time" };
  const METRICS = {
    views: { label: "Views", uniques: "Daily visitors", rank: "Most viewed" },
    clones: { label: "Clones", uniques: "Daily cloners", rank: "Most cloned" },
    downloads: { label: "Downloads", rank: "Most downloaded", rankKey: "downloadsInPeriod" }, // GitHub gives no unique count
  };
  const OWN_REFERRERS = new Set(["github.com"]);
  const RELEASES_SHOWN = 8;
  const TRAFFIC_LAG_DAYS = 3; // GitHub can publish a day's traffic this late

  const css = getComputedStyle(document.documentElement);
  const C = {
    accent: css.getPropertyValue("--accent").trim(),
    text: css.getPropertyValue("--text").trim(),
    text2: css.getPropertyValue("--text-2").trim(),
    text3: css.getPropertyValue("--text-3").trim(),
    card: css.getPropertyValue("--card").trim(),
    raised: css.getPropertyValue("--raised").trim(),
    line: "rgba(225, 225, 235, 0.08)",
    grid: "rgba(225, 225, 235, 0.06)",
    mono: css.getPropertyValue("--mono").trim(),
    sans: css.getPropertyValue("--sans").trim(),
  };

  const state = {
    range: "30d",
    metric: "views",
    repo: null, // Name of the open repo, or null for the overview
    sort: { key: "views", dir: -1 },
    showAllReleases: false,
    index: null,
    repos: [],
    earliest: null,
    latest: null,
    partialDay: null,
    charts: {},
  };

  const $ = (sel) => document.querySelector(sel);
  const nf = new Intl.NumberFormat("en-GB");
  const fmt = (n) => (n == null ? "–" : nf.format(n));
  const signed = (n) => (n < 0 ? "−" : "") + fmt(Math.abs(n));
  const sum = (arr) => arr.reduce((a, b) => a + b, 0);

  // ---------- Dates (ISO yyyy-mm-dd, UTC) ----------
  const toMs = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
  const toIso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const addDays = (iso, n) => toIso(toMs(iso) + n * 86400000);
  const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / 86400000);
  const eachDay = (a, b) => {
    const out = [];
    for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
    return out;
  };
  const dateFmt = (opts) => (iso) => new Date(toMs(iso)).toLocaleDateString("en-GB", { ...opts, timeZone: "UTC" });
  const shortDate = dateFmt({ day: "numeric", month: "short" });
  const longDate = dateFmt({ day: "numeric", month: "short", year: "numeric" });
  const weekdayDate = dateFmt({ weekday: "short", day: "numeric", month: "short" });

  // ---------- Loading ----------
  async function getJSON(path, tries = 3) {
    for (let i = 1; ; i++) {
      try {
        const res = await fetch(path, { cache: "no-cache" });
        if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
        return await res.json();
      } catch (e) {
        if (i >= tries) throw e;
        await new Promise((r) => setTimeout(r, 300 * i));
      }
    }
  }

  function setStatus(text, isError = false) {
    const el = $("#status");
    el.textContent = text;
    el.classList.toggle("error", isError);
    el.hidden = false;
  }

  async function load() {
    let index;
    try {
      index = await getJSON("data/index.json");
    } catch (e) {
      setStatus("No data yet. Run the Collect stats workflow, then the Deploy dashboard workflow.", true);
      $("#title").textContent = "No data yet";
      return;
    }
    const entries = Object.values(index.repos || {}).filter((r) => r.active);
    let done = 0;
    setStatus(`Loading 0 of ${entries.length} repos`);
    const results = await Promise.allSettled(
      entries.map(async (e) => {
        const rec = await getJSON("data/" + e.file.split("/").map(encodeURIComponent).join("/"));
        done += 1;
        setStatus(`Loading ${done} of ${entries.length} repos`);
        return rec;
      })
    );
    const repos = results.filter((r) => r.status === "fulfilled").map((r) => r.value);
    const failed = results.length - repos.length;
    if (!repos.length) {
      setStatus("Could not load any repo data.", true);
      return;
    }
    state.index = index;
    state.repos = repos;
    computeBounds();
    $("#status").hidden = failed === 0;
    if (failed) setStatus(`${failed} of ${entries.length} repos could not be loaded.`, true);
    $("#page").setAttribute("aria-busy", "false");
    $("#content").hidden = false;
    render();
  }

  function computeBounds() {
    let earliest = null;
    let latest = null;
    for (const r of state.repos) {
      for (const key of ["views", "clones", "stats"]) {
        for (const d of Object.keys(r[key] || {})) {
          if (!earliest || d < earliest) earliest = d;
          if (!latest || d > latest) latest = d;
        }
      }
    }
    state.earliest = earliest;
    state.latest = latest;
    const lastRun = state.index.last_run || "";
    // The current UTC day is still counting when the last run happened on it.
    state.partialDay = lastRun.slice(0, 10) === latest ? latest : null;
  }

  // ---------- Period maths ----------
  // The day shown by the 1d range: the newest finished day that has traffic in any repo. GitHub reports
  // zeros until it publishes a day, so newer all-zero days are skipped, but only as far back as that delay.
  function latestFullDay() {
    const full = state.partialDay ? addDays(state.partialDay, -1) : state.latest;
    if (full < state.earliest) return state.latest;
    for (let i = 0; i < TRAFFIC_LAG_DAYS; i++) {
      const d = addDays(full, -i);
      if (state.repos.some((r) => r.views?.[d]?.count || r.clones?.[d]?.count)) return d;
    }
    return full;
  }

  // trendStart is where charts and sparklines begin. One day cannot draw a line, so 1d shows the week up to it.
  function period() {
    const n = RANGES[state.range];
    const end = n === 1 ? latestFullDay() : state.latest;
    if (n == null) {
      const start = state.earliest;
      return { start, trendStart: start, end, days: daysBetween(start, end) + 1, prev: null, clamped: false };
    }
    const wantStart = addDays(end, -(n - 1));
    const start = wantStart < state.earliest ? state.earliest : wantStart;
    const prevStart = addDays(wantStart, -n);
    // Compare like with like: today's unfinished day is left out, and the previous window is cut to the same length.
    const cmpEnd = state.partialDay === end && n > 1 ? addDays(end, -1) : end;
    const len = daysBetween(wantStart, cmpEnd);
    const prev = prevStart >= state.earliest ? { start: prevStart, end: addDays(prevStart, len), cmpEnd } : null;
    const week = addDays(end, -6);
    const trendStart = n > 1 ? start : week < state.earliest ? state.earliest : week;
    return { start, trendStart, end, days: n, prev, clamped: start !== wantStart };
  }

  function sumTraffic(repo, metric, field, a, b) {
    let total = 0;
    const series = repo[metric] || {};
    for (const d in series) if (d >= a && d <= b) total += series[d][field] || 0;
    return total;
  }

  function latestKey(series, d) {
    let best = null;
    for (const k in series || {}) if (k <= d && (!best || k > best)) best = k;
    return best;
  }
  const snapshotAt = (series, d) => {
    const k = latestKey(series, d);
    return k ? series[k] : null;
  };

  const starsAt = (repo, d) => {
    const s = snapshotAt(repo.stats, d);
    return s ? s.stars : null;
  };

  const assetTotal = (assets) => sum(Object.values(assets || {}));

  function downloadsAt(repo, d) {
    if (!repo.stats || !snapshotAt(repo.stats, d)) return null; // Not tracked yet on that date
    const snap = snapshotAt(repo.downloads, d);
    if (!snap) return 0;
    return sum(Object.values(snap).map(assetTotal));
  }

  // Downloads gained on one day: that day's running totals minus the snapshot before it, file by file.
  // Null when the day has no snapshot or nothing earlier to compare with. A deleted file never counts as a loss.
  function downloadsOn(repo, d) {
    const before = addDays(d, -1);
    if (!repo.stats?.[d] || !snapshotAt(repo.stats, before)) return null;
    const now = repo.downloads?.[d] || {};
    const base = snapshotAt(repo.downloads, before) || {};
    let total = 0;
    for (const tag in now) {
      for (const file in now[tag]) total += Math.max(0, now[tag][file] - (base[tag]?.[file] || 0));
    }
    return total;
  }

  // One value per day for the chart. Null marks a day with no data in any repo.
  function dailyCounts(repos, metric, days) {
    if (metric !== "downloads") return days.map((d) => sum(repos.map((r) => (r[metric] || {})[d]?.count || 0)));
    return days.map((d) => {
      const known = repos.map((r) => downloadsOn(r, d)).filter((n) => n != null);
      return known.length ? sum(known) : null;
    });
  }

  // Change within the period for a cumulative counter. Null when there is no baseline before the period.
  function gained(fn, repo, p) {
    const base = fn(repo, addDays(p.start, -1));
    const now = fn(repo, p.end);
    if (base == null || now == null) return null;
    return now - base;
  }

  // First day with a star and download snapshot in any of these repos.
  function trackedFrom(repos) {
    return repos.reduce((first, r) => Object.keys(r.stats || {}).reduce((a, d) => (!a || d < a ? d : a), first), null);
  }

  // Stars gained from day a to day b. A repo first tracked after day a counts from its first snapshot.
  function starsIn(repos, a, b) {
    return sum(
      repos.map((r) => {
        const now = starsAt(r, b);
        if (now == null) return 0;
        return now - (starsAt(r, addDays(a, -1)) ?? r.stats[trackedFrom([r])].stars);
      })
    );
  }

  const downloadsIn = (repos, a, b) => sum(dailyCounts(repos, "downloads", eachDay(a, b)));

  function repoRow(repo, p) {
    const v = repo.views || {};
    return {
      repo,
      name: repo.name,
      views: sumTraffic(repo, "views", "count", p.start, p.end),
      uniques: sumTraffic(repo, "views", "uniques", p.start, p.end),
      clones: sumTraffic(repo, "clones", "count", p.start, p.end),
      stars: starsAt(repo, p.end) ?? 0,
      starsGained: gained(starsAt, repo, p),
      downloads: downloadsAt(repo, p.end) ?? 0,
      downloadsGained: gained(downloadsAt, repo, p),
      downloadsInPeriod: sum(dailyCounts([repo], "downloads", eachDay(p.start, p.end))),
      spark: eachDay(p.trendStart, p.end).map((d) => (v[d] ? v[d].count : 0)),
    };
  }

  // Releases published inside the period, as chart markers.
  function releaseMarkers(repo, days) {
    const out = [];
    for (const [tag, m] of Object.entries(repo.releases || {})) {
      const day = (m.published_at || "").slice(0, 10);
      const i = days.indexOf(day);
      if (i >= 0) out.push({ index: i, tag, prerelease: m.prerelease });
    }
    return out.sort((a, b) => a.index - b.index);
  }

  // ---------- Routing ----------
  function hashFor(repo, range) {
    const q = new URLSearchParams();
    if (repo) q.set("repo", repo);
    q.set("range", range);
    return "#" + q.toString();
  }

  function readHash() {
    const h = location.hash.slice(1);
    if (h in RANGES) {
      state.range = h; // Old style address, for example #30d
      state.repo = null;
      return;
    }
    const q = new URLSearchParams(h);
    const range = q.get("range");
    if (range in RANGES) state.range = range;
    state.repo = q.get("repo") || null;
  }

  // ---------- Rendering ----------
  function render() {
    const p = period();
    const repo = state.repo ? state.repos.find((r) => r.name === state.repo) : null;
    const inRepo = Boolean(state.repo);
    $("#overview").hidden = inRepo;
    $("#repo-view").hidden = !inRepo;
    $("#back").hidden = !inRepo;
    $("#back").href = hashFor(null, state.range);
    renderFooter();
    if (inRepo && !repo) {
      renderMissing();
    } else if (inRepo) {
      renderRepo(repo, p);
    } else {
      renderOverview(p);
    }
    syncControls();
  }

  function renderFooter() {
    $("#footer-note").textContent = `Collected each day from the GitHub API. Public repos only. Last update ${
      state.index.last_run ? state.index.last_run.replace("T", " ").slice(0, 16) + " UTC" : "unknown"
    }.`;
  }

  function renderStamp() {
    const since = state.index.data_since;
    const day = daysBetween(since, toIso(Date.now())) + 1;
    const stamp = $("#stamp");
    stamp.textContent = `Logged since ${longDate(since)} · day ${day}`;
    stamp.title = "Daily snapshots start on this date. Traffic from the 14 days before it came from GitHub's own window.";
    stamp.hidden = false;
  }

  function spanText(p) {
    if (p.days === 1) return weekdayDate(p.end);
    let s = `${shortDate(p.start)} – ${shortDate(p.end)}`;
    if (p.clamped) s += ` · ${daysBetween(p.start, p.end) + 1} days of history so far`;
    return s;
  }

  function renderMissing() {
    $("#title").textContent = "Repo not found";
    $("#subtitle").textContent = `RepoRadar has no data for "${state.repo}". It may be private, archived or renamed.`;
    $("#repo-view").hidden = true;
    document.title = "RepoRadar";
  }

  // ----- Overview -----
  function renderOverview(p) {
    const rows = state.repos.map((r) => repoRow(r, p));
    const count = state.repos.length;
    $("#title").textContent = RANGE_NAMES[state.range];
    const user = state.index.user;
    $("#subtitle").innerHTML =
      `${count} public ${count === 1 ? "repo" : "repos"} by ` +
      `<a href="https://github.com/${encodeURIComponent(user)}">${esc(user)}</a> · ${esc(spanText(p))}`;
    renderStamp();
    document.title = `RepoRadar · ${RANGE_NAMES[state.range]}`;
    renderStats($("#stats"), p, rows, state.repos);
    trafficChart({ key: "overview", canvas: "#chart", title: "#chart-title", legend: "#legend", repos: state.repos, p, markers: [] });
    renderRank(rows);
    renderTable(rows);
  }

  // ----- One repo -----
  function renderRepo(repo, p) {
    const meta = repo.meta || {};
    const lang = snapshotAt(repo.stats, state.latest)?.language;
    $("#title").textContent = repo.name;
    const sub = [meta.description, lang].filter(Boolean).join(" · ");
    $("#subtitle").innerHTML =
      `${esc(sub || "No description")}<span class="sub-links">${esc(RANGE_NAMES[state.range])} · ${esc(spanText(p))} · ` +
      `<a href="${esc(meta.html_url || "#")}">Open on GitHub</a>` +
      (meta.homepage ? ` · <a href="${esc(meta.homepage)}">Website</a>` : "") +
      `</span>`;
    renderStamp();
    document.title = `${repo.name} · RepoRadar`;

    const rows = [repoRow(repo, p)];
    renderStats($("#repo-stats"), p, rows, [repo]);
    const days = eachDay(p.trendStart, p.end);
    trafficChart({
      key: "repo",
      canvas: "#repo-chart",
      title: "#repo-chart-title",
      legend: "#repo-legend",
      repos: [repo],
      p,
      markers: releaseMarkers(repo, days),
    });
    renderReleases(repo, p);
    renderReferrers(repo, p);
    renderStars(repo, p);
    renderPaths(repo, p);
  }

  // ---------- Stat cards ----------
  function changeText(cur, prevVal, p) {
    if (!p.prev) return `<span>No earlier data to compare</span>`;
    const label = p.days === 1 ? "vs the day before" : `vs previous ${p.days} days`;
    if (prevVal === 0 && cur === 0) return `<b class="flat">No change</b> ${label}`;
    // A percentage means nothing when stars were lost in either period
    if (prevVal < 0 || cur < 0) {
      const dir = cur > prevVal ? "up" : cur < prevVal ? "down" : "flat";
      const word = { up: "Up from", down: "Down from", flat: "Same as" }[dir];
      return `<b class="${dir}">${word} ${signed(prevVal)}</b> ${label}`;
    }
    if (prevVal === 0) return `<b class="up">Up from 0</b> ${label}`;
    const pct = Math.round(((cur - prevVal) / prevVal) * 100);
    const cls = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
    const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
    return `<b class="${cls}">${sign}${Math.abs(pct)}%</b> ${label}`;
  }

  function renderStats(el, p, rows, repos) {
    const total = (k) => sum(rows.map((r) => r[k]));
    const sumAll = (metric, field, a, b) => sum(repos.map((r) => sumTraffic(r, metric, field, a, b)));
    const compare = (metric, field) =>
      p.prev
        ? changeText(sumAll(metric, field, p.start, p.prev.cmpEnd), sumAll(metric, field, p.prev.start, p.prev.end), p)
        : changeText(0, 0, p);

    // Stars and downloads come from daily snapshots, which start later than the traffic history.
    // For all time the cards show the full totals, including what came before tracking.
    const allTime = RANGES[state.range] == null;
    const tracked = trackedFrom(repos);
    const compareGain = (fn) => {
      if (!tracked || tracked >= p.start) return `<span>Tracked from ${longDate(tracked || state.index.data_since)}</span>`;
      if (!p.prev || tracked >= p.prev.start) return changeText(0, 0, { ...p, prev: null });
      return changeText(fn(repos, p.start, p.prev.cmpEnd), fn(repos, p.prev.start, p.prev.end), p);
    };

    const cards = [
      { label: "Views", value: total("views"), change: compare("views", "count"), lead: true },
      { label: "Daily visitors", value: total("uniques"), change: compare("views", "uniques") },
      { label: "Clones", value: total("clones"), change: compare("clones", "count") },
      { label: allTime ? "Stars" : "New stars", value: allTime ? total("stars") : starsIn(repos, p.start, p.end), change: compareGain(starsIn) },
      { label: "Downloads", value: total(allTime ? "downloads" : "downloadsInPeriod"), change: compareGain(downloadsIn) },
      referredCard(p, repos),
    ];
    el.innerHTML = cards
      .map(
        (c) => `<div class="stat${c.lead ? " lead" : ""}"${c.title ? ` title="${esc(c.title)}"` : ""}>
          <span class="stat-label">${c.label}</span>
          <span class="stat-value">${c.value == null ? fmt(null) : signed(c.value)}</span>
          <span class="stat-change">${c.change}</span>
        </div>`
      )
      .join("");
  }

  // Views that arrived from a link on another site. GitHub only gives a 14-day total (top 10 sites per repo),
  // so a shorter range cannot be worked out. The card always covers the 14 days up to the end of the period, and its label says so.
  function referredCard(p, repos) {
    let referred = 0;
    let have = false;
    for (const r of repos) {
      const list = snapshotAt(r.referrers, p.end);
      if (!list) continue;
      have = true;
      for (const ref of list) if (!OWN_REFERRERS.has(String(ref.referrer).toLowerCase())) referred += ref.count || 0;
    }
    const from = addDays(p.end, -13);
    const views14 = sum(repos.map((r) => sumTraffic(r, "views", "count", from, p.end)));
    const share = views14 ? Math.round((referred / views14) * 100) : 0;
    return {
      label: "From other sites, 14 days",
      value: have ? referred : null,
      change: have ? `<b class="flat">${share}%</b> of views in those 14 days` : `<span>No referrer data yet</span>`,
      title: "Views that came from a link on another site, such as a search engine or your project pages. Visits from github.com are not counted. GitHub gives this as a 14-day total only, so it does not follow the date range.",
    };
  }

  // ---------- Chart helpers ----------
  // Draws a vertical hairline at the hovered day.
  const crosshair = {
    id: "crosshair",
    afterDatasetsDraw(chart) {
      const active = chart.tooltip && chart.tooltip.getActiveElements();
      if (!active || !active.length) return;
      const x = Math.round(active[0].element.x) + 0.5;
      const { top, bottom } = chart.chartArea;
      const ctx = chart.ctx;
      ctx.save();
      ctx.strokeStyle = "rgba(225, 225, 235, 0.22)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.restore();
    },
  };

  // Draws a dashed accent line and a small tag for each release in chart.$markers.
  const releaseLines = {
    id: "releaseLines",
    beforeDatasetsDraw(chart) {
      const markers = chart.$markers || [];
      if (!markers.length) return;
      const { top, bottom, left, right } = chart.chartArea;
      const xScale = chart.scales.x;
      const ctx = chart.ctx;
      ctx.save();
      ctx.font = `400 10px ${C.mono}`;
      let lastLabelEnd = -Infinity;
      for (const m of markers) {
        const x = Math.round(xScale.getPixelForValue(m.index)) + 0.5;
        ctx.strokeStyle = "rgba(110, 168, 254, 0.55)";
        ctx.setLineDash([2, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        // Tag in the padding above the plot, skipped when it would overlap the previous one
        const text = m.tag;
        const w = ctx.measureText(text).width + 10;
        const tx = Math.max(left, Math.min(x - w / 2, right - w));
        if (tx < lastLabelEnd + 4) continue;
        lastLabelEnd = tx + w;
        ctx.fillStyle = "#16202f";
        ctx.strokeStyle = "rgba(110, 168, 254, 0.45)";
        roundRect(ctx, tx, top - 22, w, 16, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = C.accent;
        ctx.textBaseline = "middle";
        ctx.fillText(text, tx + 5, top - 13.5);
      }
      ctx.restore();
    },
  };

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function baseOptions({ topPad = 4 } = {}) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 360, easing: "easeOutQuart" },
      interaction: { mode: "index", intersect: false },
      layout: { padding: { top: topPad, right: 4 } },
      scales: {
        x: {
          grid: { display: false },
          border: { color: C.line },
          ticks: {
            maxRotation: 0,
            autoSkip: true,
            autoSkipPadding: 24,
            padding: 8,
            callback(value) {
              return shortDate(this.getLabelForValue(value));
            },
          },
        },
        y: {
          beginAtZero: true,
          grace: "8%",
          border: { display: false },
          grid: { color: C.grid, drawTicks: false },
          ticks: { padding: 12, maxTicksLimit: 5, precision: 0, callback: (v) => nf.format(v) },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: C.raised,
          borderColor: "rgba(225, 225, 235, 0.14)",
          borderWidth: 1,
          cornerRadius: 10,
          padding: 12,
          caretSize: 0,
          caretPadding: 12,
          titleColor: C.text,
          titleFont: { family: C.sans, size: 13, weight: "500" },
          titleMarginBottom: 8,
          bodyColor: C.text2,
          bodyFont: { family: C.mono, size: 12 },
          bodySpacing: 6,
          footerColor: C.accent,
          footerFont: { family: C.mono, size: 12, weight: "400" },
          footerMarginTop: 8,
          boxWidth: 8,
          boxHeight: 8,
          boxPadding: 6,
          usePointStyle: true,
          callbacks: {
            title(items) {
              const d = items[0].label;
              return weekdayDate(d) + (d === state.partialDay ? " · still counting" : "");
            },
            label: (item) => ` ${item.dataset.label}  ${fmt(item.parsed.y)}`,
            labelPointStyle: () => ({ pointStyle: "circle", rotation: 0 }),
            labelColor: (item) => ({ borderColor: item.dataset.borderColor, backgroundColor: item.dataset.borderColor }),
            footer(items) {
              const ms = (items[0].chart.$markers || []).filter((m) => m.index === items[0].dataIndex);
              return ms.length ? ms.map((m) => `Released ${m.tag}${m.prerelease ? " (pre-release)" : ""}`) : "";
            },
          },
        },
      },
    };
  }

  function upsertChart(key, canvas, data, options, markers = []) {
    let chart = state.charts[key];
    if (chart) {
      chart.$markers = markers;
      chart.data.labels = data.labels;
      chart.data.datasets = data.datasets;
      chart.update();
      return chart;
    }
    Chart.defaults.font.family = C.mono;
    Chart.defaults.font.size = 11;
    Chart.defaults.color = C.text3;
    chart = new Chart($(canvas), { type: "line", data, options, plugins: [crosshair, releaseLines] });
    chart.$markers = markers;
    chart.update("none");
    state.charts[key] = chart;
    return chart;
  }

  function trafficChart({ key, canvas, title, legend, repos, p, markers }) {
    const days = eachDay(p.trendStart, p.end);
    const m = state.metric;
    const meta = METRICS[m];
    const count = dailyCounts(repos, m, days);
    const uniq = meta.uniques && days.map((d) => sum(repos.map((r) => (r[m] || {})[d]?.uniques || 0)));
    const partialIdx = state.partialDay ? days.indexOf(state.partialDay) : -1;
    const dashPartial = (ctx) => (partialIdx > 0 && ctx.p1DataIndex === partialIdx ? [4, 4] : undefined);

    $(title).textContent = `${meta.label} per day${p.days === 1 ? `, week to ${shortDate(p.end)}` : ""}`;
    $(legend).innerHTML =
      `<li style="color:${C.accent}"><i></i><span style="color:${C.text2}">${meta.label}</span></li>` +
      (uniq ? `<li style="color:${C.text3}"><i></i><span>${meta.uniques}</span></li>` : "") +
      (markers.length ? `<li class="marker"><i></i><span>Release</span></li>` : "") +
      (partialIdx > 0 ? `<li class="dashed"><i></i><span>Today, still counting</span></li>` : "");

    const line = (label, data, color, extra) => ({
      label,
      data,
      borderColor: color,
      pointRadius: 0,
      pointHoverBorderColor: C.card,
      pointHoverBorderWidth: 2,
      cubicInterpolationMode: "monotone",
      segment: { borderDash: dashPartial },
      ...extra,
    });
    const datasets = [
      line(meta.label, count, C.accent, {
        backgroundColor: "rgba(110, 168, 254, 0.10)",
        fill: "origin",
        borderWidth: 2,
        pointHoverRadius: 4,
        pointHoverBackgroundColor: C.accent,
        order: 1,
      }),
    ];
    if (uniq) {
      datasets.push(
        line(meta.uniques, uniq, C.text3, {
          backgroundColor: "transparent",
          fill: false,
          borderWidth: 1.5,
          pointHoverRadius: 3.5,
          pointHoverBackgroundColor: C.text2,
          order: 2,
        })
      );
    }
    let aria = `${meta.label} per day, ${shortDate(p.trendStart)} to ${shortDate(p.end)}. Total ${fmt(sum(count))}.`;
    if (markers.length) aria += ` Releases: ${markers.map((x) => x.tag).join(", ")}.`;
    $(canvas).setAttribute("aria-label", aria);
    upsertChart(key, canvas, { labels: days, datasets }, baseOptions({ topPad: markers.length ? 24 : 4 }), markers);
  }

  // ---------- Overview parts ----------
  function renderRank(rows) {
    const m = METRICS[state.metric].rankKey || state.metric;
    const top = rows.filter((r) => r[m] > 0).sort((a, b) => b[m] - a[m]).slice(0, 8);
    $("#rank-title").textContent = METRICS[state.metric].rank;
    if (!top.length) {
      $("#rank").innerHTML = `<li class="rank-empty">No ${METRICS[state.metric].label.toLowerCase()} in this period</li>`;
      return;
    }
    const max = top[0][m];
    $("#rank").innerHTML = top
      .map(
        (r, i) => `<li>
          <span class="pos">${i + 1}</span>
          <a class="name" href="${hashFor(r.name, state.range)}">${esc(r.name)}</a>
          <span class="val">${fmt(r[m])}</span>
          <span class="bar"><span style="width:${Math.max((r[m] / max) * 100, 2).toFixed(1)}%"></span></span>
        </li>`
      )
      .join("");
  }

  function sparkline(values, w = 112, h = 28) {
    const n = values.length;
    if (n < 2) return "";
    const max = Math.max(...values, 1);
    const pts = values.map((v, i) => `${((i / (n - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`);
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <polyline points="${pts.join(" ")}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    </svg>`;
  }

  function cell(value, gainedVal) {
    const main = `<span class="cell-main${value === 0 ? " zero" : ""}">${fmt(value)}</span>`;
    if (gainedVal == null || gainedVal === 0) return main;
    const cls = gainedVal > 0 ? " up" : "";
    return main + `<span class="cell-sub${cls}">${gainedVal > 0 ? "+" : "−"}${fmt(Math.abs(gainedVal))}</span>`;
  }

  function renderTable(rows) {
    const { key, dir } = state.sort;
    rows.sort((a, b) => {
      if (key === "name") return dir * a.name.localeCompare(b.name, "en", { sensitivity: "base" });
      return dir * (a[key] - b[key]) || a.name.localeCompare(b.name);
    });
    $("#repos tbody").innerHTML = rows
      .map((r) => {
        const meta = r.repo.meta || {};
        const lang = snapshotAt(r.repo.stats, state.latest)?.language;
        const subtitle = [lang, meta.description].filter(Boolean).join(" · ");
        return `<tr data-href="${hashFor(r.name, state.range)}">
          <td class="col-name"><div class="repo-name">
            <a href="${hashFor(r.name, state.range)}">${esc(r.name)}</a>
            ${subtitle ? `<small title="${esc(subtitle)}">${esc(subtitle)}</small>` : ""}
          </div></td>
          <td class="col-spark">${sparkline(r.spark)}</td>
          <td class="num">${cell(r.views)}</td>
          <td class="num hide-sm">${cell(r.uniques)}</td>
          <td class="num hide-sm">${cell(r.clones)}</td>
          <td class="num hide-sm">${cell(r.stars, r.starsGained)}</td>
          <td class="num hide-sm">${cell(r.downloads, r.downloadsGained)}</td>
        </tr>`;
      })
      .join("");
    $("#table-meta").textContent = `${rows.length} repos`;
    document.querySelectorAll("#repos th").forEach((th) => th.removeAttribute("aria-sort"));
    const active = document.querySelector(`#repos th button[data-sort="${key}"]`);
    if (active) active.parentElement.setAttribute("aria-sort", dir > 0 ? "ascending" : "descending");
  }

  // ---------- Repo parts ----------
  function renderReleases(repo, p) {
    const snap = snapshotAt(repo.downloads, p.end) || {};
    const baseKey = latestKey(repo.downloads, addDays(p.start, -1));
    const base = baseKey ? repo.downloads[baseKey] : null;
    const list = Object.entries(repo.releases || {})
      .filter(([tag]) => tag in snap) // Releases deleted on GitHub are left out
      .map(([tag, m]) => {
        const total = assetTotal(snap[tag]);
        return {
          tag,
          m,
          total,
          assets: snap[tag],
          gained: base ? total - assetTotal(base[tag]) : null,
        };
      })
      .sort((a, b) => String(b.m.published_at).localeCompare(String(a.m.published_at)));

    const el = $("#releases");
    const more = $("#rel-more");
    if (!list.length) {
      el.innerHTML = `<li class="rank-empty">No releases</li>`;
      $("#rel-meta").textContent = "";
      more.hidden = true;
      return;
    }
    $("#rel-meta").textContent = `${list.length} ${list.length === 1 ? "release" : "releases"} · ${fmt(sum(list.map((r) => r.total)))} total`;
    const max = Math.max(...list.map((r) => r.total), 1);
    const shown = state.showAllReleases ? list : list.slice(0, RELEASES_SHOWN);
    el.innerHTML = shown
      .map((r) => {
        const assets = Object.entries(r.assets)
          .map(([n, c]) => `${n}: ${c}`)
          .join("\n");
        const date = r.m.published_at ? shortDate(r.m.published_at.slice(0, 10)) + " " + r.m.published_at.slice(0, 4) : "";
        const g = r.gained ? `<span class="gain">+${fmt(r.gained)}</span>` : "";
        return `<li title="${esc(assets || "No files")}">
          <span class="rel-tag"><a class="name" href="${esc(r.m.html_url || "#")}">${esc(r.tag)}</a>
            <small>${esc(date)}${r.m.prerelease ? " · pre-release" : ""}</small></span>
          <span class="val">${g}${fmt(r.total)}</span>
          <span class="bar"><span style="width:${Math.max((r.total / max) * 100, 1.5).toFixed(1)}%"></span></span>
        </li>`;
      })
      .join("");
    more.hidden = list.length <= RELEASES_SHOWN;
    more.textContent = state.showAllReleases ? "Show fewer" : `Show all ${list.length}`;
  }

  function renderReferrers(repo, p) {
    const all = repo.referrers || {};
    const endKey = latestKey(all, p.end);
    const dates = Object.keys(all)
      .filter((d) => d >= p.trendStart && d <= p.end)
      .sort();
    const latest = endKey ? all[endKey] : [];
    const names = new Set(latest.map((r) => r.referrer));
    for (const d of dates) for (const r of all[d]) names.add(r.referrer);

    const rows = [...names].map((name) => {
      const now = latest.find((r) => r.referrer === name);
      const series = dates.map((d) => all[d].find((r) => r.referrer === name)?.count || 0);
      return { name, count: now?.count || 0, uniques: now?.uniques || 0, series, own: OWN_REFERRERS.has(name.toLowerCase()) };
    });
    rows.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

    const body = $("#referrers tbody");
    if (!rows.length) {
      body.innerHTML = `<tr><td colspan="4" class="empty-cell">No visits from other sites in the last 14 days</td></tr>`;
      return;
    }
    const history = dates.length >= 2;
    $("#referrers").classList.toggle("no-history", !history);
    body.innerHTML = rows
      .map(
        (r) => `<tr>
          <td><span class="site">${esc(r.name)}</span>${r.own ? `<small class="tag">on GitHub</small>` : ""}</td>
          <td class="col-spark">${history ? sparkline(r.series, 96, 24) : `<span class="muted-dash">Builds daily</span>`}</td>
          <td class="num">${cell(r.count)}</td>
          <td class="num hide-sm">${cell(r.uniques)}</td>
        </tr>`
      )
      .join("");
  }

  function renderStars(repo, p) {
    const keys = Object.keys(repo.stats || {}).sort();
    const first = keys[0];
    const box = $("#stars-box");
    const empty = $("#stars-empty");
    const nowStars = starsAt(repo, p.end);
    const g = gained(starsAt, repo, p);
    $("#stars-meta").textContent = nowStars == null ? "" : `${fmt(nowStars)} now${g ? ` · ${g > 0 ? "+" : "−"}${fmt(Math.abs(g))} in this period` : ""}`;
    const start = first && first > p.trendStart ? first : p.trendStart;
    const days = first ? eachDay(start, p.end) : [];
    if (days.length < 2) {
      box.hidden = true;
      empty.hidden = false;
      empty.textContent = first
        ? `Star history starts on ${longDate(first)}. The chart appears from the second daily snapshot.`
        : "No star data yet.";
      return;
    }
    box.hidden = false;
    empty.hidden = true;
    const vals = days.map((d) => starsAt(repo, d));
    const opts = baseOptions();
    opts.scales.y.beginAtZero = false;
    opts.scales.y.grace = "20%";
    const datasets = [
      {
        label: "Stars",
        data: vals,
        borderColor: C.accent,
        borderWidth: 2,
        stepped: "after",
        pointRadius: 0,
        pointHoverRadius: 4,
        pointHoverBackgroundColor: C.accent,
        pointHoverBorderColor: C.card,
        pointHoverBorderWidth: 2,
        fill: false,
      },
    ];
    $("#stars-chart").setAttribute("aria-label", `Stars from ${shortDate(days[0])} to ${shortDate(p.end)}: ${fmt(vals[0])} to ${fmt(vals[vals.length - 1])}.`);
    upsertChart("stars", "#stars-chart", { labels: days, datasets }, opts, releaseMarkers(repo, days));
  }

  function renderPaths(repo, p) {
    const list = snapshotAt(repo.paths, p.end) || [];
    const prefix = `/${state.index.user}/${repo.name}`;
    const body = $("#paths tbody");
    if (!list.length) {
      body.innerHTML = `<tr><td colspan="3" class="empty-cell">No page views in the last 14 days</td></tr>`;
      return;
    }
    body.innerHTML = list
      .map((r) => {
        let label = r.path.startsWith(prefix) ? r.path.slice(prefix.length) : r.path;
        label = decodeURIComponentSafe(label) || "Repo home";
        return `<tr>
          <td class="path"><a href="https://github.com${esc(r.path)}" title="${esc(r.title || r.path)}">${esc(label)}</a></td>
          <td class="num">${cell(r.count)}</td>
          <td class="num hide-sm">${cell(r.uniques)}</td>
        </tr>`;
      })
      .join("");
  }

  function decodeURIComponentSafe(s) {
    try {
      return decodeURIComponent(s);
    } catch (e) {
      return s;
    }
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  // ---------- Controls ----------
  function syncControls() {
    document.querySelectorAll("[data-range]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.range === state.range)));
    document.querySelectorAll("[data-metric]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.metric === state.metric)));
  }

  document.querySelectorAll("[data-range]").forEach((b) =>
    b.addEventListener("click", () => {
      state.range = b.dataset.range;
      history.replaceState(null, "", hashFor(state.repo, state.range));
      if (state.repos.length) render();
      else syncControls();
    })
  );
  document.querySelectorAll("[data-metric]").forEach((b) =>
    b.addEventListener("click", () => {
      state.metric = b.dataset.metric;
      if (state.repos.length) render();
    })
  );
  document.querySelectorAll("#repos th button[data-sort]").forEach((b) =>
    b.addEventListener("click", () => {
      const key = b.dataset.sort;
      state.sort = state.sort.key === key ? { key, dir: -state.sort.dir } : { key, dir: key === "name" ? 1 : -1 };
      if (state.repos.length) renderTable(state.repos.map((r) => repoRow(r, period())));
    })
  );
  // A click anywhere on a table row opens that repo, except on a link inside it.
  $("#repos tbody").addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    const tr = e.target.closest("tr[data-href]");
    if (tr) location.hash = tr.dataset.href;
  });
  $("#rel-more").addEventListener("click", () => {
    state.showAllReleases = !state.showAllReleases;
    render();
  });
  window.addEventListener("hashchange", () => {
    const before = state.repo;
    readHash();
    if (state.repo !== before) {
      state.showAllReleases = false;
      window.scrollTo(0, 0);
    }
    if (state.repos.length) render();
    else syncControls();
  });
  // Arrow keys move between options in the segmented controls.
  document.querySelectorAll('[role="radiogroup"]').forEach((group) =>
    group.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const btns = [...group.querySelectorAll("button")];
      const i = btns.indexOf(document.activeElement);
      const next = btns[(i + (e.key === "ArrowRight" ? 1 : btns.length - 1)) % btns.length];
      next.focus();
      next.click();
    })
  );

  readHash();
  syncControls();
  load();
})();
