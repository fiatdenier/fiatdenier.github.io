// scripts/prerender.mjs
// Runs after fetch_news.mjs. Writes static files so crawlers and link-preview
// bots see real content without running JavaScript:
//   - index.html        built from index.template.html (edit the TEMPLATE, never index.html):
//                       first page of headlines, JSON-LD, recent-days links
//   - archive/YYYY-MM-DD/index.html   one page per day (UTC) of headlines
//   - archive/index.html              list of all days
//   - sitemap.xml                     homepage + archive index + every day
//   - data/archive_index.json         per-day stats (so old days survive the
//                                     21-day window of news.json)
//   - scripts/indexnow_urls.json      newly created pages, for the IndexNow ping
//
//   node scripts/prerender.mjs [path/to/news.json]
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// ---- CONFIG -------------------------------------------------------------
const SITE_URL = "https://fiatdenier.com";
const SITE_NAME = "Bitcoin Wire";
const BRAND = "Fiatdenier";   // the brand/entity name Google should associate with fiatdenier.com
const SAME_AS = [
  "https://github.com/fiatdenier",
  "https://primal.net/fiatdenier",
  "https://podcasts.apple.com/us/podcast/fiatdenier-podcast/id1896881723",
  "https://njump.me/npub1cq47m26ft2xh8c33jtapvxstsdzgy86gg35prv0gzravvk6cfaysa9sukg"
];
const OG_IMAGE = `${SITE_URL}/fiatdenier-preview.png`;
const INDEXNOW_KEY = "ec4e9fb3a1d84b7c9d02e5f1a6b83c47"; // must match /<key>.txt in repo root
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEWS_JSON = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, "data", "news.json");
const INDEX_HTML = path.join(ROOT, "index.html");                 // generated output (served by GitHub Pages)
const INDEX_TEMPLATE = path.join(ROOT, "index.template.html");    // the file YOU edit (falls back to index.html if absent)
const SITEMAP = path.join(ROOT, "sitemap.xml");
const ARCHIVE_DIR = path.join(ROOT, "archive");
const MANIFEST = path.join(ROOT, "data", "archive_index.json");
const INDEXNOW_FILE = path.join(ROOT, "scripts", "indexnow_urls.json");
const SECTIONS = 3;
const PER_SECTION = 10;     // must match articlesPerSection in index.html
const LD_ITEMS = 20;        // headlines in the homepage JSON-LD
const DAY_LD_ITEMS = 50;    // headlines in each day page's JSON-LD
const MIN_ARTICLES = 5;     // don't create a day page with fewer stories
const REFRESH_DAYS = 1;     // keep regenerating today + this many previous days
const NAV_DAYS = 7;         // recent-day links shown on the homepage
// -------------------------------------------------------------------------

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ldScript = obj =>
  `<script type="application/ld+json">\n${JSON.stringify(obj, null, 2).replace(/</g, "\\u003c")}\n</script>`;

// ---------- helpers ----------
function timeAgo(dateStr) {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(dateStr)) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} ${mins === 1 ? "min" : "mins"} ago`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h} ${h === 1 ? "hour" : "hours"} ago`;
  const d = Math.floor(h / 24);
  return `${d} ${d === 1 ? "day" : "days"} ago`;
}
const dayKey = d => new Date(d).toISOString().slice(0, 10);               // UTC date
const addDays = (key, n) => dayKey(new Date(key + "T00:00:00Z").getTime() + n * 86400000);
const longDate = key => new Date(key + "T12:00:00Z").toLocaleDateString("en-US",
  { timeZone: "UTC", weekday: "long", year: "numeric", month: "long", day: "numeric" });
