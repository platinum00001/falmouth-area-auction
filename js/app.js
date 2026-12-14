import { CONFIG, CATEGORIES, AREAS, CONDITIONS, DURATIONS, REPORT_REASONS } from "./config.js";
import { api, minNextBid, bidIncrement } from "./api.js";
window.fmAuction = { api };

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $("#app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const money = (n) => n == null ? "" : "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
const catName = (k) => (CATEGORIES.find(c => c[0] === k) || [k, k])[1];
const catIcon = (k) => (CATEGORIES.find(c => c[0] === k) || [0, 0, "📦"])[2];
const condName = (k) => (CONDITIONS.find(c => c[0] === k) || [k, k])[1];
const opts = (list, sel) => list.map(o => Array.isArray(o) ? `<option value="${esc(o[0])}" ${o[0] === sel ? "selected" : ""}>${esc(o[1])}</option>` : `<option ${o === sel ? "selected" : ""}>${esc(o)}</option>`).join("");
const safeUrl = (u) => /^https:\/\//.test(u || "") ? u : "";
const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000; if (s < 60) return "just now"; if (s < 3600) return Math.floor(s/60) + "m ago"; if (s < 86400) return Math.floor(s/3600) + "h ago"; return Math.floor(s/86400) + "d ago"; };
const when = (iso) => new Date(iso).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const isEnded = (l) => l.type === "auction" && Date.parse(l.ends_at) <= Date.now();
function toast(msg, ms = 3800){ $$(".toast").forEach(x => x.remove()); const t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), ms); }

