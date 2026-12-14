// Falmouth Area Auction configuration.
// Backend: the shared james-sites Supabase project. All objects are auction_*-prefixed (bucket: auction-photos).
// The key below is the PUBLISHABLE key (safe in browsers). Never put a service_role / secret key here.
export const CONFIG = {
  SUPABASE_URL: "https://oiousqgzqcjanikglkxl.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_IJHa5taHcttV2DSZq45fWQ_bVbRDbA2",
  BUCKET: "auction-photos",
  SOFT_CLOSE_MINUTES: 2,
  MAX_PHOTOS: 4,
  CONTACT_EMAIL: "" // optional: shown in the footer/terms if set
};
export const CATEGORIES = [
  ["furniture","Furniture","🪑"],["home","Home & kitchen","🏠"],["outdoor","Outdoor & garden","🌿"],["tools","Tools","🛠️"],
  ["electronics","Electronics","📺"],["clothing","Clothing & accessories","👕"],["kids","Kids & baby","🧸"],["sports","Sports & boating","⛵"],
  ["collectibles","Collectibles & art","🏺"],["books","Books & media","📚"],["vehicles","Bikes & small vehicles","🚲"],["other","Other","📦"]
];
export const AREAS = ["Falmouth","Woods Hole","East Falmouth","North Falmouth","West Falmouth","Teaticket","Waquoit","Hatchville","Mashpee","Bourne","Sandwich","Pocasset","Buzzards Bay","Other Upper Cape"];
export const CONDITIONS = [["new","New / unused"],["like_new","Like new"],["good","Good"],["fair","Fair"],["for_parts","For parts / repair"]];
export const DURATIONS = [[1,"1 day"],[3,"3 days"],[5,"5 days"],[7,"7 days"],[10,"10 days"],[14,"14 days"]];
export const REPORT_REASONS = [["prohibited","Prohibited item"],["scam","Looks like a scam"],["misleading","Misleading or wrong description"],["duplicate","Duplicate listing"],["offensive","Offensive content"],["other","Something else"]];