const mediumDate = key => new Date(key + "T12:00:00Z").toLocaleDateString("en-US",
  { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" });
const shortDate = key => new Date(key + "T12:00:00Z").toLocaleDateString("en-US",
  { timeZone: "UTC", month: "short", day: "numeric" });
const monthLabel = key => new Date(key + "T12:00:00Z").toLocaleDateString("en-US",
  { timeZone: "UTC", year: "numeric", month: "long" });
const hhmm = d => new Date(d).toISOString().slice(11, 16) + " UTC";
const dayUrl = key => `${SITE_URL}/archive/${key}/`;

// Same ordering + de-dupe rules as paginate_news.js
function loadArticles() {
  const data = JSON.parse(fs.readFileSync(NEWS_JSON, "utf8"));
  const seen = new Set();
  return data.articles
    .filter(a => a && a.url && a.title && !isNaN(new Date(a.published_at)))
    .sort((a, b) => new Date(b.published_at) - new Date(a.published_at))
    .filter(a => {
      const key = String(a.url).split("?")[0];
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

// ---------- topics (simple keyword counts from headlines) ----------
const TOPICS = [
  ["ETFs", /\betfs?\b/i], ["Ethereum", /\b(ethereum|ether|eth)\b/i], ["Solana", /\bsolana\b|\bsol\b/i],
  ["XRP", /\b(xrp|ripple)\b/i], ["Strategy / Saylor", /\b(strategy|microstrategy|saylor)\b/i],
  ["Binance", /\bbinance\b/i], ["Coinbase", /\bcoinbase\b/i], ["Mining", /\b(mining|miners?|hashrate)\b/i],
  ["SEC", /\bsec\b/i], ["Regulation", /\b(regulat\w*|legislation|bill|lawmakers?)\b/i],
  ["Federal Reserve", /\b(fed|federal reserve|rate cuts?|inflation|powell)\b/i],
  ["Quantum", /\bquantum\b/i], ["Stablecoins", /\bstablecoins?\b|\busdt\b|\busdc\b/i],
  ["Treasuries / reserves", /\b(treasury|treasuries|reserves?)\b/i], ["Whales", /\bwhales?\b/i],
  ["Trump", /\btrump\b/i], ["Price action", /\b(price|rally|rallies|surge[sd]?|plunge[sd]?|crash\w*|drops?)\b/i],
  ["Lightning", /\blightning\b/i], ["Hacks / scams", /\b(hack\w*|exploit\w*|scam\w*|stolen)\b/i],
];
function dayStats(list) {
  const src = {};
  list.forEach(a => { src[a.source] = (src[a.source] || 0) + 1; });
  const topics = TOPICS
    .map(([label, re]) => [label, list.filter(a => re.test(a.title)).length])
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  return {
    count: list.length,
    sources: Object.keys(src).length,
    topSources: Object.entries(src).sort((a, b) => b[1] - a[1]).slice(0, 5),
    topics,
    lastmod: new Date(list[0].published_at).toISOString(), // list is newest-first
  };
}
const topicText = topics => topics.map(([l, n]) => `${l} (${n})`).join(", ");

// ---------- homepage pieces ----------
function buildColumns(articles) {
  const page = articles.slice(0, SECTIONS * PER_SECTION);
  const cols = Array.from({ length: SECTIONS }, () => []);
  page.forEach((a, i) => cols[i % SECTIONS].push({ a, i }));
  return cols.map(col =>
    `<section class="col">` +
    col.map(({ a, i }) =>
      `<a href="${esc(a.url)}"${i === 0 ? ' class="big"' : ""}>` +
      `<span class="headline">${esc(a.title)}</span>` +
      `<span class="meta">${esc(a.source)} • ${timeAgo(a.published_at)}</span></a>`
    ).join("") +
    `</section>`
  ).join("\n");
}

function buildHomeJsonLd(articles) {
  const newest = new Date(articles[0].published_at).toISOString();
  return ldScript({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite", "@id": `${SITE_URL}/#website`, url: `${SITE_URL}/`, name: BRAND,
        alternateName: ["fiatdenier.com", `${BRAND} ${SITE_NAME}`, SITE_NAME],
        description: "A live feed of the last 24 hours of Bitcoin news with a real-time BTC/USD price ticker.",
        inLanguage: "en",
        publisher: { "@id": `${SITE_URL}/#org` }
      },
      {
        "@type": "Organization", "@id": `${SITE_URL}/#org`, name: BRAND, url: `${SITE_URL}/`,
        logo: `${SITE_URL}/favicon/apple-touch-icon.png`,
        sameAs: SAME_AS
      },
      {
        "@type": "CollectionPage", "@id": `${SITE_URL}/#feed`, url: `${SITE_URL}/`,
        name: `${SITE_NAME} - Latest Bitcoin News`, isPartOf: { "@id": `${SITE_URL}/#website` },
        dateModified: newest,
        mainEntity: {
          "@type": "ItemList", itemListOrder: "https://schema.org/ItemListOrderDescending",
          numberOfItems: Math.min(LD_ITEMS, articles.length),
          itemListElement: articles.slice(0, LD_ITEMS).map((a, i) => ({
            "@type": "ListItem", position: i + 1, url: a.url, name: a.title
          }))
        }
      }
    ]
  });
}

function buildArchiveNav(keysDesc) {
  const links = keysDesc.slice(0, NAV_DAYS)
    .map(k => `<a href="/archive/${k}/">${esc(shortDate(k))}</a>`);
  links.push(`<a href="/archive/">All days</a>`);
  return links.join("\n");
}

// ---------- archive pages ----------
const CSS = `:root{--o:#f7931a;--bg:#101010;--card:#222;--line:#2f2f2f;--mut:#888;--red:#ef4444}
*{box-sizing:border-box}
html{background:var(--bg)}
body{margin:0;color:#eee;font:16px/1.5 'Roboto',system-ui,-apple-system,Segoe UI,sans-serif;min-height:100vh;position:relative;
background:radial-gradient(40% 35% at 18% 6%,rgba(247,147,26,.30),transparent 70%),radial-gradient(34% 30% at 88% 4%,rgba(255,176,77,.16),transparent 70%),var(--bg)}
body::after{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background-image:radial-gradient(rgba(255,255,255,.08) 1px,transparent 1.6px);background-size:28px 28px;-webkit-mask-image:linear-gradient(to bottom,#000,transparent 80%);mask-image:linear-gradient(to bottom,#000,transparent 80%)}
::selection{background:var(--o);color:#111}
a{color:var(--o);text-decoration:none}a:hover{text-decoration:underline}
a:focus-visible{outline:2px solid var(--o);outline-offset:2px}
.wrap{max-width:900px;margin:0 auto;padding:20px}
.top{display:flex;flex-direction:column;align-items:center;text-align:center;padding:26px 0 18px}
.top .logo{margin:0;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:12px;font-size:inherit}
.brand{font-family:'Space Grotesk','Roboto',sans-serif;font-weight:700;letter-spacing:.14em;font-size:clamp(1.8rem,6vw,2.6rem);text-shadow:0 0 28px rgba(247,147,26,.45)}
.brand:hover{text-decoration:none}
.live-badge{display:inline-flex;align-items:center;gap:6px;font-family:'JetBrains Mono',monospace;font-size:.7rem;font-weight:700;letter-spacing:.15em;color:var(--red);border:1px solid rgba(239,68,68,.5);background:rgba(239,68,68,.1);padding:3px 10px;border-radius:999px}
.live-badge i{width:7px;height:7px;border-radius:50%;background:var(--red);animation:pulse 1.5s infinite}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.3}}
.tag{margin:6px 0 14px;color:#888;letter-spacing:.04em}
.cta{display:inline-block;padding:10px 24px;background:var(--o);color:#111!important;font-weight:700;border-radius:999px;box-shadow:0 4px 20px rgba(247,147,26,.3);transition:transform .15s ease,box-shadow .15s ease}
.cta:hover{transform:translateY(-2px);box-shadow:0 8px 28px rgba(247,147,26,.5);text-decoration:none}
.rule{height:1px;width:min(640px,80%);margin:22px auto 0;background:linear-gradient(90deg,transparent,rgba(247,147,26,.6),transparent)}
h1.page{font-family:'Space Grotesk','Roboto',sans-serif;font-size:clamp(1.5rem,5vw,2.2rem);margin:26px 0 8px;line-height:1.2}
.lede{color:#bbb;margin:0 0 6px}.topics{color:var(--mut);font-size:.9rem;margin:0 0 20px}
.crumbs{color:var(--mut);font-size:.85rem;margin-top:18px}
ul.list{list-style:none;margin:20px 0;padding:0}
ul.list li{background:var(--card);border:1px solid var(--line);border-radius:12px;margin-bottom:12px;padding:14px 16px;transition:transform .15s ease,border-color .15s ease,box-shadow .15s ease}
ul.list li:hover{transform:translateY(-2px);border-color:var(--o);box-shadow:0 8px 26px rgba(247,147,26,.18)}
ul.list li a{font-weight:700;display:block}
ul.list li a:hover{color:#ffb04d;text-decoration:none}
.meta{display:block;color:var(--mut);font-family:'JetBrains Mono',monospace;font-size:.72rem;margin-top:4px;text-transform:uppercase;letter-spacing:.06em}
.pager{display:flex;justify-content:space-between;gap:12px;margin:24px 0;flex-wrap:wrap}
.pager a{border:1px solid rgba(247,147,26,.4);border-radius:999px;padding:8px 20px;font-weight:700;transition:background .15s ease,color .15s ease}
.pager a:hover{background:var(--o);color:#111;text-decoration:none}
h2{font-family:'Space Grotesk','Roboto',sans-serif;font-size:1.15rem;margin:30px 0 8px;color:#ccc}
footer{border-top:1px solid #2a2a2a;margin-top:34px;padding:22px 0 50px;color:#666;font-size:.85rem;text-align:center}
footer nav{display:flex;flex-wrap:wrap;justify-content:center;gap:8px 16px;margin-bottom:12px}
footer nav a{padding:8px 20px;border:1px solid rgba(247,147,26,.4);border-radius:999px;font-weight:700;transition:background .15s ease,color .15s ease}
footer nav a:hover{background:var(--o);color:#111;text-decoration:none}
@media (prefers-reduced-motion:reduce){.live-badge i{animation:none}ul.list li,.cta,.pager a,footer nav a{transition:none}ul.list li:hover,.cta:hover{transform:none}}`;

function shell({ title, desc, canonical, jsonld, body }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canonical)}">
<meta name="theme-color" content="#1a1a1a">
<meta name="robots" content="index, follow, max-image-preview:large">
<link rel="icon" type="image/png" href="/favicon/favicon-96x96.png" sizes="96x96">
<link rel="icon" type="image/svg+xml" href="/favicon/favicon.svg">
<link rel="shortcut icon" href="/favicon/favicon.ico">
<link rel="apple-touch-icon" sizes="180x180" href="/favicon/apple-touch-icon.png">
<link rel="alternate" type="application/rss+xml" title="${SITE_NAME} RSS" href="/rss.xml">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${BRAND}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${OG_IMAGE}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${OG_IMAGE}">
${jsonld}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;700&family=Space+Grotesk:wght@700&family=JetBrains+Mono:wght@500;700&display=swap" rel="stylesheet">
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
<header class="top">
<div class="logo"><a class="brand" href="/">BITCOIN WIRE</a><span class="live-badge"><i></i>LIVE</span></div>
<p class="tag">The last 24 hours of Bitcoin news, live.</p>
<a class="cta" href="/">See the live feed &amp; BTC price →</a>
<div class="rule"></div>
</header>
${body}
<footer><nav aria-label="Links"><a href="/">Live feed</a><a href="/archive/">All days</a><a href="/rss.xml">RSS</a></nav>
<div>Headlines link to their original publishers. Not financial advice.</div></footer>
</div>
</body>
</html>
`;
}

function buildDayPage(key, list, stat, prevKey, nextKey) {
  const date = longDate(key);
  const title = `Bitcoin News for ${mediumDate(key)} | ${BRAND} ${SITE_NAME}`;
  const desc = `${stat.count} Bitcoin news headlines from ${stat.sources} publishers on ${mediumDate(key)}.` +
    (stat.topics.length ? ` Topics: ${topicText(stat.topics.slice(0, 3))}.` : "");
  const canonical = dayUrl(key);

  const jsonld = ldScript({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: SITE_NAME, item: `${SITE_URL}/` },
          { "@type": "ListItem", position: 2, name: "Archive", item: `${SITE_URL}/archive/` },
          { "@type": "ListItem", position: 3, name: mediumDate(key), item: canonical }
        ]
      },
      {
        "@type": "CollectionPage", "@id": canonical, url: canonical, name: title, description: desc,
        isPartOf: { "@id": `${SITE_URL}/#website` }, inLanguage: "en", dateModified: stat.lastmod,
        mainEntity: {
          "@type": "ItemList", itemListOrder: "https://schema.org/ItemListOrderDescending",
          numberOfItems: Math.min(DAY_LD_ITEMS, list.length),
          itemListElement: list.slice(0, DAY_LD_ITEMS).map((a, i) => ({
            "@type": "ListItem", position: i + 1, url: a.url, name: a.title
          }))
        }
      }
    ]
  });

  const items = list.map(a =>
    `<li><a href="${esc(a.url)}" rel="noopener">${esc(a.title)}</a>` +
    `<span class="meta">${esc(a.source)} • <time datetime="${new Date(a.published_at).toISOString()}">${hhmm(a.published_at)}</time></span></li>`
  ).join("\n");

  const srcLine = stat.topSources.map(([s, n]) => `${esc(s)} (${n})`).join(", ");
  const body = `
<div class="crumbs"><a href="/">Home</a> › <a href="/archive/">Archive</a> › ${esc(mediumDate(key))}</div>
<h1 class="page">Bitcoin News: ${esc(date)}</h1>
<p class="lede">${stat.count} Bitcoin headlines from ${stat.sources} publishers were published on ${esc(date)} (UTC). Most active sources: ${srcLine}.</p>
${stat.topics.length ? `<p class="topics">Topics in the headlines: ${esc(topicText(stat.topics))}.</p>` : ""}
<nav class="pager" aria-label="Day navigation">
${prevKey ? `<a href="/archive/${prevKey}/" rel="prev">← ${esc(shortDate(prevKey))}</a>` : "<span></span>"}
${nextKey ? `<a href="/archive/${nextKey}/" rel="next">${esc(shortDate(nextKey))} →</a>` : `<a href="/">Live feed →</a>`}
</nav>
<h2>Headlines, newest first</h2>
<ul class="list">
${items}
</ul>
<nav class="pager" aria-label="Day navigation">
${prevKey ? `<a href="/archive/${prevKey}/" rel="prev">← ${esc(shortDate(prevKey))}</a>` : "<span></span>"}
${nextKey ? `<a href="/archive/${nextKey}/" rel="next">${esc(shortDate(nextKey))} →</a>` : `<a href="/">Live feed →</a>`}
</nav>`;
  return shell({ title, desc, canonical, jsonld, body });
}