function countdownText(iso){
  const ms = Date.parse(iso) - Date.now(); if (ms <= 0) return "Ended";
  const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`; if (h > 0) return `${h}h ${m}m ${sec}s`; return `${m}m ${String(sec).padStart(2, "0")}s`;
}
setInterval(() => $$("[data-ends]").forEach(el => { el.textContent = countdownText(el.dataset.ends); el.classList.toggle("soon", Date.parse(el.dataset.ends) - Date.now() < 3600e3); }), 1000);

let session = null;
async function refreshSession(){
  try { session = await api.session(); } catch (e) { console.error(e); session = null; }
  const a = $("#nav-account"); a.textContent = session ? (session.profile?.display_name || "My account") : "Sign in"; a.href = session ? "#/me" : "#/signin"; a.dataset.nav = session ? "me" : "signin";
  $("#nav-admin").hidden = !(session && session.isAdmin);
}
const needSignIn = (next) => `<div class="wrap" style="padding:30px 16px"><div class="panel" style="max-width:480px;margin:auto;text-align:center">
  <h2>Sign in to continue</h2><p>Free to join. Browsing never needs an account.</p><a class="btn primary" href="#/signin?next=${encodeURIComponent(next)}">Sign in or create an account</a></div></div>`;

// ---------- photos ----------
function resizeImage(file, max = 1400, q = 0.8){
  return new Promise((res, rej) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => { const s = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement("canvas");
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); res(c.toDataURL("image/jpeg", q)); };
    img.onerror = () => rej(new Error("Couldn't read that photo. Try a JPG or PNG."));
    img.src = url;
  });
}
function wirePhotos(form){
  const input = $("#photos", form), prev = $("#photos-preview", form); form._photos = [];
  input.addEventListener("change", async () => {
    const files = [...input.files].slice(0, CONFIG.MAX_PHOTOS); form._photos = [];
    prev.innerHTML = "<span class='hint'>Preparing photos…</span>";
    for (const f of files) { try { form._photos.push(await resizeImage(f)); } catch (e) { toast(e.message); } }
    prev.innerHTML = form._photos.map(p => `<img src="${p}" alt="">`).join("");
  });
}

// ---------- components ----------
function listingCard(l){
  const price = l.type === "auction" ? (l.current_bid ?? l.start_price) : l.price;
  const status = l.status === "sold" ? `<span class="badge ended">Sold</span>` : l.status === "removed" ? `<span class="badge removed">Removed</span>` : l.status === "cancelled" ? `<span class="badge ended">Cancelled</span>` : (l.status === "ended" || isEnded(l)) ? `<span class="badge ended">Ended</span>` : "";
  const photo = safeUrl(l.photos?.[0]);
  return `<a class="card listing-card" href="#/listing/${encodeURIComponent(l.id)}">
    <div class="thumb">${photo ? `<img loading="lazy" src="${esc(photo)}" alt="">` : `<div class="noimg">${catIcon(l.category)}</div>`}
      <div class="badges"><span class="badge ${l.type}">${l.type === "auction" ? "Auction" : "Buy it now"}</span>${status}</div></div>
    <div class="body"><div class="title">${esc(l.title)}</div>
      <div class="price">${money(price)}${l.type === "auction" ? ` <span class="meta">· ${l.bid_count} bid${l.bid_count === 1 ? "" : "s"}</span>` : ""}</div>
      <div class="meta">📍 ${esc(l.pickup_area)}</div>
      ${l.type === "auction" && l.status === "active" ? `<div class="meta">⏱ <span class="countdown" data-ends="${l.ends_at}">${countdownText(l.ends_at)}</span></div>` : ""}
    </div></a>`;
}
const grid = (rows, empty = "Nothing here yet.") => rows.length ? `<div class="grid g4">${rows.map(listingCard).join("")}</div>` : `<div class="empty">${empty}</div>`;
const payNote = `<div class="notice info"><b>Payment and pickup are between you and the other person.</b> This site does not process payments or hold money. Agree on price, payment method and a safe public meeting place in messages. Never send money to someone you haven't met.</div>`;

// ---------- pages ----------
const pages = {};

pages.home = async () => {
  const [ending, newest] = await Promise.all([
    api.listListings({ type: "auction", sort: "ending", limit: 4 }), api.listListings({ sort: "newest", limit: 8 })]);
  return `
  <section class="hero"><div class="wrap">
    <span class="pill">Falmouth · Woods Hole · Mashpee · Bourne · Sandwich</span>
    <h1>Bid local. Buy local. Pick it up down the road.</h1>
    <p class="lead">Falmouth Area Auction is a neighborhood marketplace for furniture, tools, boating gear, bikes and everything in between. Bid on timed auctions or buy it now, then arrange payment and pickup directly with the seller.</p>
    <form class="herosearch" id="hero-search" role="search"><input name="q" type="search" placeholder="Search items: kayak, dresser, bike…" aria-label="Search items"><button class="btn primary">Search</button></form>
    <div class="actions"><a class="btn gold" href="#/sell">Post an item</a><a class="btn ghost" href="#/browse">Browse everything</a></div>
  </div></section>

  <section class="cats"><div class="wrap">
    <div class="catgrid">${CATEGORIES.map(c => `<a href="#/browse?category=${c[0]}"><span>${c[2]}</span>${esc(c[1])}</a>`).join("")}</div>
  </div></section>

  <section><div class="wrap">
    <div class="sechead"><h2>Auctions ending soon</h2><a href="#/browse?type=auction&sort=ending">All auctions →</a></div>
    ${grid(ending, "No live auctions right now. <a href='#/sell'>Post the first one.</a>")}
  </div></section>

  <section style="padding-top:0"><div class="wrap">
    <div class="sechead"><h2>Just posted</h2><a href="#/browse">See all →</a></div>
    ${grid(newest, "Nothing posted yet. Be the first.")}
  </div></section>

  <section class="how"><div class="wrap">
    <h2>How it works</h2>
    <div class="grid g3">
      <div class="card step"><div class="num">1</div><h3>Post or find</h3><p>Create a free account, add photos, a price and a pickup area. Or browse and search what's nearby.</p></div>
      <div class="card step"><div class="num">2</div><h3>Bid or buy it now</h3><p>Auctions run until their end time (a bid in the last ${CONFIG.SOFT_CLOSE_MINUTES} minutes adds ${CONFIG.SOFT_CLOSE_MINUTES} more). Buy it now reserves the item at the posted price.</p></div>
      <div class="card step"><div class="num">3</div><h3>Message and meet up</h3><p>Message the seller, agree on payment and pickup yourselves, and meet somewhere public.</p></div>
    </div>
    <div style="margin-top:18px">${payNote}</div>
  </div></section>`;
};
pages.home.after = () => { const f = $("#hero-search"); if (f) f.onsubmit = (e) => { e.preventDefault(); location.hash = "#/browse?q=" + encodeURIComponent(f.q.value); }; };

pages.browse = async (params) => {
  const f = { q: params.get("q") || "", category: params.get("category") || "all", type: params.get("type") || "all", sort: params.get("sort") || "newest", area: params.get("area") || "all" };
  const rows = await api.listListings(f);
  const qs = (patch) => "#/browse?" + new URLSearchParams(Object.entries({ ...f, ...patch }).filter(([k, v]) => v && v !== "all" && !(k === "sort" && v === "newest"))).toString();
  pages.browse.after = () => {
    const form = $("#filter-form"); if (form) form.onsubmit = (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(form)); location.hash = qs({ q: d.q, type: d.type, sort: d.sort, area: d.area }); };
  };
  return `<section><div class="wrap">
    <h1 style="font-size:1.8rem">Browse</h1>
    <form id="filter-form" class="toolbar"><input name="q" type="search" value="${esc(f.q)}" placeholder="Search title or description" aria-label="Search">
      <select name="type" aria-label="Listing type">${opts([["all","Auctions + Buy it now"],["auction","Auctions only"],["fixed","Buy it now only"]], f.type)}</select>
      <select name="area" aria-label="Pickup area">${opts([["all","Any pickup area"], ...AREAS.map(a => [a, a])], f.area)}</select>
      <select name="sort" aria-label="Sort">${opts([["newest","Newest"],["ending","Ending soonest"],["price_low","Price: low to high"],["price_high","Price: high to low"]], f.sort)}</select>
      <button class="btn navy">Search</button></form>
    <div class="filters"><a class="chip ${f.category === "all" ? "on" : ""}" href="${qs({ category: "all" })}">All</a>${CATEGORIES.map(c => `<a class="chip ${f.category === c[0] ? "on" : ""}" href="${qs({ category: c[0] })}">${c[2]} ${esc(c[1])}</a>`).join("")}</div>
    <p class="meta">${rows.length} item${rows.length === 1 ? "" : "s"}</p>
    ${grid(rows, "No matches. Try a different search or <a href='#/sell'>post what you have</a>.")}
  </div></section>`;
};

