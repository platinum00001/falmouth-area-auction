// Data layer for Falmouth Area Auction (Supabase). Bid/buy rules are enforced in the database, not here.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.0";
import { CONFIG } from "./config.js";

export const sb = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
  auth: { flowType: "pkce", detectSessionInUrl: true, persistSession: true, storageKey: "falmouth-area-auction-auth" }
});
const ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
const SELLER = "seller:auction_profiles!auction_listings_seller_id_fkey(id,display_name,town)";
const clean = (s) => String(s).replace(/[%,()*\\]/g, " ").trim();

async function me(){ const { data } = await sb.auth.getSession(); return data.session?.user || null; }
async function requireUser(){ const u = await me(); if (!u) throw new Error("Please sign in first."); return u; }

export function bidIncrement(cur){ return cur < 25 ? 1 : cur < 100 ? 2 : cur < 500 ? 5 : 10; }
export function minNextBid(l){ return l.current_bid == null ? Number(l.start_price) : Number(l.current_bid) + bidIncrement(Number(l.current_bid)); }

async function uploadPhotos(userId, dataUrls = []){
  const urls = [];
  for (const [i, d] of dataUrls.entries()){
    const blob = await (await fetch(d)).blob();
    const path = userId + "/" + Date.now() + "-" + i + ".jpg";
    ok(await sb.storage.from(CONFIG.BUCKET).upload(path, blob, { contentType: "image/jpeg" }));
    urls.push(sb.storage.from(CONFIG.BUCKET).getPublicUrl(path).data.publicUrl);
  }
  return urls;
}