function buildArchiveIndex(keysDesc, manifest) {
  const title = `Bitcoin News Archive - Day by Day | ${BRAND} ${SITE_NAME}`;
  const desc = `Browse the ${SITE_NAME} archive: Bitcoin news headlines from crypto publishers, one page per day.`;
  const canonical = `${SITE_URL}/archive/`;
  const jsonld = ldScript({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: SITE_NAME, item: `${SITE_URL}/` },
          { "@type": "ListItem", position: 2, name: "Archive", item: canonical }
        ]
      },
      {
        "@type": "CollectionPage", "@id": canonical, url: canonical, name: title, description: desc,
        isPartOf: { "@id": `${SITE_URL}/#website` }, inLanguage: "en",
        mainEntity: {
          "@type": "ItemList", numberOfItems: keysDesc.length,
          itemListElement: keysDesc.slice(0, 100).map((k, i) => ({
            "@type": "ListItem", position: i + 1, url: dayUrl(k), name: `Bitcoin News for ${mediumDate(k)}`
          }))
        }
      }
    ]
  });

  let html = "";
  let month = "";
  for (const k of keysDesc) {
    const m = monthLabel(k);
    if (m !== month) {
      if (month) html += "</ul>\n";
      html += `<h2>${esc(m)}</h2>\n<ul class="list">\n`;
      month = m;
    }
    const st = manifest[k];
    html += `<li><a href="/archive/${k}/">${esc(longDate(k))}</a>` +
      `<span class="meta">${st.count} stories • ${st.sources} sources` +
      `${st.topics?.length ? " • " + esc(topicText(st.topics.slice(0, 3))) : ""}</span></li>\n`;
  }
  if (month) html += "</ul>\n";

  const body = `
<div class="crumbs"><a href="/">Home</a> › Archive</div>
<h1 class="page">Bitcoin News Archive</h1>
<p class="lede">Every day's Bitcoin headlines from ${SITE_NAME}, collected from crypto news publishers and listed newest first. Pick a day to see what was in the news.</p>
${html}`;
  return shell({ title, desc, canonical, jsonld, body });
}

