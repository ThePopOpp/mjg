import { normalizePostTags } from "@/lib/content/blog";
import { publicSiteUrl, renderFaviconLinks, renderFonts, renderInstallScript, renderNavScript, renderNavStyles, renderPwaHeadTags, renderSiteFooter, renderSiteHeader, renderThemeScript } from "@/lib/public-site/static-pages";

// The branded article page, shared by the live route (/resources/[slug]) and the
// signed draft preview (/resources/preview/[id]) so a preview is exactly what
// readers will see.

export function renderPost(post: any, opts: { preview?: { expiresAt: string; status: string } } = {}) {
  const siteUrl = publicSiteUrl();
  const tags = normalizePostTags(post);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${opts.preview ? "Preview: " : ""}${escapeHtml(post.title)} | Michael J. Gauthier</title>
  ${opts.preview ? '<meta name="robots" content="noindex, nofollow" />' : ""}
  ${renderFaviconLinks()}
  ${renderPwaHeadTags()}
  ${renderThemeScript()}
  ${renderFonts()}
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    ${renderNavStyles()}
    /* Page tokens */
    :root { --paper:#fbfaf7; --ink:#070807; --muted:#5f6d66; --line:#e4ded2; --green:#c9aa70; --card:#fff; }
    [data-theme="dark"] { --paper:#10110f; --ink:#f8f6f1; --muted:#b6bcb6; --line:#2b2a25; --card:#151713; }
    body { background:var(--paper); color:var(--ink); font-family:var(--font-body); line-height:1.6; }
    /* Match the nav bar's inner width (max 1160px + 2rem gutters) so the content spans from
       the logo on the left to the theme toggle on the right. */
    main { width:100%; max-width:1160px; margin:0 auto; padding:0 2rem; }
    article { max-width:none; margin:0; padding:70px 0 100px; }
    .meta { color:var(--gold); font-size:13px; font-weight:800; letter-spacing:.14em; text-transform:uppercase; margin-bottom:18px; }
    h1 { font-family:var(--font-display); font-size:clamp(46px, 8vw, 86px); line-height:.95; margin-bottom:18px; }
    .excerpt { color:var(--muted); font-size:21px; line-height:1.65; margin-bottom:34px; }
    .featured { width:100%; border-radius:8px; margin:34px 0; display:block; }
    .content { font-size:19px; line-height:1.8; color:var(--ink); }
    .content img { max-width:100%; border-radius:8px; }
    .content a { color:var(--green); }
    .video-link { margin:24px 0; }
    .video-link a { color:var(--green); font-weight:700; text-decoration:none; }
    .tags { display:flex; flex-wrap:wrap; gap:8px; margin-top:32px; }
    .tag { border:1px solid var(--line); border-radius:999px; padding:6px 11px; color:var(--muted); font-size:13px; }
    .gallery { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:14px; margin-top:34px; }
    .gallery img { width:100%; aspect-ratio:4/3; object-fit:cover; border-radius:8px; }
    .preview-bar { position:sticky; top:0; z-index:60; background:#b88a4a; color:#070807; font-size:14px; font-weight:700; text-align:center; padding:9px 1rem; }
  </style>
</head>
<body>
  ${opts.preview ? `<div class="preview-bar">Draft preview (status: ${escapeHtml(opts.preview.status)}). Not public. Link expires ${escapeHtml(new Date(opts.preview.expiresAt).toUTCString())}.</div>` : ""}
  ${renderSiteHeader(siteUrl)}
  <main>
    <article>
      <div class="meta">${escapeHtml(post.category?.name ?? "Resource")} · ${post.publish_at ? new Date(post.publish_at).toLocaleDateString() : ""}</div>
      <h1>${escapeHtml(post.title)}</h1>
      ${post.excerpt ? `<p class="excerpt">${escapeHtml(post.excerpt)}</p>` : ""}
      ${post.featured_image_url ? `<img class="featured" src="${escapeHtml(post.featured_image_url)}" alt="" />` : ""}
      ${post.video_url ? `<p class="video-link"><a href="${escapeHtml(post.video_url)}">Watch related video</a></p>` : ""}
      <div class="content">${post.content_html}</div>
      ${post.gallery_urls?.length ? `<div class="gallery">${post.gallery_urls.map((url: string) => `<img src="${escapeHtml(url)}" alt="" />`).join("")}</div>` : ""}
      <div class="tags">${tags.map((tag: any) => `<span class="tag">${escapeHtml(tag.name)}</span>`).join("")}</div>
    </article>
  </main>
  ${renderSiteFooter(siteUrl)}
  ${renderNavScript()}
  ${renderInstallScript()}
  ${opts.preview ? "" : renderArticleAnalytics()}
</body>
</html>`;
}

/**
 * Articles are plain HTML (no React), so the site-wide tracker in
 * components/analytics/site-analytics.tsx never runs here. This is the same pageview
 * beacon in vanilla JS, sharing its storage keys so a visit that moves between articles
 * and the rest of the site stays one session. Same opt-outs: Global Privacy Control,
 * Do Not Track and staff browsers. Never on draft previews.
 */
export function renderArticleAnalytics() {
  return `<script>(function(){try{
var n=navigator;if(n.globalPrivacyControl||n.doNotTrack==="1")return;
try{if(localStorage.getItem("mjg_an_exclude")==="1")return}catch(e){}
function rd(s,k){try{var v=s.getItem(k);return v?JSON.parse(v):null}catch(e){return null}}
function wr(s,k,v){try{s.setItem(k,JSON.stringify(v))}catch(e){}}
var S="mjg_an_session",F="mjg_an_first",ss=window.sessionStorage,ls=window.localStorage;
var sess=rd(ss,S),entry=!sess;
if(!sess){var b=new Uint8Array(12);crypto.getRandomValues(b);var id=Array.prototype.map.call(b,function(x){return("0"+x.toString(16)).slice(-2)}).join("");
var q=new URLSearchParams(location.search),t={path:location.pathname,referrer:document.referrer||null,at:new Date().toISOString()};
["utm_source","utm_medium","utm_campaign","utm_content","utm_term"].forEach(function(k){var v=q.get(k);if(v)t[k]=v.slice(0,160)});
if(!t.utm_source&&q.get("ref"))t.utm_source=q.get("ref").slice(0,120);
sess={sid:id,touch:t};wr(ss,S,sess)}
if(!rd(ls,F))wr(ls,F,sess.touch);
var body=JSON.stringify({event:"pageview",path:location.pathname,sid:sess.sid,entry:entry,touch:sess.touch});
if(!(n.sendBeacon&&n.sendBeacon("/api/analytics/collect",body)))fetch("/api/analytics/collect",{method:"POST",body:body,keepalive:true}).catch(function(){});
}catch(e){}})();</script>`;
}

export function escapeHtml(value: string) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