export const api = {
  async session(){
    const u = await me(); if (!u) return null;
    let profile = ok(await sb.from("auction_profiles").select("*").eq("id", u.id).maybeSingle());
    if (!profile) profile = ok(await sb.rpc("auction_ensure_profile", { p_name: u.user_metadata?.display_name || null }));
    const isAdmin = !!ok(await sb.rpc("auction_is_admin"));
    return { user_id: u.id, email: u.email, profile, isAdmin };
  },
  async signUp(name, email, password){
    const { data, error } = await sb.auth.signUp({ email: email.trim(), password, options: { data: { display_name: name.trim() }, emailRedirectTo: location.origin + location.pathname } });
    if (error) throw new Error(error.message);
    return { needsConfirm: !data.session };
  },
  async signIn(email, password){ ok(await sb.auth.signInWithPassword({ email: email.trim(), password })); },
  async magicLink(email){ ok(await sb.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: location.origin + location.pathname } })); },
  async resetPassword(email){ ok(await sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: location.origin + location.pathname })); },
  async signOut(){ await sb.auth.signOut(); },
  onAuthChange(cb){ sb.auth.onAuthStateChange((ev) => cb(ev)); },
  async updateProfile(p){ const u = await requireUser();
    return ok(await sb.from("auction_profiles").update({ display_name: p.display_name, town: p.town || null, bio: p.bio || null }).eq("id", u.id).select().single()); },
  async closeEnded(){ try { await sb.rpc("auction_close_ended"); } catch (e) { /* non-fatal */ } },

  async listListings({ category, q, type, sort, area, status = "active", sellerId, ids, limit } = {}){
    let qy = sb.from("auction_listings").select("*, " + SELLER);
    if (ids) qy = qy.in("id", ids);
    else if (sellerId) qy = qy.eq("seller_id", sellerId);
    else if (status === "active") qy = qy.eq("status", "active");
    else if (status === "recent") qy = qy.order("created_at", { ascending: false });
    if (category && category !== "all") qy = qy.eq("category", category);
    if (type === "auction" || type === "fixed") qy = qy.eq("type", type);
    if (area && area !== "all") qy = qy.eq("pickup_area", area);
    if (q) { const c = clean(q); if (c) qy = qy.or("title.ilike.%" + c + "%,description.ilike.%" + c + "%"); }
    if (sort === "ending") qy = qy.order("ends_at", { ascending: true, nullsFirst: false });
    else if (sort === "price_low") qy = qy.order("price", { ascending: true, nullsFirst: false });
    else if (sort === "price_high") qy = qy.order("price", { ascending: false, nullsFirst: false });
    else qy = qy.order("created_at", { ascending: false });
    return ok(await qy.limit(limit || 60));
  },
  async getListing(id){
    const l = ok(await sb.from("auction_listings").select("*, " + SELLER).eq("id", id).maybeSingle()); if (!l) return null;
    l.bids = ok(await sb.from("auction_bids").select("*, bidder:auction_profiles(id,display_name)").eq("listing_id", id).order("amount", { ascending: false }).limit(50));
    return l;
  },
  async createListing(d){
    const u = await requireUser(); const isAuction = d.type === "auction";
    const photos = await uploadPhotos(u.id, d.photos);
    const row = { title: d.title.trim(), description: (d.description || "").trim() || null, category: d.category, condition: d.condition,
      type: d.type, pickup_area: d.pickup_area.trim(), photos };
    if (isAuction){
      row.start_price = d.start_price ? Number(d.start_price) : 1;
      row.reserve = d.reserve ? Number(d.reserve) : null;
      row.price = d.buy_now ? Number(d.buy_now) : null;
      row.ends_at = new Date(Date.now() + Number(d.duration_days || 7) * 86400e3).toISOString();
    } else row.price = Number(d.price);
    return ok(await sb.from("auction_listings").insert(row).select().single());
  },
  async cancelListing(id){ ok(await sb.from("auction_listings").update({ status: "cancelled" }).eq("id", id)); },
  async deleteListing(id){ ok(await sb.from("auction_listings").delete().eq("id", id)); },
  async placeBid(id, amount){ await requireUser(); return ok(await sb.rpc("auction_place_bid", { p_listing: id, p_amount: Number(amount) })); },
  async buyNow(id){ await requireUser(); return ok(await sb.rpc("auction_buy_now", { p_listing: id })); },

  async myBids(){ const u = await requireUser();
    const bids = ok(await sb.from("auction_bids").select("listing_id, amount, created_at").eq("bidder_id", u.id).order("created_at", { ascending: false }).limit(100));
    const ids = [...new Set(bids.map(b => b.listing_id))]; if (!ids.length) return [];
    const ls = await api.listListings({ ids, status: "all" });
    return ls.map(l => ({ ...l, my_best: Math.max(...bids.filter(b => b.listing_id === l.id).map(b => Number(b.amount))), winning: l.high_bidder_id === u.id }));
  },
  async myPurchases(){ const u = await requireUser();
    return ok(await sb.from("auction_listings").select("*, " + SELLER).eq("buyer_id", u.id).order("sold_at", { ascending: false }).limit(50)); },

  async sendMessage(listingId, buyerId, body){ await requireUser(); return ok(await sb.rpc("auction_send_message", { p_listing: listingId, p_buyer: buyerId || null, p_body: body })); },
  async threads(){
    const rows = ok(await sb.from("auction_messages").select("*, listing:auction_listings(id,title,photos,seller_id,status), sender:auction_profiles!auction_messages_sender_id_fkey(id,display_name), buyer:auction_profiles!auction_messages_buyer_id_fkey(id,display_name)").order("created_at", { ascending: true }).limit(500));
    const map = new Map();
    for (const m of rows){ const k = m.listing_id + ":" + m.buyer_id; if (!map.has(k)) map.set(k, { key: k, listing: m.listing, buyer: m.buyer, listing_id: m.listing_id, buyer_id: m.buyer_id, messages: [] }); map.get(k).messages.push(m); }
    return [...map.values()].sort((a, b) => Date.parse(b.messages.at(-1).created_at) - Date.parse(a.messages.at(-1).created_at));
  },

  async report(listingId, reason, details){ await requireUser();
    ok(await sb.from("auction_reports").insert({ listing_id: listingId, reason, details: (details || "").trim() || null })); },
  async adminReports(status = "open"){
    const rows = ok(await sb.from("auction_reports").select("*, reporter:auction_profiles(id,display_name), listing:auction_listings(id,title,status,photos,seller_id)").eq("status", status).order("created_at", { ascending: false }).limit(100));
    return rows;
  },
  async adminRemove(id, reason){ return ok(await sb.rpc("auction_admin_remove", { p_listing: id, p_reason: reason })); },
  async adminRestore(id){ return ok(await sb.rpc("auction_admin_restore", { p_listing: id })); },
  async adminResolve(reportId, status){ return ok(await sb.rpc("auction_admin_resolve_report", { p_report: reportId, p_status: status })); },

  async getProfile(id){ return ok(await sb.from("auction_profiles").select("*").eq("id", id).maybeSingle()); },
};
