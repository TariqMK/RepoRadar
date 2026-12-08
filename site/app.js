// RepoRadar dashboard: loads data/index.json and each repo file, then draws totals, the traffic chart and the repo table.
// Requires Chart.js (vendor/chart.umd.min.js). All dates are UTC.

(() => {
  "use strict";

  // ---------- Constants ----------
  const RANGES = { "7d": 7, "30d": 30, "90d": 90, all: null };
  const RANGE_NAMES = { "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", all: "All time" };
  const METRICS = {
    views: { label: "Views", uniques: "Daily visitors", rank: "Most viewed" },
    clones: { label: "Clones", uniques: "Daily cloners", rank: "Most cloned" },
  };
  const css = getComputedStyle(document.documentElement);
  const C = {
    brass: css.getPropertyValue("--brass").trim(),
    text: css.getPropertyValue("--text").trim(),
    text2: css.getPropertyValue("--text-2").trim(),
    text3: css.getPropertyValue("--text-3").trim(),
    card: css.getPropertyValue("--card").trim(),
    raised: css.getPropertyValue("--raised").trim(),
    line: "rgba(212, 208, 200, 0.08)",
    grid: "rgba(212, 208, 200, 0.06)",
    mono: css.getPropertyValue("--mono").trim(),
    sans: css.getPropertyValue("--sans").trim(),
  };

  const state = {
    range: "30d",
    metric: "views",
    sort: { key: "views", dir: -1 },
    index: null,
    repos: [],
    earliest: null,
    latest: null,
    partialDay: null,
    chart: null,
  };

  const $ = (sel) => document.querySelector(sel);
  const nf = new Intl.NumberFormat("en-GB");
  const fmt = (n) => (n == null ? "–" : nf.format(n));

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
  const shortDate = (iso) =>
    new Date(toMs(iso)).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const longDate = (iso) =>
    new Date(toMs(iso)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const weekdayDate = (iso) =>
    new Date(toMs(iso)).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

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
  function period() {
    const n = RANGES[state.range];
    const end = state.latest;
    if (n == null) return { start: state.earliest, end, days: daysBetween(state.earliest, end) + 1, prev: null, clamped: false };
    const wantStart = addDays(end, -(n - 1));
    const start = wantStart < state.earliest ? state.earliest : wantStart;
    const prevStart = addDays(wantStart, -n);
    // Compare like with like: today's unfinished day is left out, and the previous window is cut to the same length.
    const cmpEnd = state.partialDay === end && n > 1 ? addDays(end, -1) : end;
    const len = daysBetween(wantStart, cmpEnd);
    const prev =
      prevStart >= state.earliest
        ? { start: prevStart, end: addDays(prevStart, len), cmpEnd }
        : null;
    return { start, end, days: n, prev, clamped: start !== wantStart };
  }

  function sumTraffic(repo, metric, field, a, b) {
    let total = 0;
    const series = repo[metric] || {};
    for (const d in series) if (d >= a && d <= b) total += series[d][field] || 0;
    return total;
  }

  function snapshotAt(series, d) {
    let best = null;
    for (const k in series || {}) if (k <= d && (!best || k > best)) best = k;
    return best ? series[best] : null;
  }

  const starsAt = (repo, d) => {
    const s = snapshotAt(repo.stats, d);
    return s ? s.stars : null;
  };

  function downloadsAt(repo, d) {
    if (!repo.stats || !snapshotAt(repo.stats, d)) return null; // Not tracked yet on that date
    const snap = snapshotAt(repo.downloads, d);
    if (!snap) return 0;
    let total = 0;
    for (const tag in snap) for (const asset in snap[tag]) total += snap[tag][asset];
    return total;
  }

  // Change within the period for a cumulative counter. Null when there is no baseline before the period.
  function gained(fn, repo, p) {
    const base = fn(repo, addDays(p.start, -1));
    const now = fn(repo, p.end);
    if (base == null || now == null) return null;
    return now - base;
  }

  function repoRow(repo, p) {
    const days = eachDay(p.start, p.end);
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
      spark: days.map((d) => (v[d] ? v[d].count : 0)),
    };
  }

  // ---------- Rendering ----------
  function render() {
    const p = period();
    const rows = state.repos.map((r) => repoRow(r, p));
    renderHeader(p);
    renderStats(p, rows);
    renderChart(p);
    renderRank(rows);
    renderTable(rows);
    syncControls();
  }

  function renderHeader(p) {
    const since = state.index.data_since;
    $("#title").textContent = RANGE_NAMES[state.range];
    const count = state.repos.length;
    const span = `${shortDate(p.start)} – ${shortDate(p.end)}`;
    let sub = `${count} public ${count === 1 ? "repo" : "repos"} by ${state.index.user} · ${span}`;
    if (p.clamped) sub += ` · ${p.days > 0 ? daysBetween(p.start, p.end) + 1 : 0} days of history so far`;
    $("#subtitle").textContent = sub;
    const day = daysBetween(since, toIso(Date.now())) + 1;
    const stamp = $("#stamp");
    stamp.textContent = `Logged since ${longDate(since)} · day ${day}`;
    stamp.title = "Daily snapshots start on this date. Traffic from the 14 days before it came from GitHub's own window.";
    stamp.hidden = false;
    document.title = `RepoRadar · ${RANGE_NAMES[state.range]}`;
    $("#footer-note").textContent = `Collected each day from the GitHub API. Public repos only. Last update ${
      state.index.last_run ? state.index.last_run.replace("T", " ").slice(0, 16) + " UTC" : "unknown"
    }.`;
  }

  function changeText(cur, prevVal, p) {
    if (!p.prev) return `<span>No earlier data to compare</span>`;
    const label = `vs previous ${p.days} days`;
    if (prevVal === 0 && cur === 0) return `<b class="flat">No change</b> ${label}`;
    if (prevVal === 0) return `<b class="up">Up from 0</b> ${label}`;
    const pct = Math.round(((cur - prevVal) / prevVal) * 100);
    const cls = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
    const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
    return `<b class="${cls}">${sign}${Math.abs(pct)}%</b> ${label}`;
  }

  function gainedText(rows, key, p) {
    const known = rows.filter((r) => r[key] != null);
    if (!known.length) return `<span>Tracked from ${longDate(state.index.data_since)}</span>`;
    const g = known.reduce((s, r) => s + r[key], 0);
    const cls = g > 0 ? "up" : g < 0 ? "down" : "flat";
    const sign = g > 0 ? "+" : g < 0 ? "−" : "";
    return `<b class="${cls}">${sign}${fmt(Math.abs(g))}</b> in ${RANGES[state.range] ? `${p.days} days` : "all time"}`;
  }

  function renderStats(p, rows) {
    const total = (k) => rows.reduce((s, r) => s + r[k], 0);
    const sumAll = (metric, field, a, b) => state.repos.reduce((s, r) => s + sumTraffic(r, metric, field, a, b), 0);
    const compare = (metric, field) =>
      p.prev
        ? changeText(sumAll(metric, field, p.start, p.prev.cmpEnd), sumAll(metric, field, p.prev.start, p.prev.end), p)
        : changeText(0, 0, p);

    const cards = [
      { label: "Views", value: total("views"), change: compare("views", "count"), lead: true },
      { label: "Daily visitors", value: total("uniques"), change: compare("views", "uniques") },
      { label: "Clones", value: total("clones"), change: compare("clones", "count") },
      { label: "Stars", value: total("stars"), change: gainedText(rows, "starsGained", p) },
      { label: "Downloads", value: total("downloads"), change: gainedText(rows, "downloadsGained", p) },
      referredCard(p),
    ];
    $("#stats").innerHTML = cards
      .map(
        (c) => `<div class="stat${c.lead ? " lead" : ""}"${c.title ? ` title="${esc(c.title)}"` : ""}>
          <span class="stat-label">${c.label}</span>
          <span class="stat-value">${fmt(c.value)}</span>
          <span class="stat-change">${c.change}</span>
        </div>`
      )
      .join("");
  }

  // Views that arrived from a link on another site. GitHub only gives a 14-day total (top 10 sites per repo),
  // so this card always covers the 14 days up to the end of the period, whatever range is selected.
  function referredCard(p) {
    const own = new Set(["github.com"]);
    let referred = 0;
    let have = false;
    for (const r of state.repos) {
      const list = snapshotAt(r.referrers, p.end);
      if (!list) continue;
      have = true;
      for (const ref of list) if (!own.has(String(ref.referrer).toLowerCase())) referred += ref.count || 0;
    }
    const from = addDays(p.end, -13);
    const views14 = state.repos.reduce((s, r) => s + sumTraffic(r, "views", "count", from, p.end), 0);
    const share = views14 ? Math.round((referred / views14) * 100) : 0;
    return {
      label: "From other sites",
      value: have ? referred : null,
      change: have ? `<b class="flat">${share}%</b> of views in the last 14 days` : `<span>No referrer data yet</span>`,
      title: "Views that came from a link on another site, such as a search engine or your project pages. Visits from github.com are not counted.",
    };
  }

  // Draws a vertical hairline at the hovered day.
  const crosshair = {
    id: "crosshair",
    afterDatasetsDraw(chart) {
      const active = chart.tooltip && chart.tooltip.getActiveElements();
      if (!active || !active.length) return;
      const x = active[0].element.x;
      const { top, bottom } = chart.chartArea;
      const ctx = chart.ctx;
      ctx.save();
      ctx.strokeStyle = "rgba(212, 208, 200, 0.22)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, top);
      ctx.lineTo(Math.round(x) + 0.5, bottom);
      ctx.stroke();
      ctx.restore();
    },
  };

  function chartData(p) {
    const days = eachDay(p.start, p.end);
    const m = state.metric;
    const count = days.map((d) => state.repos.reduce((s, r) => s + ((r[m] || {})[d]?.count || 0), 0));
    const uniq = days.map((d) => state.repos.reduce((s, r) => s + ((r[m] || {})[d]?.uniques || 0), 0));
    return { days, count, uniq };
  }

  function renderChart(p) {
    const { days, count, uniq } = chartData(p);
    const meta = METRICS[state.metric];
    const partialIdx = state.partialDay ? days.indexOf(state.partialDay) : -1;
    const dashPartial = (ctx) => (partialIdx > 0 && ctx.p1DataIndex === partialIdx ? [4, 4] : undefined);

    $("#chart-title").textContent = `${meta.label} per day`;
    $("#legend").innerHTML =
      `<li style="color:${C.brass}"><i></i><span style="color:${C.text2}">${meta.label}</span></li>` +
      `<li style="color:${C.text3}"><i></i><span>${meta.uniques}</span></li>` +
      (partialIdx > 0 ? `<li class="dashed"><i></i><span>Today, still counting</span></li>` : "");

    const datasets = [
      {
        label: meta.label,
        data: count,
        borderColor: C.brass,
        backgroundColor: "rgba(201, 169, 110, 0.10)",
        fill: "origin",
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 4,
        pointHoverBackgroundColor: C.brass,
        pointHoverBorderColor: C.card,
        pointHoverBorderWidth: 2,
        cubicInterpolationMode: "monotone",
        segment: { borderDash: dashPartial },
        order: 1,
      },
      {
        label: meta.uniques,
        data: uniq,
        borderColor: C.text3,
        backgroundColor: "transparent",
        fill: false,
        borderWidth: 1.5,
        pointRadius: 0,
        pointHoverRadius: 3.5,
        pointHoverBackgroundColor: C.text2,
        pointHoverBorderColor: C.card,
        pointHoverBorderWidth: 2,
        cubicInterpolationMode: "monotone",
        segment: { borderDash: dashPartial },
        order: 2,
      },
    ];
    const label = `${meta.label} per day, ${shortDate(p.start)} to ${shortDate(p.end)}. Total ${fmt(
      count.reduce((a, b) => a + b, 0)
    )}.`;
    $("#chart").setAttribute("aria-label", label);

    if (state.chart) {
      state.chart.data.labels = days;
      state.chart.data.datasets = datasets;
      state.chart.update();
      return;
    }

    Chart.defaults.font.family = C.mono;
    Chart.defaults.font.size = 11;
    Chart.defaults.color = C.text3;

    state.chart = new Chart($("#chart"), {
      type: "line",
      data: { labels: days, datasets },
      plugins: [crosshair],
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 360, easing: "easeOutQuart" },
        interaction: { mode: "index", intersect: false },
        layout: { padding: { top: 4, right: 4 } },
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
            borderColor: "rgba(212, 208, 200, 0.14)",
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
            },
          },
        },
      },
    });
  }

  function renderRank(rows) {
    const m = state.metric;
    const top = rows.filter((r) => r[m] > 0).sort((a, b) => b[m] - a[m]).slice(0, 8);
    $("#rank-title").textContent = METRICS[m].rank;
    if (!top.length) {
      $("#rank").innerHTML = `<li class="rank-empty">No ${METRICS[m].label.toLowerCase()} in this period</li>`;
      return;
    }
    const max = top[0][m];
    $("#rank").innerHTML = top
      .map(
        (r, i) => `<li>
          <span class="pos">${i + 1}</span>
          <a class="name" href="${esc(r.repo.meta?.html_url || "#")}">${esc(r.name)}</a>
          <span class="val">${fmt(r[m])}</span>
          <span class="bar"><span style="width:${Math.max((r[m] / max) * 100, 2).toFixed(1)}%"></span></span>
        </li>`
      )
      .join("");
  }

  function sparkline(values) {
    const w = 112;
    const h = 28;
    const max = Math.max(...values, 1);
    const n = values.length;
    if (n < 2) return "";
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
        const lang = r.repo.stats ? snapshotAt(r.repo.stats, state.latest)?.language : null;
        const subtitle = [lang, meta.description].filter(Boolean).join(" · ");
        return `<tr>
          <td class="col-name"><div class="repo-name">
            <a href="${esc(meta.html_url || "#")}">${esc(r.name)}</a>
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

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  // ---------- Controls ----------
  function syncControls() {
    document.querySelectorAll("[data-range]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.range === state.range)));
    document.querySelectorAll("[data-metric]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.metric === state.metric)));
  }

  function readHash() {
    const h = location.hash.replace("#", "");
    if (h in RANGES) state.range = h;
  }

  document.querySelectorAll("[data-range]").forEach((b) =>
    b.addEventListener("click", () => {
      state.range = b.dataset.range;
      history.replaceState(null, "", "#" + state.range);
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