// ---------- file helpers ----------
function writeIfChanged(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === content) return false;
  fs.writeFileSync(file, content);
  return true;
}
function swap(html, tag, replacement) {
  const re = new RegExp(`(<!--${tag}_START-->)[\\s\\S]*?(<!--${tag}_END-->)`);
  if (!re.test(html)) throw new Error(`Marker <!--${tag}_START--> / <!--${tag}_END--> not found in index.html`);
  return html.replace(re, (_, a, b) => `${a}\n${replacement}\n${b}`);
}

// ---------- main ----------
function main() {
  const articles = loadArticles();
  if (!articles.length) { console.log("⚠️ No articles, leaving files untouched."); return; }

  // Group by UTC day
  const byDay = {};
  for (const a of articles) (byDay[dayKey(a.published_at)] ||= []).push(a);

  const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, "utf8")) : {};
  const today = dayKey(Date.now());
  const refreshFrom = addDays(today, -REFRESH_DAYS);
  const windowStartDay = dayKey(articles[articles.length - 1].published_at); // first day may be partial

  // Decide which days to (re)write
  const toWrite = [];
  const created = [];
  for (const [key, list] of Object.entries(byDay)) {
    if (list.length < MIN_ARTICLES) continue;
    const isNew = !manifest[key];
    const recent = key >= refreshFrom;
    if (isNew && !recent && key === windowStartDay) continue; // partial edge-of-window day
    if (isNew || recent) {
      manifest[key] = dayStats(list);
      toWrite.push(key);
      if (isNew) created.push(key);
    }
  }

  const keysAsc = Object.keys(manifest).sort();
  const keysDesc = [...keysAsc].reverse();

  // Day pages
  let dayChanged = 0;
  for (const key of toWrite) {
    const i = keysAsc.indexOf(key);
    const html = buildDayPage(key, byDay[key], manifest[key], keysAsc[i - 1], keysAsc[i + 1]);
    if (writeIfChanged(path.join(ARCHIVE_DIR, key, "index.html"), html)) dayChanged++;
  }
  // Day just before the newest refreshed one may need its "next" link fixed
  if (toWrite.length) {
    const first = keysAsc.indexOf(toWrite.sort()[0]);
    const prev = keysAsc[first - 1];
    if (prev && byDay[prev] && !toWrite.includes(prev) && fs.existsSync(path.join(ARCHIVE_DIR, prev, "index.html"))) {
      const i = keysAsc.indexOf(prev);
      writeIfChanged(path.join(ARCHIVE_DIR, prev, "index.html"),
        buildDayPage(prev, byDay[prev], manifest[prev], keysAsc[i - 1], keysAsc[i + 1]));
    }
  }

  // Archive index + manifest
  writeIfChanged(path.join(ARCHIVE_DIR, "index.html"), buildArchiveIndex(keysDesc, manifest));
  writeIfChanged(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");

  // Homepage
  let html = fs.readFileSync(fs.existsSync(INDEX_TEMPLATE) ? INDEX_TEMPLATE : INDEX_HTML, "utf8");
  html = swap(html, "NEWS", buildColumns(articles));
  html = swap(html, "JSONLD", buildHomeJsonLd(articles));
  html = swap(html, "ARCHIVE_NAV", buildArchiveNav(keysDesc));
  writeIfChanged(INDEX_HTML, html);

  // Sitemap
  const newest = new Date(articles[0].published_at).toISOString();
  const urls = [
    { loc: `${SITE_URL}/`, lastmod: newest, freq: "hourly", pri: "1.0" },
    { loc: `${SITE_URL}/archive/`, lastmod: newest, freq: "daily", pri: "0.8" },
    ...keysDesc.map(k => ({ loc: dayUrl(k), lastmod: manifest[k].lastmod, freq: k >= refreshFrom ? "hourly" : "never", pri: "0.6" }))
  ];
  writeIfChanged(SITEMAP,
`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url>
    <loc>${u.loc}</loc>
    <lastmod>${u.lastmod}</lastmod>
    <changefreq>${u.freq}</changefreq>
    <priority>${u.pri}</priority>
  </url>`).join("\n")}
</urlset>
`);

  // IndexNow: only newly created pages (+ archive index), so we never spam it
  if (created.length) {
    const urlList = [...created.map(dayUrl), `${SITE_URL}/archive/`];
    fs.writeFileSync(INDEXNOW_FILE, JSON.stringify({
      host: new URL(SITE_URL).host, key: INDEXNOW_KEY,
      keyLocation: `${SITE_URL}/${INDEXNOW_KEY}.txt`, urlList
    }, null, 2));
  } else if (fs.existsSync(INDEXNOW_FILE)) {
    fs.unlinkSync(INDEXNOW_FILE);
  }

  console.log(`✅ Home: ${Math.min(articles.length, SECTIONS * PER_SECTION)} headlines | ` +
    `archive: ${keysDesc.length} days (${created.length} new, ${dayChanged} page(s) rewritten) | sitemap: ${urls.length} URLs`);
}

try { main(); } catch (e) { console.error("❌ prerender failed:", e.message); process.exit(1); }
