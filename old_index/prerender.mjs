// scripts/prerender.mjs
// Bakes the first page of headlines, JSON-LD and sitemap into static files so
// crawlers and link-preview bots see real content without running JavaScript.
// Run after fetch_news.mjs:   node scripts/prerender.mjs
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// ---- CONFIG -------------------------------------------------------------
const SITE_URL = "https://fiatdenier.com";
const SITE_NAME = "Bitcoin Wire";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEWS_JSON = path.join(ROOT, "data", "news.json");
const INDEX_HTML = path.join(ROOT, "index.html");
const SITEMAP = path.join(ROOT, "sitemap.xml");
const SECTIONS = 3;
const PER_SECTION = 10;   // must match articlesPerSection in index.html
const LD_ITEMS = 20;      // headlines listed in the JSON-LD ItemList
// -------------------------------------------------------------------------

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function timeAgo(dateStr) {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(dateStr)) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} ${mins === 1 ? "min" : "mins"} ago`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h} ${h === 1 ? "hour" : "hours"} ago`;
  const d = Math.floor(h / 24);
  return `${d} ${d === 1 ? "day" : "days"} ago`;
}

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

// Must mirror the markup built in paginate_news.js renderPage()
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

function buildJsonLd(articles) {
  const newest = new Date(articles[0].published_at).toISOString();
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        url: `${SITE_URL}/`,
        name: SITE_NAME,
        description: "A live feed of the last 24 hours of Bitcoin news with a real-time BTC/USD price ticker.",
        inLanguage: "en"
      },
      {
        "@type": "CollectionPage",
        "@id": `${SITE_URL}/#feed`,
        url: `${SITE_URL}/`,
        name: `${SITE_NAME} - Latest Bitcoin News`,
        isPartOf: { "@id": `${SITE_URL}/#website` },
        dateModified: newest,
        mainEntity: {
          "@type": "ItemList",
          itemListOrder: "https://schema.org/ItemListOrderDescending",
          numberOfItems: Math.min(LD_ITEMS, articles.length),
          itemListElement: articles.slice(0, LD_ITEMS).map((a, i) => ({
            "@type": "ListItem",
            position: i + 1,
            url: a.url,
            name: a.title
          }))
        }
      }
    ]
  };
  // "<" escaped so a headline can never close the script tag
  return `<script type="application/ld+json">\n${JSON.stringify(graph, null, 2).replace(/</g, "\\u003c")}\n</script>`;
}

function swap(html, tag, replacement) {
  const re = new RegExp(`(<!--${tag}_START-->)[\\s\\S]*?(<!--${tag}_END-->)`);
  if (!re.test(html)) throw new Error(`Marker <!--${tag}_START--> / <!--${tag}_END--> not found in index.html`);
  return html.replace(re, (_, a, b) => `${a}\n${replacement}\n${b}`);
}

function main() {
  const articles = loadArticles();
  if (!articles.length) { console.log("⚠️ No articles, leaving index.html untouched."); return; }

  let html = fs.readFileSync(INDEX_HTML, "utf8");
  html = swap(html, "NEWS", buildColumns(articles));
  html = swap(html, "JSONLD", buildJsonLd(articles));

  // Only write when something changed (keeps git history / deploys quiet)
  if (html !== fs.readFileSync(INDEX_HTML, "utf8")) fs.writeFileSync(INDEX_HTML, html);

  const lastmod = new Date(articles[0].published_at).toISOString();
  fs.writeFileSync(SITEMAP,
`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${SITE_URL}/</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>hourly</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>
`);
  console.log(`✅ Pre-rendered ${Math.min(articles.length, SECTIONS * PER_SECTION)} headlines, JSON-LD and sitemap.xml`);
}

try { main(); } catch (e) { console.error("❌ prerender failed:", e.message); process.exit(1); }
