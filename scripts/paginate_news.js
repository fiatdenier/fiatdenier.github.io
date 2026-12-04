// /scripts/paginate_news.js
export function paginateNews(config) {
  const {
    jsonPath,
    articlesPerSection = 10,
    sections = 3,
    updatedElemId,
    appElemId,
    prevBtnId,
    nextBtnId,
    pageInfoId,
    statsElemId,   // optional: element that shows "N stories in the last 24 hours"
    stripElemId,   // optional: headline ticker-tape container
    stripTrackId,  // optional: scrolling track inside the strip
  } = config;

  const HOUR = 3600000;
  const NEW_WINDOW_MIN = 60; // stories newer than this get a NEW badge

  let articles = [];
  let currentPage = 1;

  // Feed titles are third-party text: never inject them as raw HTML.
  function esc(str) {
    return String(str ?? "").replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }

  function minutesAgo(dateStr) {
    return Math.max(0, Math.floor((Date.now() - new Date(dateStr)) / 60000));
  }

  function updateTimestamp() {
    const el = document.getElementById(updatedElemId);
    if (!el) return;

    const timeString = new Date().toLocaleTimeString("en-US", {
      timeZone: "America/New_York",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      hour12: true
    });

    el.textContent = `Updated ${timeString} EST`;
  }

  function timeAgo(dateStr) {
    const mins = minutesAgo(dateStr);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins} ${mins === 1 ? "min" : "mins"} ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
    const days = Math.floor(hours / 24);
    return `${days} ${days === 1 ? "day" : "days"} ago`;
  }

  function renderStats() {
    const el = document.getElementById(statsElemId);
    if (!el) return;
    const recent = articles.filter(a => Date.now() - new Date(a.published_at) <= 24 * HOUR);
    const sources = new Set(recent.map(a => a.source)).size;
    el.textContent = recent.length
      ? `${recent.length} stories from ${sources} sources in the last 24 hours`
      : `${articles.length} recent stories`;
  }

  function renderStrip() {
    const strip = document.getElementById(stripElemId);
    const track = document.getElementById(stripTrackId);
    if (!strip || !track || !articles.length) return;
    const top = articles.slice(0, 12);
    const build = hidden => top.map(a =>
      `<a href="${esc(a.url)}"${hidden ? ' tabindex="-1" aria-hidden="true"' : ""}><b>${esc(a.source)}</b>${esc(a.title)}</a>`
    ).join("");
    // Rendered twice so the CSS animation can loop seamlessly
    track.innerHTML = build(false) + build(true);
    strip.hidden = false;
  }

  function renderPage(page) {
    const perPage = articlesPerSection * sections;
    const pageArticles = articles.slice((page - 1) * perPage, page * perPage);
    const app = document.getElementById(appElemId);
    if (!app) return;
    app.innerHTML = "";

    const cols = Array.from({ length: sections }, () => []);
    pageArticles.forEach((a, i) => cols[i % sections].push({ a, i }));

    cols.forEach(col => {
      const sec = document.createElement("section");
      sec.className = "col";
      col.forEach(({ a, i }) => {
        const link = document.createElement("a");
        link.href = a.url;
        // Lead story: newest article on the first page only
        if (page === 1 && i === 0) link.className = "big";
        const isNew = minutesAgo(a.published_at) < NEW_WINDOW_MIN;
        link.innerHTML =
          `<span class="headline">${esc(a.title)}</span>` +
          `<span class="meta">${esc(a.source)} • ${timeAgo(a.published_at)}` +
          `${isNew ? ' <span class="badge-new">NEW</span>' : ""}</span>`;
        sec.appendChild(link);
      });
      app.appendChild(sec);
    });
    updatePagination();
  }

  function updatePagination() {
    const total = Math.ceil(articles.length / (articlesPerSection * sections));
    const p = document.getElementById(prevBtnId);
    const n = document.getElementById(nextBtnId);
    const i = document.getElementById(pageInfoId);
    if (p) p.disabled = currentPage === 1;
    if (n) n.disabled = currentPage === total || total === 0;
    if (i) i.textContent = `Page ${currentPage} of ${total || 1}`;
  }

  async function init() {
    try {
      const res = await fetch(jsonPath);
      const data = await res.json();

      // Sort newest first, then drop repeats of the same story URL
      // (ignoring ?utm_... tracking params). Keeps the newest copy.
      const seen = new Set();
      articles = data.articles
        .sort((a, b) => new Date(b.published_at) - new Date(a.published_at))
        .filter(a => {
          const key = String(a.url).split("?")[0];
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });

      document.getElementById(nextBtnId).onclick = () => { currentPage++; renderPage(currentPage); window.scrollTo(0, 0); };
      document.getElementById(prevBtnId).onclick = () => { currentPage--; renderPage(currentPage); window.scrollTo(0, 0); };

      renderPage(currentPage);
      renderStats();
      renderStrip();
      updateTimestamp();
    } catch (e) { console.error("Load failed", e); }
  }
  init();
}