pages.listing = async (params, id) => {
  const l = await api.getListing(id);
  if (!l) return `<div class="wrap empty">That listing isn't available. It may have been removed. <a href="#/browse">Browse items</a></div>`;
  const own = session && session.user_id === l.seller_id;
  const isAdmin = !!(session && session.isAdmin);
  const ended = l.type === "auction" && (l.status !== "active" || isEnded(l));
  const photos = (l.photos || []).map(safeUrl).filter(Boolean);
  const winnerName = l.bids?.find(b => b.bidder_id === l.buyer_id)?.bidder?.display_name;
  const iAmBuyer = session && l.buyer_id === session.user_id;
  const canAct = l.status === "active" && !(l.type === "auction" && isEnded(l));
  const showBid = l.type === "auction" && canAct;
  const nextMin = showBid ? minNextBid(l) : null;
  const buyNowOk = canAct && l.price != null && !own && (l.type === "fixed" || (Number(l.current_bid || 0) < Number(l.price)));
  pages.listing.after = () => wireListing(l, own, nextMin);
  const buyerOfThread = own ? null : (session?.user_id || null);
  return `<section><div class="wrap">
    <p class="crumbs"><a href="#/browse">← Browse</a> · <a href="#/browse?category=${l.category}">${esc(catName(l.category))}</a></p>
    ${l.status === "removed" ? `<div class="notice err"><b>This listing was removed by the site owner.</b>${l.removed_reason ? " Reason: " + esc(l.removed_reason) : ""}</div>` : ""}
    ${l.status === "cancelled" ? `<div class="notice">This listing was cancelled by the seller.</div>` : ""}
    <div class="detail">
      <div class="gallery">
        <div class="main-img" id="main-img">${photos[0] ? `<img src="${esc(photos[0])}" alt="${esc(l.title)}">` : `<div class="noimg big">${catIcon(l.category)}</div>`}</div>
        ${photos.length > 1 ? `<div class="thumbs">${photos.map((p, i) => `<img src="${esc(p)}" alt="Photo ${i + 1}" class="${i ? "" : "on"}" data-src="${esc(p)}">`).join("")}</div>` : ""}
      </div>
      <div class="side">
        <div class="panel">
          <span class="badge ${l.type}">${l.type === "auction" ? "Auction" : "Buy it now"}</span>
          ${l.status === "sold" ? `<span class="badge ended">Sold</span>` : ended && l.status !== "removed" && l.status !== "cancelled" ? `<span class="badge ended">Ended</span>` : ""}
          <h1 style="font-size:1.55rem;margin:8px 0">${esc(l.title)}</h1>
          ${l.type === "auction" ? `
            <div class="bigprice" id="live-price">${money(l.current_bid ?? l.start_price)}</div>
            <div class="meta"><span id="live-bids">${l.bid_count} bid${l.bid_count === 1 ? "" : "s"}</span> · ${l.current_bid == null ? "starting bid" : "current bid"}${l.reserve != null && l.current_bid != null && Number(l.current_bid) < Number(l.reserve) ? " · reserve not met" : l.reserve != null && l.current_bid != null ? " · reserve met" : l.reserve != null ? " · has a reserve" : ""}</div>
            ${l.status === "active" ? `<div style="margin:8px 0">⏱ <span class="countdown" id="live-ends" data-ends="${l.ends_at}">${countdownText(l.ends_at)}</span> <span class="meta">· ends ${when(l.ends_at)}</span></div>` : ""}
            ${l.status === "sold" && l.bid_count > 0 && l.buyer_id ? `<div class="notice ok">Sold at ${money(l.current_bid)}${winnerName ? " to " + esc(winnerName) : ""}${iAmBuyer ? " (that's you!)" : ""}.</div>` : ""}
            ${l.status === "ended" ? `<div class="notice">${l.bid_count ? "Ended: the reserve was not met." : "Ended with no bids."}</div>` : ""}
          ` : `<div class="bigprice">${money(l.price)}</div>
            ${l.status === "sold" ? `<div class="notice ok">Sold${iAmBuyer ? " to you!" : "."}</div>` : ""}`}
          ${showBid && !own ? (session ? `<form id="bid-form" class="bidform"><label for="bid-amt">Your bid <span class="hint">(minimum ${money(nextMin)})</span></label>
              <div class="inline"><input id="bid-amt" name="amount" type="number" inputmode="decimal" step="0.01" min="${nextMin}" value="${nextMin}" required><button class="btn navy">Place bid</button></div>
              <p class="hint">Bids are binding offers. A bid in the last ${CONFIG.SOFT_CLOSE_MINUTES} minutes extends the auction by ${CONFIG.SOFT_CLOSE_MINUTES} minutes. ${l.high_bidder_id === session.user_id ? "<b>You are the high bidder.</b>" : ""}</p></form>`
            : `<a class="btn navy block" href="#/signin?next=${encodeURIComponent("#/listing/" + l.id)}">Sign in to bid</a>`) : ""}
          ${buyNowOk ? (session ? `<button class="btn gold block" id="buy-now" style="margin-top:10px">Buy it now for ${money(l.price)}</button>`
            : `<a class="btn gold block" style="margin-top:10px" href="#/signin?next=${encodeURIComponent("#/listing/" + l.id)}">Sign in to buy it now for ${money(l.price)}</a>`) : ""}
          ${own && l.status === "active" ? `<p class="meta">This is your listing.</p>` : ""}
          <dl class="facts">
            <dt>Condition</dt><dd>${esc(condName(l.condition))}</dd>
            <dt>Category</dt><dd>${esc(catName(l.category))}</dd>
            <dt>Pickup area</dt><dd>📍 ${esc(l.pickup_area)}</dd>
            <dt>Seller</dt><dd>${esc(l.seller?.display_name || "Neighbor")}${l.seller?.town ? " · " + esc(l.seller.town) : ""}</dd>
            <dt>Posted</dt><dd>${ago(l.created_at)}</dd>
            ${l.type === "auction" && l.price != null ? `<dt>Buy it now</dt><dd>${money(l.price)}</dd>` : ""}
          </dl>
        </div>
        <div style="margin-top:12px">${payNote}</div>
      </div>
      <div class="desc">
        <h2>Description</h2><p class="pre">${esc(l.description || "No description provided.")}</p>
        ${l.type === "auction" ? `<h3>Bid history</h3>${l.bids.length ? `<table class="bids"><tr><th>Bidder</th><th>Bid</th><th>When</th></tr>${l.bids.map(b => `<tr><td>${esc(b.bidder?.display_name || "Neighbor")}</td><td>${money(b.amount)}</td><td>${ago(b.created_at)}</td></tr>`).join("")}</table>` : `<p class="meta">No bids yet.</p>`}` : ""}
        ${l.status !== "removed" ? `<div class="panel" style="margin-top:16px" id="contact-panel">
          <h3>${own ? "Messages about this item" : "Contact the seller"}</h3>
          ${!session ? `<p><a href="#/signin?next=${encodeURIComponent("#/listing/" + l.id)}">Sign in</a> to message the seller.</p>`
            : own ? `<p class="meta">Buyers' messages arrive in <a href="#/messages">your Messages</a>.</p>`
            : `<form id="msg-form"><div class="field"><label for="msg-body" class="sr">Message</label><textarea id="msg-body" name="body" maxlength="1500" required placeholder="Hi! Is this still available? When could I pick it up?"></textarea></div><button class="btn navy">Send message</button> <a class="btn light" href="#/thread/${l.id}/${session.user_id}">View conversation</a>
            <p class="hint">Don't share more personal info than you're comfortable with. Meet in a public place.</p></form>`}
        </div>` : ""}
        <div class="actions-row">
          ${session && !own && l.status !== "removed" ? `<button class="btn light small" id="report-btn">⚑ Report this listing</button>` : !session ? `<a class="btn light small" href="#/signin?next=${encodeURIComponent("#/listing/" + l.id)}">⚑ Sign in to report</a>` : ""}
          ${own && l.status === "active" && l.bid_count === 0 ? `<button class="btn light small" id="cancel-listing">Cancel listing</button> <button class="btn light small" id="delete-listing">Delete listing</button>` : ""}
        </div>
        <form id="report-form" class="panel" hidden style="margin-top:10px"><h3>Report this listing</h3>
          <div class="field"><label for="rep-reason">Reason</label><select id="rep-reason" name="reason">${opts(REPORT_REASONS, "prohibited")}</select></div>
          <div class="field"><label for="rep-details">Details (optional)</label><textarea id="rep-details" name="details" maxlength="1000"></textarea></div>
          <button class="btn navy">Send report</button> <button type="button" class="btn light" id="rep-cancel">Cancel</button>
          <p class="hint">The site owner reviews reports and can remove listings.</p></form>
        ${isAdmin ? `<div class="panel admin-panel" style="margin-top:16px"><h3>Owner / admin</h3>
          ${l.status === "removed" ? `<button class="btn navy" id="admin-restore">Restore listing</button>`
            : `<form id="admin-remove-form"><div class="field"><label for="ar-reason">Reason for removal</label><input id="ar-reason" name="reason" maxlength="200" placeholder="e.g. prohibited item"></div><button class="btn danger">Remove this listing</button></form>`}</div>` : ""}
      </div>
    </div></div></section>`;
};
function wireListing(l, own, nextMin){
  $$(".thumbs img").forEach(t => t.onclick = () => { $("#main-img").innerHTML = `<img src="${t.dataset.src}" alt="">`; $$(".thumbs img").forEach(x => x.classList.toggle("on", x === t)); });
  const bf = $("#bid-form"); if (bf) bf.onsubmit = async (e) => { e.preventDefault(); const btn = $("button", bf); btn.disabled = true;
    try { const before = l.ends_at; const r = await api.placeBid(l.id, bf.amount.value); toast(Date.parse(r.ends_at) > Date.parse(before) ? "Bid placed. The auction was extended 2 minutes." : "Bid placed. You're the high bidder!"); render(true); }
    catch (err) { toast(err.message); btn.disabled = false; } };
  const bn = $("#buy-now"); if (bn) bn.onclick = async () => {
    if (!confirm("Buy it now for " + money(l.price) + "? You'll arrange payment and pickup directly with the seller.")) return;
    bn.disabled = true; try { await api.buyNow(l.id); toast("It's yours! Message the seller to arrange payment and pickup."); render(true); } catch (err) { toast(err.message); bn.disabled = false; } };
  const mf = $("#msg-form"); if (mf) mf.onsubmit = async (e) => { e.preventDefault(); try { await api.sendMessage(l.id, null, mf.body.value); toast("Message sent."); location.hash = "#/thread/" + l.id + "/" + session.user_id; } catch (err) { toast(err.message); } };
  const rb = $("#report-btn"), rf = $("#report-form");
  if (rb) rb.onclick = () => { rf.hidden = false; rb.hidden = true; rf.scrollIntoView({ block: "center" }); };
  if (rf){ $("#rep-cancel").onclick = () => { rf.hidden = true; if (rb) rb.hidden = false; };
    rf.onsubmit = async (e) => { e.preventDefault(); try { await api.report(l.id, rf.reason.value, rf.details.value); toast("Thanks. Your report was sent to the site owner."); rf.hidden = true; } catch (err) { toast(/duplicate/i.test(err.message) ? "You already reported this listing." : err.message); } }; }
  const cl = $("#cancel-listing"); if (cl) cl.onclick = async () => { if (confirm("Cancel this listing?")) { try { await api.cancelListing(l.id); toast("Listing cancelled."); render(true); } catch (err) { toast(err.message); } } };
  const dl = $("#delete-listing"); if (dl) dl.onclick = async () => { if (confirm("Delete this listing permanently?")) { try { await api.deleteListing(l.id); toast("Listing deleted."); location.hash = "#/me"; } catch (err) { toast(err.message); } } };
  const arf = $("#admin-remove-form"); if (arf) arf.onsubmit = async (e) => { e.preventDefault(); if (!confirm("Remove this listing from the site?")) return; try { await api.adminRemove(l.id, arf.reason.value); toast("Listing removed."); render(true); } catch (err) { toast(err.message); } };
  const ars = $("#admin-restore"); if (ars) ars.onclick = async () => { try { await api.adminRestore(l.id); toast("Listing restored."); render(true); } catch (err) { toast(err.message); } };
  // live refresh of price/bids while viewing an active auction
  clearInterval(wireListing.timer);
  if (l.type === "auction" && l.status === "active") wireListing.timer = setInterval(async () => {
    if (!location.hash.startsWith("#/listing/")) return clearInterval(wireListing.timer);
    try { const n = await api.getListing(l.id); if (!n) return;
      if (n.status !== l.status || n.bid_count !== l.bid_count) { if (!document.activeElement || !["INPUT","TEXTAREA"].includes(document.activeElement.tagName)) render(true); }
    } catch (e) { /* ignore */ } }, 15000);
}

pages.sell = async (params) => {
  if (!session) return needSignIn("#/sell");
  pages.sell.after = () => {
    const form = $("#sell-form"); wirePhotos(form);
    const sync = () => { const t = form.type.value; $$(".only-auction", form).forEach(e => e.hidden = t !== "auction"); $$(".only-fixed", form).forEach(e => e.hidden = t !== "fixed");
      form.price.required = t === "fixed"; const d = Number($("#duration", form).value || 7); $("#end-preview").textContent = "Ends " + when(new Date(Date.now() + d * 86400e3).toISOString()); };
    form.addEventListener("change", sync); sync();
    form.onsubmit = async (e) => { e.preventDefault(); const btn = $("button.submit", form);
      if (!form.agree.checked) return toast("Please confirm your item is not on the prohibited list.");
      btn.disabled = true; btn.textContent = "Posting…";
      try { const d = Object.fromEntries(new FormData(form)); d.photos = form._photos || [];
        const l = await api.createListing(d); toast("Your listing is live."); location.hash = "#/listing/" + l.id; }
      catch (err) { toast(err.message, 6000); btn.disabled = false; btn.textContent = "Post listing"; } };
  };
  return `<section><div class="wrap" style="max-width:720px">
    <h1 style="font-size:1.8rem">Post an item</h1>
    <div class="notice warn"><b>Prohibited items:</b> no weapons or ammunition, alcohol, drugs or drug paraphernalia, peptides or prescription medicine, stolen goods, recalled or unsafe items, live animals, or anything illegal in Massachusetts. <a href="#/rules">Full list</a></div>
    <form id="sell-form" class="panel" style="margin-top:14px">
      <div class="field"><label>How do you want to sell it?</label><div class="seg"><label><input type="radio" name="type" value="auction" checked>Auction (bids)</label><label><input type="radio" name="type" value="fixed">Buy it now (fixed price)</label></div></div>
      <div class="field"><label for="title">Title</label><input id="title" name="title" required minlength="3" maxlength="120" placeholder="e.g. Teak dresser, 6 drawers"></div>
      <div class="row"><div class="field"><label for="category">Category</label><select id="category" name="category">${opts(CATEGORIES.map(c => [c[0], c[1]]), "other")}</select></div>
        <div class="field"><label for="condition">Condition</label><select id="condition" name="condition">${opts(CONDITIONS, "good")}</select></div></div>
      <div class="field"><label for="description">Description</label><textarea id="description" name="description" maxlength="4000" placeholder="Size, brand, flaws, anything a buyer should know."></textarea></div>
      <div class="only-auction">
        <div class="row"><div class="field"><label for="start_price">Starting bid ($) <span class="hint">optional, default $1</span></label><input id="start_price" name="start_price" type="number" min="1" step="0.01" inputmode="decimal" placeholder="1"></div>
          <div class="field"><label for="reserve">Reserve price ($) <span class="hint">optional, hidden minimum</span></label><input id="reserve" name="reserve" type="number" min="1" step="0.01" inputmode="decimal"></div></div>
        <div class="row"><div class="field"><label for="duration">Auction length</label><select id="duration" name="duration_days">${opts(DURATIONS, "7")}</select><div class="hint" id="end-preview"></div></div>
          <div class="field"><label for="buy_now">Buy it now price ($) <span class="hint">optional</span></label><input id="buy_now" name="buy_now" type="number" min="1" step="0.01" inputmode="decimal"></div></div>
      </div>
      <div class="only-fixed" hidden><div class="field"><label for="price">Price ($)</label><input id="price" name="price" type="number" min="0" step="0.01" inputmode="decimal"></div></div>
      <div class="field"><label for="pickup_area">Pickup area</label><input id="pickup_area" name="pickup_area" list="areas" required minlength="2" maxlength="80" value="${esc(session.profile?.town || "Falmouth")}"><datalist id="areas">${AREAS.map(a => `<option value="${esc(a)}">`).join("")}</datalist><div class="hint">A town or neighborhood. Share the exact address only after you've agreed on a meet-up.</div></div>
      <div class="field"><label for="photos">Photos <span class="hint">(up to ${CONFIG.MAX_PHOTOS}; take them right from your phone)</span></label><input id="photos" name="photos_input" type="file" accept="image/*" multiple><div class="photos-preview" id="photos-preview"></div></div>
      <div class="field"><label class="check"><input type="checkbox" name="agree" required> I confirm this item is mine to sell, is not on the prohibited list, and that I'll arrange payment and pickup directly with the buyer.</label></div>
      <button class="btn primary submit block">Post listing</button>
    </form></div></section>`;
};

pages.signin = async (params) => {
  if (session) { location.hash = params.get("next") || "#/me"; return ""; }
  const next = params.get("next") || "#/me";
  pages.signin.after = () => {
    const tabs = $$("[data-tab-btn]"), show = (n) => { tabs.forEach(t => t.classList.toggle("on", t.dataset.tabBtn === n)); $$("[data-pane]").forEach(p => p.hidden = p.dataset.pane !== n); };
    tabs.forEach(t => t.onclick = () => show(t.dataset.tabBtn)); show(params.get("mode") === "signup" ? "signup" : "signin");
    const msg = $("#auth-msg"); const say = (k, m) => msg.innerHTML = `<div class="notice ${k}">${esc(m)}</div>`;
    $("#form-signin").onsubmit = async (e) => { e.preventDefault(); const f = e.target; try { await api.signIn(f.email.value, f.password.value); await refreshSession(); location.hash = next; } catch (err) { say("err", err.message); } };
    $("#form-signup").onsubmit = async (e) => { e.preventDefault(); const f = e.target; try { const r = await api.signUp(f.name.value, f.email.value, f.password.value);
      if (r.needsConfirm) say("ok", "Almost done! We emailed a confirmation link to " + f.email.value + ". Click it, then come back and sign in."); else { await refreshSession(); location.hash = next; } } catch (err) { say("err", err.message); } };
    $("#form-magic").onsubmit = async (e) => { e.preventDefault(); const f = e.target; try { await api.magicLink(f.email.value); say("ok", "Check your email for a sign-in link."); } catch (err) { say("err", err.message); } };
    $("#forgot").onclick = async () => { const em = $("#form-signin").email.value; if (!em) return say("err", "Enter your email first."); try { await api.resetPassword(em); say("ok", "If that email has an account, a reset link is on its way."); } catch (err) { say("err", err.message); } };
  };
  return `<section><div class="wrap" style="max-width:460px"><div class="panel">
    <div class="tabs"><button type="button" data-tab-btn="signin">Sign in</button><button type="button" data-tab-btn="signup">Create account</button><button type="button" data-tab-btn="magic">Email link</button></div>
    <div id="auth-msg"></div>
    <div data-pane="signin"><form id="form-signin"><div class="field"><label for="si-email">Email</label><input id="si-email" name="email" type="email" autocomplete="email" required></div>
      <div class="field"><label for="si-pw">Password</label><input id="si-pw" name="password" type="password" autocomplete="current-password" required></div>
      <button class="btn navy block">Sign in</button><p class="hint"><button type="button" class="linkbtn" id="forgot">Forgot your password?</button></p></form></div>
    <div data-pane="signup" hidden><form id="form-signup"><div class="field"><label for="su-name">Display name <span class="hint">(shown on your listings and bids)</span></label><input id="su-name" name="name" required maxlength="60" autocomplete="nickname"></div>
      <div class="field"><label for="su-email">Email</label><input id="su-email" name="email" type="email" autocomplete="email" required></div>
      <div class="field"><label for="su-pw">Password <span class="hint">(8+ characters)</span></label><input id="su-pw" name="password" type="password" minlength="8" autocomplete="new-password" required></div>
      <button class="btn primary block">Create free account</button><p class="hint">We'll email a link to confirm your address. Your email is never shown to other users.</p></form></div>
    <div data-pane="magic" hidden><form id="form-magic"><div class="field"><label for="ml-email">Email</label><input id="ml-email" name="email" type="email" required></div>
      <button class="btn navy block">Email me a sign-in link</button><p class="hint">No password needed.</p></form></div>
  </div></div></section>`;
};

pages.me = async () => {
  if (!session) return needSignIn("#/me");
  const [listings, bids, buys] = await Promise.all([api.listListings({ sellerId: session.user_id }), api.myBids(), api.myPurchases()]);
  const p = session.profile;
  pages.me.after = () => {
    const ef = $("#profile-form"); ef.onsubmit = async (e) => { e.preventDefault(); try { await api.updateProfile(Object.fromEntries(new FormData(ef))); await refreshSession(); toast("Saved."); } catch (err) { toast(err.message); } };
    $("#signout").onclick = async () => { await api.signOut(); await refreshSession(); location.hash = "#/"; };
  };
  return `<section><div class="wrap">
    <div class="panel profilehead"><div class="avatar">${esc((p.display_name || "?")[0].toUpperCase())}</div>
      <div style="flex:1"><h1 style="margin:0;font-size:1.5rem">${esc(p.display_name)}</h1><div class="meta">${esc(session.email)}${session.isAdmin ? " · site owner / admin" : ""}</div></div>
      <button class="btn light small" id="signout">Sign out</button></div>
    <div class="actions-row" style="margin:14px 0"><a class="btn navy" href="#/sell">+ Post an item</a> <a class="btn light" href="#/messages">✉ Messages</a>${session.isAdmin ? ` <a class="btn light" href="#/admin">Admin</a>` : ""}</div>
    <h2>Your listings</h2>${grid(listings, "You haven't posted anything yet. <a href='#/sell'>Post an item</a>")}
    <h2 style="margin-top:26px">Your bids</h2>
    ${bids.length ? `<div class="grid g4">${bids.map(l => `<div>${listingCard(l)}<div class="meta" style="padding:4px 2px">Your best bid ${money(l.my_best)} · ${l.winning ? (l.status === "sold" ? "<b>You won</b>" : "<b>You're winning</b>") : (l.status === "active" ? "Outbid" : "Not won")}</div></div>`).join("")}</div>` : `<div class="empty">No bids yet. <a href="#/browse?type=auction&sort=ending">Find an auction</a></div>`}
    <h2 style="margin-top:26px">Items you bought</h2>${grid(buys, "Nothing purchased yet.")}
    <form id="profile-form" class="panel" style="margin-top:26px;max-width:520px"><h2>Profile</h2>
      <div class="field"><label for="p-name">Display name</label><input id="p-name" name="display_name" value="${esc(p.display_name)}" maxlength="60" required></div>
      <div class="field"><label for="p-town">Your town</label><input id="p-town" name="town" list="areas2" value="${esc(p.town || "")}"><datalist id="areas2">${AREAS.map(a => `<option value="${esc(a)}">`).join("")}</datalist></div>
      <div class="field"><label for="p-bio">About you <span class="hint">(optional)</span></label><textarea id="p-bio" name="bio" maxlength="500">${esc(p.bio || "")}</textarea></div>
      <button class="btn navy">Save profile</button></form>
  </div></section>`;
};

pages.messages = async () => {
  if (!session) return needSignIn("#/messages");
  const threads = await api.threads();
  return `<section><div class="wrap" style="max-width:760px"><h1 style="font-size:1.8rem">Messages</h1>
    <p class="meta">Messages stay on this site. You'll only see new ones when you check here, so look back after you message someone.</p>
    ${threads.length ? threads.map(t => { const last = t.messages.at(-1); const mine = t.listing?.seller_id === session.user_id; const other = mine ? t.buyer?.display_name : "Seller";
      return `<a class="panel thread" href="#/thread/${t.listing_id}/${t.buyer_id}"><b>${esc(t.listing?.title || "Listing")}</b><div class="meta">${mine ? "Buyer: " + esc(other || "Neighbor") : "Conversation with the seller"} · ${ago(last.created_at)}</div><div>${last.sender_id === session.user_id ? "You: " : ""}${esc(last.body.slice(0, 140))}</div></a>`; }).join("") : `<div class="empty">No messages yet. Open a listing and use "Contact the seller".</div>`}
  </div></section>`;
};

pages.thread = async (params, id, extra) => {
  if (!session) return needSignIn(location.hash);
  const [listingId, buyerId] = [id, extra];
  const l = await api.getListing(listingId);
  const threads = await api.threads();
  const t = threads.find(x => x.listing_id === listingId && x.buyer_id === buyerId);
  const isSeller = l && l.seller_id === session.user_id;
  if (!l) return `<div class="wrap empty">Listing not found.</div>`;
  if (!isSeller && buyerId !== session.user_id) return `<div class="wrap empty">Not your conversation.</div>`;
  const buyerProfile = isSeller ? await api.getProfile(buyerId) : null;
  pages.thread.after = () => { const f = $("#reply-form"); f.onsubmit = async (e) => { e.preventDefault(); try { await api.sendMessage(listingId, isSeller ? buyerId : null, f.body.value); render(true); } catch (err) { toast(err.message); } };
    const box = $("#msgs"); if (box) box.scrollTop = box.scrollHeight; };
  return `<section><div class="wrap" style="max-width:720px">
    <p class="crumbs"><a href="#/messages">← Messages</a></p>
    <h1 style="font-size:1.4rem">${esc(l.title)}</h1>
    <p class="meta">${isSeller ? "Conversation with " + esc(buyerProfile?.display_name || "buyer") : "Conversation with " + esc(l.seller?.display_name || "the seller")} · <a href="#/listing/${l.id}">view listing</a></p>
    <div class="msgs" id="msgs">${t ? t.messages.map(m => `<div class="msg ${m.sender_id === session.user_id ? "mine" : ""}"><div>${esc(m.body)}</div><small>${esc(m.sender?.display_name || "")} · ${ago(m.created_at)}</small></div>`).join("") : `<p class="meta" style="padding:12px">No messages yet. Say hello below.</p>`}</div>
    <form id="reply-form" class="panel" style="margin-top:10px"><div class="field"><label for="reply" class="sr">Message</label><textarea id="reply" name="body" maxlength="1500" required placeholder="Write a message…"></textarea></div><button class="btn navy">Send</button>
    <p class="hint">Agree on payment and pickup here. This site does not handle payment. Meet in a public place and never wire money or buy gift cards for a stranger.</p></form>
  </div></section>`;
};

pages.admin = async () => {
  if (!session) return needSignIn("#/admin");
  if (!session.isAdmin) return `<div class="wrap empty">This page is for the site owner.</div>`;
  const [open, recent, actioned] = await Promise.all([api.adminReports("open"), api.listListings({ status: "all", sort: "newest", limit: 40 }), api.adminReports("actioned")]);
  pages.admin.after = () => {
    $$("[data-remove]").forEach(b => b.onclick = async () => { const reason = prompt("Reason for removing this listing (shown to the seller):", "Prohibited item"); if (reason === null) return;
      try { await api.adminRemove(b.dataset.remove, reason); toast("Removed."); render(true); } catch (e) { toast(e.message); } });
    $$("[data-dismiss]").forEach(b => b.onclick = async () => { try { await api.adminResolve(b.dataset.dismiss, "dismissed"); toast("Report dismissed."); render(true); } catch (e) { toast(e.message); } });
  };
  const rLabel = (k) => (REPORT_REASONS.find(r => r[0] === k) || [k, k])[1];
  return `<section><div class="wrap"><h1 style="font-size:1.8rem">Owner admin</h1>
    <h2>Open reports (${open.length})</h2>
    ${open.length ? open.map(r => `<div class="panel" style="margin-bottom:10px"><b>${esc(rLabel(r.reason))}</b> · reported ${ago(r.created_at)} by ${esc(r.reporter?.display_name || "?")}
      <div><a href="#/listing/${r.listing_id}">${esc(r.listing?.title || "listing")}</a> <span class="badge">${esc(r.listing?.status || "")}</span></div>
      ${r.details ? `<p class="pre">${esc(r.details)}</p>` : ""}
      <div class="actions-row">${r.listing?.status !== "removed" ? `<button class="btn danger small" data-remove="${r.listing_id}">Remove listing</button>` : ""} <button class="btn light small" data-dismiss="${r.id}">Dismiss report</button></div></div>`).join("") : `<div class="empty">No open reports.</div>`}
    <h2 style="margin-top:26px">Recent listings</h2>
    <div class="panel"><table class="bids">${recent.map(l => `<tr><td><a href="#/listing/${l.id}">${esc(l.title)}</a><div class="meta">${esc(l.seller?.display_name || "")} · ${ago(l.created_at)}</div></td><td><span class="badge ${l.status === "removed" ? "removed" : ""}">${esc(l.status)}</span></td><td>${l.status !== "removed" ? `<button class="btn danger small" data-remove="${l.id}">Remove</button>` : ""}</td></tr>`).join("")}</table></div>
    <p class="meta" style="margin-top:14px">${actioned.length} report${actioned.length === 1 ? "" : "s"} resolved by removal so far.</p>
  </div></section>`;
};

pages.how = async () => `<section><div class="wrap prose">
  <h1>How it works</h1>
  <h2>Selling</h2><ol><li>Create a free account and tap <b>Post an item</b>.</li><li>Add photos, a description, a category and your pickup area (a town or neighborhood, not your address).</li>
  <li>Choose <b>Auction</b> (optional starting bid and reserve, ends on a date you pick) or <b>Buy it now</b> (fixed price). Auctions can also have an optional Buy it now price.</li>
  <li>When someone bids or asks a question, check <a href="#/messages">Messages</a>.</li></ol>
  <h2>Buying</h2><ol><li>Browse or search, then bid or tap <b>Buy it now</b>.</li><li>Each bid must beat the last by the posted increment. A bid in the final ${CONFIG.SOFT_CLOSE_MINUTES} minutes extends the auction by ${CONFIG.SOFT_CLOSE_MINUTES} minutes.</li>
  <li>If you win (and any reserve is met), message the seller to set up payment and pickup.</li></ol>
  <h2>Payment and pickup</h2><p><b>This site does not process payments.</b> The buyer and seller agree on how to pay (cash at pickup is common) and where to meet. We never hold money, and we can't refund or guarantee a transaction.</p>
  <p><a class="btn primary" href="#/browse">Browse items</a> <a class="btn light" href="#/rules">Safety &amp; rules</a></p></div></section>`;

pages.rules = async () => `<section><div class="wrap prose">
  <h1>Prohibited items &amp; safety</h1>
  <div class="notice warn"><b>Not allowed on Falmouth Area Auction:</b></div>
  <ul><li><b>Weapons</b> of any kind: firearms, ammunition, knives marketed as weapons, explosives, tasers.</li>
  <li><b>Alcohol</b>, tobacco and vaping products, cannabis.</li>
  <li><b>Drugs</b>, drug paraphernalia, prescription medication, and <b>peptides</b> or other injectables and research chemicals.</li>
  <li>Stolen goods, counterfeit items, or anything you don't have the right to sell.</li>
  <li>Recalled or unsafe items (for example drop-side cribs, some car seats), hazardous materials.</li>
  <li>Live animals, human remains, adult content, and anything illegal in Massachusetts.</li>
  <li>Services, real estate, jobs, and "pay first, ship later" offers.</li></ul>
  <p>Listings that break these rules are removed, and repeat offenders lose their accounts. Use <b>Report this listing</b> on any listing you think breaks the rules. The site owner reviews reports and can remove listings.</p>
  <h2>Stay safe</h2>
  <ul><li>Meet in a public, well-lit place. Many police stations have safe-exchange areas.</li><li>Bring a friend for large items; don't invite strangers into your home.</li>
  <li>Inspect before you pay. Pay at pickup. <b>Never</b> wire money, send gift cards, or pay a stranger in advance.</li>
  <li>Keep conversations on the site's Messages until you trust the other person.</li><li>Don't share your exact address until you've agreed on a meet-up.</li></ul>
  <p><a class="btn primary" href="#/browse">Browse items</a></p></div></section>`;

pages.terms = async () => `<section><div class="wrap prose">
  <h1>Terms</h1><p class="meta">Plain-language draft. Not legal advice.</p>
  <h2>1. What this site is</h2><p>Falmouth Area Auction is a free community listing board. We connect local buyers and sellers. We don't own, inspect, store, ship or guarantee any item, and we aren't a party to any sale.</p>
  <h2>2. No payment processing</h2><p>No payments are made through this site. Buyer and seller arrange payment and pickup themselves, at their own risk. There is no buyer protection, escrow or refund from the site.</p>
  <h2>3. Auctions and Buy it now</h2><p>Bids are binding offers to buy. The highest bid at the end time wins if any reserve is met. A bid in the last ${CONFIG.SOFT_CLOSE_MINUTES} minutes extends the end time by ${CONFIG.SOFT_CLOSE_MINUTES} minutes. Buy it now reserves the item for the buyer at the posted price. Sellers can't bid on their own items.</p>
  <h2>4. Your listings</h2><p>You promise the item is yours to sell, accurately described, and not on the <a href="#/rules">prohibited list</a>. We may remove any listing or account at our discretion, including after a report.</p>
  <h2>5. Taxes</h2><p>Sellers are responsible for any taxes that apply to their sales. Casual sales of used household items by individuals are generally not subject to Massachusetts sales tax, but check with the Mass. Department of Revenue.</p>
  <h2>6. Privacy</h2><p>We store your email, display name, listings, bids and messages. Your email isn't shown to other users. Photos you upload are public.</p>
  ${CONFIG.CONTACT_EMAIL ? `<h2>7. Contact</h2><p>${esc(CONFIG.CONTACT_EMAIL)}</p>` : ""}</div></section>`;

// ---------- router ----------
let rendering = 0;
async function render(keepScroll = false){
  const my = ++rendering;
  const raw = location.hash.replace(/^#\/?/, "") || ""; const [path, qs] = raw.split("?");
  const [name, id, extra] = path.split("/").map(decodeURIComponent);
  const params = new URLSearchParams(qs || "");
  if (name === "listing" || name === "browse" || !name) await api.closeEnded();
  const page = pages[name || "home"] || (async () => `<div class="wrap empty">Page not found. <a href="#/">Home</a></div>`);
  const navKey = name === "browse" && params.get("sort") === "ending" ? "ending" : name;
  $$("[data-nav]").forEach(a => a.classList.toggle("active", a.dataset.nav === navKey));
  $$("[data-tab]").forEach(a => a.classList.toggle("active", a.dataset.tab === (name || "home") || (a.dataset.tab === "me" && name === "me")));
  $("#nav").classList.remove("open");
  let html;
  const pg = pages[name || "home"]; if (pg) pg.after = null;
  try { html = await page(params, id, extra); } catch (err) { console.error(err); html = `<div class="wrap"><div class="notice err">Something went wrong: ${esc(err.message)}</div></div>`; }
  if (my !== rendering) return;
  app.innerHTML = html;
  const after = (pages[name || "home"] || {}).after; if (after) after();
  document.title = (name && name !== "home" ? name[0].toUpperCase() + name.slice(1) + " · " : "") + "Falmouth Area Auction";
  if (!keepScroll) window.scrollTo(0, 0);
}
window.addEventListener("hashchange", () => render());
$("#menu-btn").onclick = () => { const n = $("#nav"); n.classList.toggle("open"); $("#menu-btn").setAttribute("aria-expanded", n.classList.contains("open")); };
$("#yr").textContent = new Date().getFullYear();
api.onAuthChange(async (ev) => { if (["SIGNED_IN", "SIGNED_OUT", "TOKEN_REFRESHED", "USER_UPDATED"].includes(ev)) { const was = !!session; await refreshSession(); if (ev === "SIGNED_IN" && !was) render(true); } });
await refreshSession();
if (location.search.includes("code=") || location.search.includes("error")) history.replaceState(null, "", location.pathname + location.hash); // tidy up after an emailed-link return
render();
