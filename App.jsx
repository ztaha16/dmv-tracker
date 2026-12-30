import { useState, useEffect, useRef } from "react";
import { auth, signIn, signOutUser, onAuthStateChanged, loadAll, saveDoc, removeDoc, clearCollection } from "./db.js";
import { copyFromSupabase } from "./copyFromSupabase.js";
import { MapContainer, TileLayer, Marker, Popup } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

const PALETTE = {
  bg: "#FFF8FC", card: "#FFFFFF", border: "#FFE0F0",
  text: "#2C2520", textMid: "#6B5E52", textLight: "#9C8E80",
  accent: "#D4829A", accentSoft: "#FFE8F2", tag: "#FFE8F2", tagText: "#C4889A",
  star: "#F0C8A0", starEmpty: "#FFE0F0", visited: "#BCE0FF", costBg: "#FFD0E4",
  danger: "#E890A8", dangerBg: "#FFF0F4",
  pinVisited: "#7FBFE0", pinWishlist: "#D4829A",
  dietTag: "#E1F5EE", dietTagText: "#0F6E56",
  vibeTag: "#E2ECFB", vibeTagText: "#2E5E9E"
};

const EMPTY_CONFIG = { categories: [], dietary: [], vibes: [], locations: [], costTiers: [] };

// Password for the danger zone AND the bulk CSV upload. Change to whatever you want.
const DANGER_PASSWORD = "dmvtracker";

function gid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

function placeLabelFromAddress(a) {
  if (!a) return "";
  const isDC = a.state === "District of Columbia" || a.state === "Washington, D.C." || (a.city || "").toLowerCase() === "washington";
  if (isDC) {
    const hood = a.neighbourhood || a.suburb || a.quarter || a.city_district || a.borough || a.residential;
    if (hood) return `${hood.toLowerCase()} - dc`;
    return "dc";
  }
  const city = a.city || a.town || a.village || a.hamlet || a.municipality || a.county || "";
  return city.toLowerCase().replace(" county", "");
}

function distanceMiles(lat1, lng1, lat2, lng2) {
  const R = 3958.8;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Simple mobile detection hook
function useIsMobile() {
  const [isMobile, setIsMobile] = useState(typeof window !== "undefined" && window.innerWidth < 720);
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 720);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return isMobile;
}

function makePin(color) {
  return L.divIcon({
    className: "custom-pin",
    html: `<div style="background:${color};width:24px;height:24px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.3)"></div>`,
    iconSize: [24, 24], iconAnchor: [12, 24], popupAnchor: [0, -24]
  });
}
const pinVisitedIcon = makePin(PALETTE.pinVisited);
const pinWishlistIcon = makePin(PALETTE.pinWishlist);

/* ── Database helpers ── */
const toPlace = r => ({
  id: r.id, name: r.name || "", categories: r.categories || [], cost: r.cost || "",
  locations: r.locations || [], website: r.website || "", imageUrl: r.image_url || "",
  rating: r.rating || 0, visited: r.visited || false, notes: r.notes || "",
  dietary: r.dietary || [], vibes: r.vibes || [],
  branches: r.branches || [],
  lat: r.lat ?? null, lng: r.lng ?? null, address: r.address || ""
});
async function dbLoadPlaces() {
  const rows = await loadAll("places");
  return rows.map(toPlace).sort((a, b) => a.name.localeCompare(b.name));
}
async function dbLoadConfig() {
  const rows = await loadAll("config");
  const config = { ...EMPTY_CONFIG };
  rows.forEach(r => { if (r.id in config) config[r.id] = r.value; });
  return config;
}
async function dbUpsertPlace(place) {
  await saveDoc("places", place.id, {
    name: place.name, categories: place.categories, cost: place.cost,
    locations: place.locations, website: place.website, image_url: place.imageUrl,
    rating: place.rating, visited: place.visited, notes: place.notes,
    dietary: place.dietary || [], vibes: place.vibes || [],
    branches: place.branches || [],
    lat: place.lat, lng: place.lng, address: place.address
  });
}
const dbDeletePlace = id => removeDoc("places", id);
const dbSaveConfig = (key, value) => saveDoc("config", key, { value });
const dbClearAllPlaces = () => clearCollection("places");
async function dbLoadPlans() {
  const rows = await loadAll("plans");
  return rows
    .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")))
    .map(r => ({ id: r.id, name: r.name, stops: r.stops || [], created_at: r.created_at }));
}
async function dbUpsertPlan(plan) {
  await saveDoc("plans", plan.id, { name: plan.name, stops: plan.stops || [], created_at: plan.created_at || new Date().toISOString() });
}
const dbDeletePlan = id => removeDoc("plans", id);

// Geocode a free-text address to {lat,lng,town}. Returns null if not found.
async function geocodeAddress(q) {
  if (!q || q.trim().length < 3) return null;
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&q=${encodeURIComponent(q)}&limit=1&countrycodes=us`);
    const data = await res.json();
    if (data && data[0]) {
      const r = data[0]; const a = r.address || {};
      return { lat: parseFloat(r.lat), lng: parseFloat(r.lon), address: r.display_name, town: placeLabelFromAddress(a) };
    }
  } catch { /* ignore */ }
  return null;
}

/* ── Shared Components ── */
function StarRating({ rating, onRate, size = 18, interactive = false }) {
  return (
    <div style={{ display: "flex", gap: 2, cursor: interactive ? "pointer" : "default" }}>
      {[1,2,3,4,5].map(s => (
        <span key={s} onClick={() => interactive && onRate?.(s)}
          style={{ fontSize: size, color: s <= rating ? PALETTE.star : PALETTE.starEmpty, transition: "color .15s" }}>★</span>
      ))}
    </div>
  );
}

function Chip({ label, onRemove, active, onClick, small, green, blue, onInfo }) {
  const bg = active ? (green ? PALETTE.dietTagText : blue ? PALETTE.vibeTagText : PALETTE.accent) : (green ? PALETTE.dietTag : blue ? PALETTE.vibeTag : PALETTE.tag);
  const fg = active ? "#fff" : (green ? PALETTE.dietTagText : blue ? PALETTE.vibeTagText : PALETTE.tagText);
  return (
    <span onClick={onClick} style={{
      background: bg, color: fg,
      padding: small ? "2px 8px" : "5px 14px",
      borderRadius: 8, fontSize: small ? 11 : 13,
      fontFamily: "'DM Sans',sans-serif", display: "inline-flex", alignItems: "center", gap: 5,
      cursor: onClick ? "pointer" : "default", fontWeight: active ? 600 : 400,
      transition: "all .15s", whiteSpace: "nowrap", userSelect: "none"
    }}>
      {label}
      {onInfo && <span onClick={e => { e.stopPropagation(); onInfo(); }} title="see stats" style={{ cursor: "pointer", opacity: .55, fontSize: 12, lineHeight: 1 }}>ⓘ</span>}
      {onRemove && <span onClick={e => { e.stopPropagation(); onRemove(); }} style={{ cursor: "pointer", opacity: .7, fontSize: 14, lineHeight: 1 }}>×</span>}
    </span>
  );
}

function MultiSelect({ options, selected, onChange, placeholder, allowCustom, onAddNew, green, blue }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef(null);
  useEffect(() => {
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h);
  }, []);
  const filtered = options.filter(o => o.toLowerCase().includes(search.toLowerCase()));
  const toggle = v => onChange(selected.includes(v) ? selected.filter(s => s !== v) : [...selected, v]);
  const typed = search.trim().toLowerCase();
  const canAddCustom = allowCustom && typed.length > 0 && !options.some(o => o.toLowerCase() === typed);
  const addCustom = () => {
    if (!typed) return;
    onAddNew?.(typed);
    if (!selected.includes(typed)) onChange([...selected, typed]);
    setSearch("");
  };
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <div onClick={() => setOpen(!open)} style={{
        border: `1.5px solid ${PALETTE.border}`, borderRadius: 10, padding: "8px 12px",
        minHeight: 40, display: "flex", flexWrap: "wrap", gap: 5, cursor: "pointer",
        background: "#fff", alignItems: "center"
      }}>
        {selected.length === 0 && <span style={{ color: PALETTE.textLight, fontSize: 13 }}>{placeholder}</span>}
        {selected.map(s => <Chip key={s} label={s} small green={green} blue={blue} onRemove={() => toggle(s)} />)}
      </div>
      {open && (
        <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: "#fff", border: `1.5px solid ${PALETTE.border}`, borderRadius: 10, marginTop: 4, maxHeight: 200, overflowY: "auto", zIndex: 999, boxShadow: "0 8px 24px rgba(44,37,32,.1)" }}>
          <div style={{ padding: "6px 8px", borderBottom: `1px solid ${PALETTE.border}` }}>
            <input type="text" value={search} onChange={e => setSearch(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && canAddCustom) { e.preventDefault(); addCustom(); } }}
              placeholder={allowCustom ? "Search or type to add..." : "Search..."} autoFocus
              style={{ width: "100%", border: "none", outline: "none", fontSize: 13, fontFamily: "'DM Sans',sans-serif", color: PALETTE.text, background: "transparent" }} />
          </div>
          {canAddCustom && (
            <div onClick={addCustom} style={{ padding: "7px 12px", fontSize: 13, fontFamily: "'DM Sans',sans-serif", cursor: "pointer", color: PALETTE.accent, fontWeight: 600, borderBottom: `1px solid ${PALETTE.border}`, display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 15 }}>＋</span> add "{typed}"
            </div>
          )}
          {filtered.length > 0 ? filtered.map(o => (
            <div key={o} onClick={() => toggle(o)} style={{ padding: "7px 12px", fontSize: 13, fontFamily: "'DM Sans',sans-serif", cursor: "pointer", background: selected.includes(o) ? PALETTE.accentSoft : "transparent", color: PALETTE.text, display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ width: 16, height: 16, borderRadius: 4, border: `1.5px solid ${selected.includes(o) ? PALETTE.accent : PALETTE.border}`, background: selected.includes(o) ? PALETTE.accent : "transparent", display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: 11, flexShrink: 0 }}>{selected.includes(o) && "✓"}</span>
              {o}
            </div>
          )) : !canAddCustom && <div style={{ padding: 12, fontSize: 13, color: PALETTE.textLight, textAlign: "center" }}>{options.length === 0 ? "None yet — type to add or use Settings" : "No matches"}</div>}
        </div>
      )}
    </div>
  );
}

/* ── Address Search (Nominatim) ── */
function AddressSearch({ value, onSelect, onNotFound, onTyping }) {
  const [query, setQuery] = useState(value || "");
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const timer = useRef(null);
  const ref = useRef(null);
  useEffect(() => {
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h);
  }, []);
  const doSearch = (q) => {
    if (timer.current) clearTimeout(timer.current);
    if (q.length < 3) { setResults([]); return; }
    timer.current = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&q=${encodeURIComponent(q)}&limit=5&countrycodes=us`);
        const data = await res.json();
        setResults(data); setOpen(true);
      } catch { setResults([]); }
      setLoading(false);
    }, 400);
  };
  const geocodeAndSelect = async () => {
    const q = query.trim();
    if (q.length < 3) return;
    const hit = await geocodeAddress(q);
    if (hit) { onSelect(hit); setQuery(hit.address); setOpen(false); }
    else { onNotFound?.(q); setOpen(false); }
  };
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <input type="text" value={query}
        onChange={e => { setQuery(e.target.value); onTyping?.(); doSearch(e.target.value); }}
        onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); geocodeAndSelect(); } }}
        placeholder="Type an address & press Enter, or pick below..."
        style={{ width: "100%", border: `1.5px solid ${PALETTE.border}`, borderRadius: 10, padding: "9px 12px", fontSize: 14, fontFamily: "'DM Sans',sans-serif", color: PALETTE.text, outline: "none", background: "#fff", boxSizing: "border-box" }} />
      {loading && <div style={{ fontSize: 11, color: PALETTE.textLight, marginTop: 4 }}>searching...</div>}
      {open && results.length > 0 && (
        <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: "#fff", border: `1.5px solid ${PALETTE.border}`, borderRadius: 10, marginTop: 4, maxHeight: 220, overflowY: "auto", zIndex: 1001, boxShadow: "0 8px 24px rgba(44,37,32,.12)" }}>
          {results.map((r, i) => (
            <div key={i} onClick={() => {
              const a = r.address || {};
              const town = placeLabelFromAddress(a);
              onSelect({ lat: parseFloat(r.lat), lng: parseFloat(r.lon), address: r.display_name, town });
              setQuery(r.display_name); setOpen(false);
            }} style={{ padding: "8px 12px", fontSize: 12, fontFamily: "'DM Sans',sans-serif", cursor: "pointer", color: PALETTE.text, borderBottom: `1px solid ${PALETTE.border}`, lineHeight: 1.4 }}
              onMouseEnter={e => e.currentTarget.style.background = PALETTE.accentSoft}
              onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
              📍 {r.display_name}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── City Search (Settings + sidebar) ── */
function CitySearch({ onSelect }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const timer = useRef(null);
  const ref = useRef(null);
  useEffect(() => {
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h);
  }, []);
  const doSearch = (q) => {
    if (timer.current) clearTimeout(timer.current);
    if (q.length < 2) { setResults([]); return; }
    timer.current = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&q=${encodeURIComponent(q)}&limit=10&countrycodes=us`);
        const data = await res.json();
        const seen = new Set();
        const cities = [];
        data.forEach(r => {
          const a = r.address || {};
          const name = placeLabelFromAddress(a);
          const state = a.state || "";
          if (name && !seen.has(name)) { seen.add(name); cities.push({ name, label: name.includes(" - dc") ? name : `${name}${state ? ", " + state : ""}` }); }
        });
        setResults(cities); setOpen(true);
      } catch { setResults([]); }
      setLoading(false);
    }, 400);
  };
  return (
    <div ref={ref} style={{ position: "relative", flex: 1 }}>
      <input type="text" value={query}
        onChange={e => { setQuery(e.target.value); doSearch(e.target.value); }}
        placeholder="Search a city..."
        style={{ width: "100%", border: `1.5px solid ${PALETTE.border}`, borderRadius: 10, padding: "8px 12px", fontSize: 13, fontFamily: "'DM Sans',sans-serif", color: PALETTE.text, outline: "none", background: "#fff", boxSizing: "border-box" }} />
      {loading && <div style={{ fontSize: 11, color: PALETTE.textLight, marginTop: 4 }}>searching...</div>}
      {open && results.length > 0 && (
        <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: "#fff", border: `1.5px solid ${PALETTE.border}`, borderRadius: 10, marginTop: 4, maxHeight: 220, overflowY: "auto", zIndex: 1001, boxShadow: "0 8px 24px rgba(44,37,32,.12)" }}>
          {results.map((c, i) => (
            <div key={i} onClick={() => { onSelect(c.name); setQuery(""); setResults([]); setOpen(false); }}
              style={{ padding: "8px 12px", fontSize: 13, fontFamily: "'DM Sans',sans-serif", cursor: "pointer", color: PALETTE.text, borderBottom: `1px solid ${PALETTE.border}` }}
              onMouseEnter={e => e.currentTarget.style.background = PALETTE.accentSoft}
              onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
              📍 {c.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Category Detail Modal ── */
function CategoryModal({ category, places, onClose }) {
  const catPlaces = places.filter(p => p.categories?.includes(category));
  const visited = catPlaces.filter(p => p.visited);
  const unvisited = catPlaces.filter(p => !p.visited);
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(44,37,32,.4)", backdropFilter: "blur(4px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: PALETTE.bg, borderRadius: 16, width: "100%", maxWidth: 700, maxHeight: "85vh", overflowY: "auto", padding: "32px 32px 24px", boxShadow: "0 20px 60px rgba(44,37,32,.18)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 20 }}>
          <div>
            <div style={{ fontSize: 40, marginBottom: 8 }}>🍽</div>
            <h2 style={{ fontFamily: "'Playfair Display',serif", fontSize: 26, color: PALETTE.text, margin: "0 0 10px" }}>{category}</h2>
            <div style={{ display: "flex", gap: 20 }}>
              <span style={{ fontSize: 14, color: PALETTE.textMid }}>♥ total places: {catPlaces.length}</span>
              <span style={{ fontSize: 14, color: PALETTE.textMid }}>♡ places visited: {visited.length}</span>
            </div>
          </div>
          <span onClick={onClose} style={{ cursor: "pointer", fontSize: 24, color: PALETTE.textLight, lineHeight: 1 }}>×</span>
        </div>
        {visited.length > 0 && (
          <div style={{ marginTop: 20 }}>
            <h3 style={{ fontFamily: "'Playfair Display',serif", fontSize: 18, color: PALETTE.text, margin: "0 0 12px" }}>places visited</h3>
            <div style={{ overflowX: "auto", background: PALETTE.card, borderRadius: 12, border: `1px solid ${PALETTE.border}` }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead><tr style={{ borderBottom: `2px solid ${PALETTE.border}` }}>
                  {["place","location","cost","rating","visited?"].map(h => <th key={h} style={{ padding: "10px 12px", textAlign: "left", fontSize: 11, fontWeight: 700, color: PALETTE.textLight, textTransform: "uppercase", letterSpacing: ".5px", fontFamily: "'DM Sans',sans-serif" }}>{h}</th>)}
                </tr></thead>
                <tbody>{visited.map(p => (
                  <tr key={p.id} style={{ borderBottom: `1px solid ${PALETTE.border}` }}>
                    <td style={{ padding: "10px 12px", fontSize: 14, color: PALETTE.text, fontWeight: 500, fontFamily: "'DM Sans',sans-serif" }}>{p.name}</td>
                    <td style={{ padding: "10px 8px", fontSize: 12, color: PALETTE.textMid, fontFamily: "'DM Sans',sans-serif" }}>{p.locations?.join(", ")}</td>
                    <td style={{ padding: "10px 8px" }}>{p.cost && <span style={{ background: PALETTE.costBg, padding: "2px 8px", borderRadius: 5, fontSize: 12, fontFamily: "'DM Sans',sans-serif", color: PALETTE.textMid }}>{p.cost}</span>}</td>
                    <td style={{ padding: "10px 8px" }}><StarRating rating={p.rating} size={13} /></td>
                    <td style={{ padding: "10px 8px" }}><span style={{ color: PALETTE.visited, fontSize: 16 }}>✔</span></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </div>
        )}
        {unvisited.length > 0 && (
          <div style={{ marginTop: 20 }}>
            <h3 style={{ fontFamily: "'Playfair Display',serif", fontSize: 18, color: PALETTE.text, margin: "0 0 12px" }}>want to visit</h3>
            <div style={{ overflowX: "auto", background: PALETTE.card, borderRadius: 12, border: `1px solid ${PALETTE.border}` }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead><tr style={{ borderBottom: `2px solid ${PALETTE.border}` }}>
                  {["place","location","cost"].map(h => <th key={h} style={{ padding: "10px 12px", textAlign: "left", fontSize: 11, fontWeight: 700, color: PALETTE.textLight, textTransform: "uppercase", letterSpacing: ".5px", fontFamily: "'DM Sans',sans-serif" }}>{h}</th>)}
                </tr></thead>
                <tbody>{unvisited.map(p => (
                  <tr key={p.id} style={{ borderBottom: `1px solid ${PALETTE.border}` }}>
                    <td style={{ padding: "10px 12px", fontSize: 14, color: PALETTE.text, fontWeight: 500, fontFamily: "'DM Sans',sans-serif" }}>{p.name}</td>
                    <td style={{ padding: "10px 8px", fontSize: 12, color: PALETTE.textMid, fontFamily: "'DM Sans',sans-serif" }}>{p.locations?.join(", ")}</td>
                    <td style={{ padding: "10px 8px" }}>{p.cost && <span style={{ background: PALETTE.costBg, padding: "2px 8px", borderRadius: 5, fontSize: 12, fontFamily: "'DM Sans',sans-serif", color: PALETTE.textMid }}>{p.cost}</span>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </div>
        )}
        {catPlaces.length === 0 && <div style={{ textAlign: "center", padding: 40, color: PALETTE.textLight }}>No places in this category yet.</div>}
      </div>
    </div>
  );
}

/* ── Settings List Manager ── */
function ListManager({ title, items, onUpdate, icon }) {
  const [newItem, setNewItem] = useState("");
  const [editIdx, setEditIdx] = useState(null);
  const [editVal, setEditVal] = useState("");
  const add = () => { const v = newItem.trim().toLowerCase(); if (v && !items.includes(v)) { onUpdate([...items, v].sort()); setNewItem(""); } };
  const remove = i => onUpdate(items.filter((_, idx) => idx !== i));
  const startEdit = i => { setEditIdx(i); setEditVal(items[i]); };
  const saveEdit = () => { const v = editVal.trim().toLowerCase(); if (v) { const u = [...items]; u[editIdx] = v; onUpdate([...new Set(u)].sort()); } setEditIdx(null); };
  return (
    <div style={{ background: PALETTE.card, borderRadius: 14, border: `1px solid ${PALETTE.border}`, overflow: "hidden" }}>
      <div style={{ padding: "16px 20px", borderBottom: `1px solid ${PALETTE.border}`, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h3 style={{ fontFamily: "'Playfair Display',serif", fontSize: 18, color: PALETTE.text, margin: 0 }}>{icon} {title}</h3>
        <span style={{ fontSize: 13, color: PALETTE.textLight }}>{items.length} items</span>
      </div>
      <div style={{ padding: "12px 20px", borderBottom: `1px solid ${PALETTE.border}`, display: "flex", gap: 8 }}>
        <input type="text" value={newItem} onChange={e => setNewItem(e.target.value)} onKeyDown={e => e.key === "Enter" && add()}
          placeholder={`Add new ${title.toLowerCase().replace(/s$/, '')}...`}
          style={{ flex: 1, border: `1.5px solid ${PALETTE.border}`, borderRadius: 10, padding: "8px 12px", fontSize: 13, fontFamily: "'DM Sans',sans-serif", color: PALETTE.text, outline: "none", background: "#fff" }} />
        <button onClick={add} style={{ padding: "8px 16px", borderRadius: 10, border: "none", background: PALETTE.accent, color: "#fff", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "'DM Sans',sans-serif" }}>Add</button>
      </div>
      {items.length === 0 ? (
        <div style={{ padding: "24px 20px", textAlign: "center", color: PALETTE.textLight, fontSize: 13 }}>No {title.toLowerCase()} yet.</div>
      ) : (
        <div style={{ maxHeight: 340, overflowY: "auto" }}>
          {items.map((item, i) => (
            <div key={item + i} style={{ padding: "10px 20px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: `1px solid ${PALETTE.border}`, gap: 8 }}>
              {editIdx === i ? (
                <div style={{ display: "flex", gap: 8, flex: 1 }}>
                  <input value={editVal} onChange={e => setEditVal(e.target.value)} onKeyDown={e => { if (e.key === "Enter") saveEdit(); if (e.key === "Escape") setEditIdx(null); }} autoFocus
                    style={{ flex: 1, border: `1.5px solid ${PALETTE.accent}`, borderRadius: 8, padding: "5px 10px", fontSize: 13, fontFamily: "'DM Sans',sans-serif", color: PALETTE.text, outline: "none" }} />
                  <button onClick={saveEdit} style={{ background: PALETTE.accent, color: "#fff", border: "none", borderRadius: 8, padding: "5px 12px", fontSize: 12, cursor: "pointer" }}>Save</button>
                  <button onClick={() => setEditIdx(null)} style={{ background: "transparent", color: PALETTE.textLight, border: `1px solid ${PALETTE.border}`, borderRadius: 8, padding: "5px 12px", fontSize: 12, cursor: "pointer" }}>Esc</button>
                </div>
              ) : (
                <>
                  <span style={{ fontSize: 14, color: PALETTE.text, fontFamily: "'DM Sans',sans-serif" }}>{item}</span>
                  <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                    <button onClick={() => startEdit(i)} style={{ background: "transparent", border: "none", cursor: "pointer", fontSize: 14, color: PALETTE.textLight, padding: "2px 6px" }}>✏️</button>
                    <button onClick={() => remove(i)} style={{ background: "transparent", border: "none", cursor: "pointer", fontSize: 14, color: PALETTE.danger, padding: "2px 6px" }}>🗑</button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Locations Manager ── */
function LocationManager({ items, onUpdate }) {
  const add = (city) => { if (city && !items.includes(city)) onUpdate([...items, city].sort()); };
  const remove = i => onUpdate(items.filter((_, idx) => idx !== i));
  return (
    <div style={{ background: PALETTE.card, borderRadius: 14, border: `1px solid ${PALETTE.border}`, overflow: "hidden" }}>
      <div style={{ padding: "16px 20px", borderBottom: `1px solid ${PALETTE.border}`, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h3 style={{ fontFamily: "'Playfair Display',serif", fontSize: 18, color: PALETTE.text, margin: 0 }}>📍 Locations</h3>
        <span style={{ fontSize: 13, color: PALETTE.textLight }}>{items.length} cities</span>
      </div>
      <div style={{ padding: "12px 20px", borderBottom: `1px solid ${PALETTE.border}`, display: "flex", gap: 8 }}>
        <CitySearch onSelect={add} />
      </div>
      {items.length === 0 ? (
        <div style={{ padding: "24px 20px", textAlign: "center", color: PALETTE.textLight, fontSize: 13 }}>No cities yet. Search above to add one!</div>
      ) : (
        <div style={{ maxHeight: 340, overflowY: "auto" }}>
          {items.map((item, i) => (
            <div key={item + i} style={{ padding: "10px 20px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: `1px solid ${PALETTE.border}`, gap: 8 }}>
              <span style={{ fontSize: 14, color: PALETTE.text, fontFamily: "'DM Sans',sans-serif" }}>📍 {item}</span>
              <button onClick={() => remove(i)} style={{ background: "transparent", border: "none", cursor: "pointer", fontSize: 14, color: PALETTE.danger, padding: "2px 6px" }}>🗑</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Place Modal ── */
function PlaceModal({ place, config, onSave, onClose, onDelete, onAddLocation, onAddDietary, onAddVibe, onAddCategory }) {
  const isEdit = !!place?.id;
  const [form, setForm] = useState(place || { name: "", categories: [], dietary: [], vibes: [], cost: "", locations: [], website: "", imageUrl: "", rating: 0, visited: false, notes: "", branches: [], lat: null, lng: null, address: "" });
  const [branchNotFound, setBranchNotFound] = useState("");
  const update = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const label = { fontSize: 12, fontWeight: 600, color: PALETTE.textMid, marginBottom: 5, display: "block", fontFamily: "'DM Sans',sans-serif", textTransform: "uppercase", letterSpacing: ".5px" };
  const input = { width: "100%", border: `1.5px solid ${PALETTE.border}`, borderRadius: 10, padding: "9px 12px", fontSize: 14, fontFamily: "'DM Sans',sans-serif", color: PALETTE.text, outline: "none", background: "#fff", boxSizing: "border-box" };
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(44,37,32,.4)", backdropFilter: "blur(4px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: PALETTE.bg, borderRadius: 16, width: "100%", maxWidth: 520, maxHeight: "90vh", overflowY: "auto", padding: "28px 28px 20px", boxShadow: "0 20px 60px rgba(44,37,32,.18)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 24 }}>
          <h2 style={{ fontFamily: "'Playfair Display',serif", fontSize: 22, color: PALETTE.text, margin: 0 }}>{isEdit ? "Edit Place" : "Add New Place"}</h2>
          <span onClick={onClose} style={{ cursor: "pointer", fontSize: 22, color: PALETTE.textLight, lineHeight: 1 }}>×</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div>
            <label style={label}>Name *</label>
            <input style={input} value={form.name} onChange={e => update("name", e.target.value)} placeholder="e.g. Dave's Hot Chicken" />
          </div>
          <div>
            <label style={label}>Categories {config.categories.length === 0 && <span style={{ fontWeight: 400, textTransform: "none", color: PALETTE.textLight }}>(type to add your own)</span>}</label>
            <MultiSelect options={config.categories} selected={form.categories} onChange={v => update("categories", v)} placeholder="Select or type categories..." allowCustom onAddNew={c => onAddCategory(c)} />
          </div>
          <div>
            <label style={label}>Dietary {config.dietary.length === 0 && <span style={{ fontWeight: 400, textTransform: "none", color: PALETTE.textLight }}>(halal, vegan, etc)</span>}</label>
            <MultiSelect options={config.dietary} selected={form.dietary || []} onChange={v => update("dietary", v)} placeholder="Select dietary tags..." green allowCustom onAddNew={d => onAddDietary(d)} />
          </div>
          <div>
            <label style={label}>Vibes {config.vibes.length === 0 && <span style={{ fontWeight: 400, textTransform: "none", color: PALETTE.textLight }}>(cozy, aesthetic, etc)</span>}</label>
            <MultiSelect options={config.vibes} selected={form.vibes || []} onChange={v => update("vibes", v)} placeholder="Select vibes..." blue allowCustom onAddNew={v => onAddVibe(v)} />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div>
              <label style={label}>Cost</label>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {config.costTiers.map(c => (
                  <span key={c} onClick={() => update("cost", form.cost === c ? "" : c)}
                    style={{ padding: "5px 12px", borderRadius: 8, fontSize: 13, cursor: "pointer", fontFamily: "'DM Sans',sans-serif", background: form.cost === c ? PALETTE.accent : PALETTE.costBg, color: form.cost === c ? "#fff" : PALETTE.textMid, fontWeight: form.cost === c ? 600 : 400 }}>{c}</span>
                ))}
              </div>
            </div>
            <div>
              <label style={label}>Rating</label>
              <StarRating rating={form.rating} onRate={r => update("rating", r)} size={22} interactive />
            </div>
          </div>
          <div>
            <label style={label}>Locations {config.locations.length === 0 && <span style={{ fontWeight: 400, textTransform: "none", color: PALETTE.textLight }}>(type to add your own)</span>}</label>
            <MultiSelect options={config.locations} selected={form.locations} onChange={v => update("locations", v)} placeholder="Select or type locations..." allowCustom onAddNew={loc => onAddLocation(loc)} />
          </div>
          <div>
            <label style={label}>Locations on map {form.branches?.length > 0 && <span style={{ fontWeight: 400, textTransform: "none", color: PALETTE.visited }}>✓ {form.branches.length} pinned</span>}</label>
            {form.branches?.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 8 }}>
                {form.branches.map((b, i) => (
                  <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, background: PALETTE.card, border: `1px solid ${PALETTE.border}`, borderRadius: 8, padding: "6px 10px" }}>
                    <span style={{ fontSize: 12, color: PALETTE.text, fontFamily: "'DM Sans',sans-serif", flex: 1, lineHeight: 1.3 }}>📍 {b.address}</span>
                    <button onClick={() => setForm(f => ({ ...f, branches: f.branches.filter((_, idx) => idx !== i) }))} style={{ background: "transparent", border: "none", cursor: "pointer", fontSize: 14, color: PALETTE.danger, flexShrink: 0 }}>×</button>
                  </div>
                ))}
              </div>
            )}
            <AddressSearch value=""
              onSelect={({ lat, lng, address, town }) => {
                setBranchNotFound("");
                if (town) onAddLocation(town);
                setForm(f => ({ ...f, branches: [...(f.branches || []), { address, lat, lng }], locations: town && !f.locations.includes(town) ? [...f.locations, town] : f.locations, lat: f.lat ?? lat, lng: f.lng ?? lng, address: f.address || address }));
              }}
              onTyping={() => branchNotFound && setBranchNotFound("")}
              onNotFound={(typed) => setBranchNotFound(typed)} />
            <div style={{ fontSize: 11, color: PALETTE.textLight, marginTop: 4, fontFamily: "'DM Sans',sans-serif" }}>Add each branch/location — search and pick, they stack up above.</div>
            {branchNotFound && (
              <div style={{ marginTop: 6, fontSize: 12, color: PALETTE.textMid, background: PALETTE.dangerBg, borderRadius: 8, padding: "8px 10px", lineHeight: 1.4 }}>
                ⚠️ Couldn't find "{branchNotFound}" on the map. Try a fuller address, or just skip the pin — the place still saves.
              </div>
            )}
          </div>
          <div>
            <label style={label}>Website</label>
            <input style={input} value={form.website} onChange={e => update("website", e.target.value)} placeholder="https://..." />
          </div>
          <div>
            <label style={label}>Image URL</label>
            <input style={input} value={form.imageUrl} onChange={e => update("imageUrl", e.target.value)} placeholder="Paste an image link..." />
          </div>
          <div>
            <label style={label}>Notes</label>
            <textarea style={{ ...input, minHeight: 60, resize: "vertical" }} value={form.notes} onChange={e => update("notes", e.target.value)} placeholder="Any notes..." />
          </div>
          <div onClick={() => update("visited", !form.visited)} style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", padding: "8px 0" }}>
            <span style={{ width: 22, height: 22, borderRadius: 6, border: `2px solid ${form.visited ? PALETTE.visited : PALETTE.border}`, background: form.visited ? PALETTE.visited : "transparent", display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: 14 }}>{form.visited && "✓"}</span>
            <span style={{ fontFamily: "'DM Sans',sans-serif", fontSize: 14, color: PALETTE.text }}>Visited</span>
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, marginTop: 24, justifyContent: "space-between" }}>
          <div>{isEdit && <button onClick={() => { if (confirm("Delete this place?")) onDelete(place.id); }} style={{ padding: "10px 18px", borderRadius: 10, border: "none", background: PALETTE.dangerBg, color: PALETTE.danger, fontFamily: "'DM Sans',sans-serif", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>Delete</button>}</div>
          <div style={{ display: "flex", gap: 10 }}>
            <button onClick={onClose} style={{ padding: "10px 20px", borderRadius: 10, border: `1.5px solid ${PALETTE.border}`, background: "transparent", color: PALETTE.textMid, fontFamily: "'DM Sans',sans-serif", fontSize: 14, cursor: "pointer" }}>Cancel</button>
            <button onClick={() => { if (!form.name.trim()) return; onSave({ ...form, id: form.id || gid() }); }} style={{ padding: "10px 24px", borderRadius: 10, border: "none", background: PALETTE.accent, color: "#fff", fontFamily: "'DM Sans',sans-serif", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>{isEdit ? "Save" : "Add Place"}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Place Card ── */
function PlaceCard({ place, onClick, distance }) {
  const [hov, setHov] = useState(false);
  return (
    <div onClick={() => onClick(place)} onMouseEnter={() => setHov(true)} onMouseLeave={() => setHov(false)}
      style={{ background: PALETTE.card, borderRadius: 14, overflow: "hidden", cursor: "pointer", border: `1px solid ${PALETTE.border}`, transition: "transform .2s, box-shadow .2s", transform: hov ? "translateY(-3px)" : "none", boxShadow: hov ? "0 12px 32px rgba(212,130,154,.15)" : "0 2px 8px rgba(44,37,32,.04)" }}>
      {place.imageUrl ? (
        <div style={{ width: "100%", height: 160, background: `url(${place.imageUrl}) center/cover`, backgroundColor: PALETTE.accentSoft }} />
      ) : (
        <div style={{ width: "100%", height: 90, background: `linear-gradient(135deg, ${PALETTE.accentSoft}, ${PALETTE.tag})`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 32 }}>🍽</div>
      )}
      <div style={{ padding: "14px 16px 16px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
          {place.visited && <span style={{ color: PALETTE.pinVisited, fontSize: 16 }}>✔</span>}
          <h3 style={{ fontFamily: "'Playfair Display',serif", fontSize: 16, color: PALETTE.text, margin: 0, lineHeight: 1.3, flex: 1 }}>{place.name}</h3>
          {distance != null && <span style={{ fontSize: 11, color: PALETTE.accent, fontWeight: 600, whiteSpace: "nowrap" }}>{distance.toFixed(1)} mi</span>}
        </div>
        {place.categories?.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 6 }}>
            {place.categories.map(c => <Chip key={c} label={c} small />)}
          </div>
        )}
        {place.dietary?.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 6 }}>
            {place.dietary.map(d => <Chip key={d} label={d} small green />)}
          </div>
        )}
        {place.vibes?.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 6 }}>
            {place.vibes.map(v => <Chip key={v} label={v} small blue />)}
          </div>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {place.cost && <span style={{ background: PALETTE.costBg, padding: "2px 10px", borderRadius: 6, fontSize: 12, fontFamily: "'DM Sans',sans-serif", color: PALETTE.textMid, fontWeight: 500 }}>{place.cost}</span>}
          {place.rating > 0 && <StarRating rating={place.rating} size={14} />}
        </div>
        {place.locations?.length > 0 && (
          <div style={{ marginTop: 8, display: "flex", flexWrap: "wrap", gap: 6 }}>
            {place.locations.map(l => <span key={l} style={{ fontSize: 12, color: PALETTE.textLight, fontFamily: "'DM Sans',sans-serif" }}>📍 {l}</span>)}
          </div>
        )}
        {place.website && (
          <a href={place.website.startsWith("http") ? place.website : `https://${place.website}`} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()} style={{ display: "block", marginTop: 6, fontSize: 12, color: PALETTE.accent, fontFamily: "'DM Sans',sans-serif", textDecoration: "none" }}>
            {place.website.replace(/^https?:\/\//, "").replace(/\/$/, "")}
          </a>
        )}
      </div>
    </div>
  );
}

/* ── Map View (one pin per branch) ── */
function MapView({ places, userLoc }) {
  const markers = [];
  places.forEach(p => {
    const branches = (p.branches && p.branches.length > 0) ? p.branches : (p.lat && p.lng ? [{ lat: p.lat, lng: p.lng, address: p.address }] : []);
    branches.forEach((b, i) => { if (b.lat && b.lng) markers.push({ place: p, branch: b, key: `${p.id}-${i}` }); });
  });
  const center = userLoc ? [userLoc.lat, userLoc.lng] : markers.length > 0 ? [markers[0].branch.lat, markers[0].branch.lng] : [38.8816, -77.0910];
  return (
    <div style={{ borderRadius: 14, overflow: "hidden", border: `1px solid ${PALETTE.border}`, height: 560 }}>
      {markers.length === 0 ? (
        <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: PALETTE.accentSoft, color: PALETTE.textMid }}>
          <div style={{ fontSize: 40, marginBottom: 8 }}>🗺️</div>
          <div style={{ fontSize: 14, fontFamily: "'DM Sans',sans-serif" }}>No pinned places yet. Add a location on the map when adding a place!</div>
        </div>
      ) : (
        <MapContainer center={center} zoom={11} style={{ height: "100%", width: "100%" }}>
          <TileLayer attribution='&copy; OpenStreetMap' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
          {userLoc && (
            <Marker position={[userLoc.lat, userLoc.lng]} icon={L.divIcon({ className: "me-pin", html: `<div style="background:#4A90D9;width:18px;height:18px;border-radius:50%;border:3px solid #fff;box-shadow:0 0 0 4px rgba(74,144,217,.3)"></div>`, iconSize: [18,18], iconAnchor: [9,9] })}>
              <Popup>You are here</Popup>
            </Marker>
          )}
          {markers.map(({ place: p, branch: b, key }) => (
            <Marker key={key} position={[b.lat, b.lng]} icon={p.visited ? pinVisitedIcon : pinWishlistIcon}
              eventHandlers={{ mouseover: (e) => e.target.openPopup(), mouseout: (e) => e.target.closePopup() }}>
              <Popup>
                <div style={{ fontFamily: "'DM Sans',sans-serif", minWidth: 150 }}>
                  {p.imageUrl && <div style={{ width: "100%", height: 90, borderRadius: 8, marginBottom: 6, background: `url(${p.imageUrl}) center/cover`, backgroundColor: PALETTE.accentSoft }} />}
                  <div style={{ fontWeight: 700, fontSize: 14, color: PALETTE.text, marginBottom: 4 }}>{p.name}</div>
                  {b.address && <div style={{ fontSize: 10, color: PALETTE.textLight, marginBottom: 4, lineHeight: 1.3 }}>{b.address}</div>}
                  {p.categories?.length > 0 && <div style={{ fontSize: 11, color: PALETTE.tagText, marginBottom: 2 }}>{p.categories.join(", ")}</div>}
                  {p.dietary?.length > 0 && <div style={{ fontSize: 11, color: PALETTE.dietTagText, marginBottom: 2 }}>{p.dietary.join(", ")}</div>}
                  {p.vibes?.length > 0 && <div style={{ fontSize: 11, color: PALETTE.vibeTagText, marginBottom: 4 }}>{p.vibes.join(", ")}</div>}
                  {p.rating > 0 && <div style={{ color: PALETTE.star, fontSize: 13 }}>{"★".repeat(p.rating)}</div>}
                  {p.cost && <div style={{ fontSize: 12, color: PALETTE.textMid, marginTop: 2 }}>{p.cost}</div>}
                  <div style={{ fontSize: 11, color: p.visited ? PALETTE.pinVisited : PALETTE.pinWishlist, marginTop: 2, fontWeight: 600 }}>{p.visited ? "✓ visited" : "want to visit"}</div>
                </div>
              </Popup>
            </Marker>
          ))}
        </MapContainer>
      )}
    </div>
  );
}

/* ── Plans Page ── */
function PlansPage({ plans, places, onSave, onDelete, isMobile }) {
  const [editing, setEditing] = useState(null); // plan being edited, or null
  const [picker, setPicker] = useState(false);

  const newPlan = () => setEditing({ id: gid(), name: "", stops: [] });

  if (editing) {
    const addStop = (place) => {
      setEditing(e => ({ ...e, stops: [...e.stops, { placeId: place.id, name: place.name, note: "", time: "" }] }));
      setPicker(false);
    };
    const updateStop = (i, k, v) => setEditing(e => ({ ...e, stops: e.stops.map((s, idx) => idx === i ? { ...s, [k]: v } : s) }));
    const removeStop = (i) => setEditing(e => ({ ...e, stops: e.stops.filter((_, idx) => idx !== i) }));
    const move = (i, dir) => setEditing(e => {
      const s = [...e.stops]; const j = i + dir;
      if (j < 0 || j >= s.length) return e;
      [s[i], s[j]] = [s[j], s[i]]; return { ...e, stops: s };
    });
    return (
      <div style={{ maxWidth: 640, margin: "0 auto" }}>
        <input value={editing.name} onChange={e => setEditing(p => ({ ...p, name: e.target.value }))} placeholder="Plan name — e.g. old town saturday"
          style={{ width: "100%", border: "none", borderBottom: `2px solid ${PALETTE.border}`, fontSize: 24, fontFamily: "'Playfair Display',serif", color: PALETTE.text, outline: "none", background: "transparent", padding: "6px 2px", marginBottom: 20, boxSizing: "border-box" }} />
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {editing.stops.map((s, i) => (
            <div key={i} style={{ background: PALETTE.card, border: `1px solid ${PALETTE.border}`, borderRadius: 12, padding: 14, display: "flex", gap: 12, alignItems: "flex-start" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 2, paddingTop: 2 }}>
                <button onClick={() => move(i, -1)} disabled={i === 0} style={{ border: "none", background: "transparent", cursor: i === 0 ? "default" : "pointer", fontSize: 14, color: i === 0 ? PALETTE.border : PALETTE.textMid, padding: 0 }}>▲</button>
                <span style={{ width: 24, height: 24, borderRadius: "50%", background: PALETTE.accent, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700 }}>{i + 1}</span>
                <button onClick={() => move(i, 1)} disabled={i === editing.stops.length - 1} style={{ border: "none", background: "transparent", cursor: i === editing.stops.length - 1 ? "default" : "pointer", fontSize: 14, color: i === editing.stops.length - 1 ? PALETTE.border : PALETTE.textMid, padding: 0 }}>▼</button>
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <span style={{ fontFamily: "'Playfair Display',serif", fontSize: 16, color: PALETTE.text }}>{s.name}</span>
                  <button onClick={() => removeStop(i)} style={{ border: "none", background: "transparent", cursor: "pointer", color: PALETTE.danger, fontSize: 16 }}>×</button>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <input value={s.time} onChange={e => updateStop(i, "time", e.target.value)} placeholder="time (optional) — e.g. 1:00 pm"
                    style={{ flex: "0 0 160px", border: `1.5px solid ${PALETTE.border}`, borderRadius: 8, padding: "6px 10px", fontSize: 13, fontFamily: "'DM Sans',sans-serif", color: PALETTE.text, outline: "none" }} />
                  <input value={s.note} onChange={e => updateStop(i, "note", e.target.value)} placeholder="note — e.g. get the matcha croissant"
                    style={{ flex: "1 1 200px", border: `1.5px solid ${PALETTE.border}`, borderRadius: 8, padding: "6px 10px", fontSize: 13, fontFamily: "'DM Sans',sans-serif", color: PALETTE.text, outline: "none" }} />
                </div>
              </div>
            </div>
          ))}
        </div>
        {picker ? (
          <div style={{ marginTop: 12, background: PALETTE.card, border: `1px solid ${PALETTE.border}`, borderRadius: 12, maxHeight: 260, overflowY: "auto" }}>
            {places.length === 0 && <div style={{ padding: 16, color: PALETTE.textLight, fontSize: 13 }}>No places in your tracker yet.</div>}
            {places.map(p => (
              <div key={p.id} onClick={() => addStop(p)} style={{ padding: "10px 14px", borderBottom: `1px solid ${PALETTE.border}`, cursor: "pointer", fontSize: 14, fontFamily: "'DM Sans',sans-serif", color: PALETTE.text }}
                onMouseEnter={e => e.currentTarget.style.background = PALETTE.accentSoft}
                onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                {p.name} {p.locations?.length > 0 && <span style={{ color: PALETTE.textLight, fontSize: 12 }}>· {p.locations.join(", ")}</span>}
              </div>
            ))}
          </div>
        ) : (
          <button onClick={() => setPicker(true)} style={{ marginTop: 12, width: "100%", padding: "12px", borderRadius: 12, border: `1.5px dashed ${PALETTE.accent}`, background: "transparent", color: PALETTE.accent, fontFamily: "'DM Sans',sans-serif", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>+ add a stop</button>
        )}
        <div style={{ display: "flex", gap: 10, marginTop: 24, justifyContent: "flex-end" }}>
          <button onClick={() => setEditing(null)} style={{ padding: "10px 20px", borderRadius: 10, border: `1.5px solid ${PALETTE.border}`, background: "transparent", color: PALETTE.textMid, fontFamily: "'DM Sans',sans-serif", fontSize: 14, cursor: "pointer" }}>Cancel</button>
          <button onClick={() => { if (!editing.name.trim()) { alert("Give your plan a name first!"); return; } onSave(editing); setEditing(null); }} style={{ padding: "10px 24px", borderRadius: 10, border: "none", background: PALETTE.accent, color: "#fff", fontFamily: "'DM Sans',sans-serif", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>Save Plan</button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20, flexWrap: "wrap", gap: 10 }}>
        <p style={{ color: PALETTE.textMid, fontSize: 14, margin: 0 }}>Build itineraries from places in your tracker — ordered stops with notes and times.</p>
        <button onClick={newPlan} style={{ padding: "10px 20px", borderRadius: 10, border: "none", background: PALETTE.accent, color: "#fff", fontFamily: "'DM Sans',sans-serif", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>+ New Plan</button>
      </div>
      {plans.length === 0 ? (
        <div style={{ textAlign: "center", padding: 60, color: PALETTE.textLight }}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>🗓️</div>
          <div style={{ fontSize: 15 }}>No plans yet. Make your first itinerary!</div>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(auto-fill, minmax(300px, 1fr))", gap: 16 }}>
          {plans.map(plan => (
            <div key={plan.id} style={{ background: PALETTE.card, borderRadius: 14, border: `1px solid ${PALETTE.border}`, padding: 20 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 }}>
                <h3 style={{ fontFamily: "'Playfair Display',serif", fontSize: 20, color: PALETTE.text, margin: 0 }}>{plan.name}</h3>
                <div style={{ display: "flex", gap: 6 }}>
                  <button onClick={() => setEditing(plan)} style={{ border: "none", background: "transparent", cursor: "pointer", fontSize: 14, color: PALETTE.textMid }}>✏️</button>
                  <button onClick={() => { if (confirm(`Delete plan "${plan.name}"?`)) onDelete(plan.id); }} style={{ border: "none", background: "transparent", cursor: "pointer", fontSize: 14, color: PALETTE.danger }}>🗑</button>
                </div>
              </div>
              {plan.stops.length === 0 ? (
                <div style={{ fontSize: 13, color: PALETTE.textLight }}>No stops yet.</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 0 }}>
                  {plan.stops.map((s, i) => (
                    <div key={i} style={{ display: "flex", gap: 10, paddingBottom: 12, position: "relative" }}>
                      <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                        <span style={{ width: 22, height: 22, borderRadius: "50%", background: PALETTE.accent, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 700, flexShrink: 0 }}>{i + 1}</span>
                        {i < plan.stops.length - 1 && <div style={{ width: 2, flex: 1, background: PALETTE.border, marginTop: 2 }} />}
                      </div>
                      <div style={{ flex: 1, paddingBottom: 4 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                          <span style={{ fontSize: 14, fontWeight: 600, color: PALETTE.text, fontFamily: "'DM Sans',sans-serif" }}>{s.name}</span>
                          {s.time && <span style={{ fontSize: 12, color: PALETTE.accent, fontWeight: 600 }}>{s.time}</span>}
                        </div>
                        {s.note && <div style={{ fontSize: 13, color: PALETTE.textMid, fontFamily: "'DM Sans',sans-serif", marginTop: 2 }}>{s.note}</div>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── CSV parsing ── */
function parseCSV(text) {
  const rows = [];
  let cur = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQ = false;
      else field += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === ",") { cur.push(field); field = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        cur.push(field); rows.push(cur); cur = []; field = "";
      } else field += c;
    }
  }
  if (field.length > 0 || cur.length > 0) { cur.push(field); rows.push(cur); }
  return rows.filter(r => r.some(cell => cell.trim() !== ""));
}

function CsvUpload({ onImport }) {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const pw = prompt("Enter the password to bulk upload:");
    if (pw === null) { e.target.value = ""; return; }
    if (pw !== DANGER_PASSWORD) { alert("Wrong password. Upload cancelled."); e.target.value = ""; return; }
    setBusy(true); setStatus("Reading file...");
    const text = await file.text();
    const rows = parseCSV(text);
    if (rows.length < 2) { setStatus("That file looks empty."); setBusy(false); return; }
    const headers = rows[0].map(h => h.trim().toLowerCase());
    const idx = (name) => headers.indexOf(name);
    const multi = (v) => (v || "").split(";").map(s => s.trim().toLowerCase()).filter(Boolean);
    const newPlaces = [];
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const get = (name) => { const j = idx(name); return j === -1 ? "" : (row[j] || "").trim(); };
      const name = get("name");
      if (!name) continue;
      const place = {
        id: gid(), name,
        categories: multi(get("categories")),
        dietary: multi(get("dietary")),
        vibes: multi(get("vibes")),
        cost: get("cost"),
        locations: multi(get("locations")),
        rating: Math.max(0, Math.min(5, parseInt(get("rating")) || 0)),
        visited: ["yes", "true", "1", "y"].includes(get("visited").toLowerCase()),
        website: get("website"), notes: get("notes"),
        imageUrl: "", branches: [], lat: null, lng: null, address: get("address")
      };
      setStatus(`Processing ${i}/${rows.length - 1}: ${name}...`);
      if (place.address) {
        const hit = await geocodeAddress(place.address);
        if (hit) { place.lat = hit.lat; place.lng = hit.lng; place.address = hit.address; place.branches = [{ address: hit.address, lat: hit.lat, lng: hit.lng }]; if (hit.town && !place.locations.includes(hit.town)) place.locations.push(hit.town); }
        await new Promise(r => setTimeout(r, 900)); // be nice to Nominatim
      }
      newPlaces.push(place);
    }
    setStatus(`Importing ${newPlaces.length} places...`);
    await onImport(newPlaces);
    setStatus(`✓ Imported ${newPlaces.length} places!`);
    setBusy(false);
    e.target.value = "";
  };
  return (
    <div style={{ background: PALETTE.card, borderRadius: 14, border: `1px solid ${PALETTE.border}`, padding: 20 }}>
      <h3 style={{ fontFamily: "'Playfair Display',serif", fontSize: 18, color: PALETTE.text, margin: "0 0 8px" }}>📥 Bulk CSV Upload</h3>
      <p style={{ fontSize: 13, color: PALETTE.textMid, margin: "0 0 6px", lineHeight: 1.5 }}>
        Password-protected. Upload a CSV with these columns (only <b>name</b> is required):
      </p>
      <code style={{ display: "block", fontSize: 11, background: PALETTE.accentSoft, padding: "8px 10px", borderRadius: 8, color: PALETTE.textMid, marginBottom: 6, wordBreak: "break-word" }}>
        name, categories, dietary, vibes, cost, locations, rating, visited, website, notes, address
      </code>
      <p style={{ fontSize: 12, color: PALETTE.textLight, margin: "0 0 14px", lineHeight: 1.5 }}>
        Multiple values (categories, dietary, vibes, locations) separated by semicolons — e.g. <b>bakery;cafe</b>. rating 0–5, visited yes/no. If an address is given it'll be geocoded for a map pin (slower).
      </p>
      <label style={{ padding: "10px 20px", borderRadius: 10, border: `1.5px solid ${PALETTE.accent}`, background: busy ? PALETTE.accentSoft : "transparent", color: PALETTE.accent, fontFamily: "'DM Sans',sans-serif", fontSize: 14, fontWeight: 600, cursor: busy ? "default" : "pointer", display: "inline-block" }}>
        {busy ? "Working..." : "Choose CSV file"}
        <input type="file" accept=".csv" onChange={handleFile} disabled={busy} style={{ display: "none" }} />
      </label>
      {status && <div style={{ marginTop: 10, fontSize: 13, color: PALETTE.textMid, fontFamily: "'DM Sans',sans-serif" }}>{status}</div>}
    </div>
  );
}

/* ── Main App ── */
export default function App() {
  const isMobile = useIsMobile();
  const [places, setPlaces] = useState([]);
  const [config, setConfig] = useState(EMPTY_CONFIG);
  const [plans, setPlans] = useState([]);
  const [view, setView] = useState("overview");
  const [activeCats, setActiveCats] = useState([]);
  const [activeDiet, setActiveDiet] = useState([]);
  const [activeVibes, setActiveVibes] = useState([]);
  const [activeLoc, setActiveLoc] = useState(null);
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState(null);
  const [catModal, setCatModal] = useState(null);
  const [page, setPage] = useState("tracker");
  const [loading, setLoading] = useState(true);
  const [userLoc, setUserLoc] = useState(null);
  const [nearMe, setNearMe] = useState(false);
  const [geoMsg, setGeoMsg] = useState("");

  const [user, setUser] = useState(null);
  const [copying, setCopying] = useState(false);

  const loadEverything = async () => {
    try {
      const [pl, cfg, plansData] = await Promise.all([dbLoadPlaces(), dbLoadConfig(), dbLoadPlans()]);
      setPlaces(pl); setConfig(cfg); setPlans(plansData);
    } catch (e) {
      console.error(e);
      alert("Couldn't load your places. Please refresh.");
    }
    setLoading(false);
  };

  useEffect(() => { loadEverything(); }, []);
  useEffect(() => onAuthStateChanged(auth, setUser), []);

  const handleCopy = async () => {
    setCopying(true);
    try {
      const n = await copyFromSupabase();
      await loadEverything();
      alert(`Copied ${n} places.`);
    } catch (e) {
      console.error(e);
      alert("Copy failed: " + e.message);
    }
    setCopying(false);
  };

  const handleSave = async (place) => {
    const exists = places.find(p => p.id === place.id);
    const updated = exists ? places.map(p => p.id === place.id ? place : p) : [...places, place];
    setPlaces(updated); setModal(null);
    await dbUpsertPlace(place);
  };
  const handleDelete = async (pid) => {
    setPlaces(places.filter(p => p.id !== pid)); setModal(null);
    await dbDeletePlace(pid);
  };
  const saveConfigKey = async (key, value) => {
    setConfig(c => ({ ...c, [key]: value }));
    await dbSaveConfig(key, value);
  };
  const addToConfig = (key, val) => {
    const v = (val || "").trim().toLowerCase();
    if (!v) return;
    setConfig(c => {
      if (c[key].includes(v)) return c;
      const updated = [...c[key], v].sort();
      dbSaveConfig(key, updated);
      return { ...c, [key]: updated };
    });
  };
  const handleAddLocation = (loc) => addToConfig("locations", loc);
  const handleAddDietary = (d) => addToConfig("dietary", d);
  const handleAddVibe = (v) => addToConfig("vibes", v);
  const handleAddCategory = (c) => addToConfig("categories", c);

  // Plans handlers
  const handleSavePlan = async (plan) => {
    const exists = plans.find(p => p.id === plan.id);
    setPlans(exists ? plans.map(p => p.id === plan.id ? plan : p) : [...plans, plan]);
    await dbUpsertPlan(plan);
  };
  const handleDeletePlan = async (id) => {
    setPlans(plans.filter(p => p.id !== id));
    await dbDeletePlan(id);
  };

  // Bulk CSV import
  const handleBulkImport = async (newPlaces) => {
    setPlaces(prev => [...prev, ...newPlaces].sort((a, b) => a.name.localeCompare(b.name)));
    for (const p of newPlaces) {
      // fold any new locations into config
      p.locations?.forEach(l => addToConfig("locations", l));
      p.categories?.forEach(c => addToConfig("categories", c));
      p.dietary?.forEach(d => addToConfig("dietary", d));
      p.vibes?.forEach(v => addToConfig("vibes", v));
      await dbUpsertPlace(p);
    }
  };

  const toggleIn = (arr, setArr, val) => setArr(arr.includes(val) ? arr.filter(x => x !== val) : [...arr, val]);

  const findMe = () => {
    if (!navigator.geolocation) { setGeoMsg("Geolocation not supported on this device."); return; }
    setGeoMsg("Finding you...");
    navigator.geolocation.getCurrentPosition(
      pos => { setUserLoc({ lat: pos.coords.latitude, lng: pos.coords.longitude }); setNearMe(true); setGeoMsg(""); setView("map"); },
      () => setGeoMsg("Couldn't get your location — check location permissions (only works on the live https site)."),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const surprise = () => {
    const pool = places.filter(p => !p.visited);
    if (pool.length === 0) { alert("No unvisited places to surprise you with!"); return; }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    setModal(pick);
  };

  // nearest-branch distance for a place
  const placeDistance = (p) => {
    if (!userLoc) return null;
    const branches = (p.branches && p.branches.length > 0) ? p.branches : (p.lat && p.lng ? [{ lat: p.lat, lng: p.lng }] : []);
    let best = null;
    branches.forEach(b => { if (b.lat && b.lng) { const d = distanceMiles(userLoc.lat, userLoc.lng, b.lat, b.lng); if (best == null || d < best) best = d; } });
    return best;
  };

  let filtered = places.filter(p => {
    if (activeCats.length && !activeCats.every(c => p.categories?.includes(c))) return false;
    if (activeDiet.length && !activeDiet.every(d => p.dietary?.includes(d))) return false;
    if (activeVibes.length && !activeVibes.some(v => p.vibes?.includes(v))) return false;
    if (activeLoc && !p.locations?.includes(activeLoc)) return false;
    if (view === "want" && p.visited) return false;
    if (search) {
      const q = search.toLowerCase();
      return p.name.toLowerCase().includes(q) || p.categories?.some(c => c.includes(q)) || p.locations?.some(l => l.includes(q)) || p.dietary?.some(d => d.includes(q)) || p.vibes?.some(v => v.includes(q));
    }
    return true;
  });

  if (view === "rating") filtered = [...filtered].sort((a, b) => (b.rating || 0) - (a.rating || 0));
  else if (view === "cost") filtered = [...filtered].sort((a, b) => { const idx = t => config.costTiers.indexOf(t); return (idx(a.cost) === -1 ? 99 : idx(a.cost)) - (idx(b.cost) === -1 ? 99 : idx(b.cost)); });
  else filtered = [...filtered].sort((a, b) => a.name.localeCompare(b.name));

  if (nearMe && userLoc) {
    filtered = filtered.map(p => ({ p, d: placeDistance(p) })).filter(x => x.d != null).sort((a, b) => a.d - b.d).map(x => x.p);
  }

  const catCounts = {};
  places.forEach(p => p.categories?.forEach(c => { catCounts[c] = (catCounts[c] || 0) + 1; }));
  const locCounts = {};
  places.forEach(p => p.locations?.forEach(l => { locCounts[l] = (locCounts[l] || 0) + 1; }));

  if (loading) return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", background: PALETTE.bg }}>
      <span style={{ fontFamily: "'DM Sans',sans-serif", color: PALETTE.textLight }}>Loading your places...</span>
    </div>
  );

  const navBtn = (label, value) => (
    <button key={value} onClick={() => { setPage(value); setActiveLoc(null); }}
      style={{ padding: "8px 18px", borderRadius: 10, border: page === value ? "none" : `1.5px solid ${PALETTE.border}`, background: page === value ? PALETTE.text : "transparent", color: page === value ? "#fff" : PALETTE.textMid, fontFamily: "'DM Sans',sans-serif", fontSize: 13, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" }}>{label}</button>
  );

  const viewTab = (label, value) => (
    <button key={value} onClick={() => { setView(value); if (value !== "map") setNearMe(false); }}
      style={{ padding: "6px 14px", borderRadius: 8, border: "none", background: view === value ? PALETTE.text : "transparent", color: view === value ? "#fff" : PALETTE.textMid, fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "'DM Sans',sans-serif", whiteSpace: "nowrap" }}>{label}</button>
  );

  const totalVisited = places.filter(p => p.visited).length;

  return (
    <div style={{ background: PALETTE.bg, minHeight: "100vh", fontFamily: "'DM Sans',sans-serif" }}>
      <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Playfair+Display:wght@500;600;700&display=swap" rel="stylesheet" />

      {/* HEADER */}
      <div style={{ padding: isMobile ? "20px 16px 0" : "28px 28px 0", maxWidth: 1280, margin: "0 auto" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 12 }}>
          <div>
            <h1 style={{ fontFamily: "'Playfair Display',serif", fontSize: isMobile ? 26 : 32, color: PALETTE.text, margin: "0 0 4px", letterSpacing: "-.5px" }}>dmv+ tracker</h1>
            <p style={{ color: PALETTE.textLight, fontSize: 14, margin: 0 }}>{places.length} places · {totalVisited} visited{plans.length > 0 ? ` · ${plans.length} plans` : ""}</p>
          </div>
          {page === "tracker" && (
            <button onClick={() => setModal({})} style={{ padding: "10px 22px", borderRadius: 10, border: "none", background: PALETTE.accent, color: "#fff", fontFamily: "'DM Sans',sans-serif", fontSize: 14, fontWeight: 600, cursor: "pointer", boxShadow: "0 4px 12px rgba(212,130,154,.3)" }}>+ Add Place</button>
          )}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 12, fontSize: 12 }}>
          <button onClick={user ? signOutUser : signIn}>{user ? `Sign out (${user.email})` : "Sign in to edit"}</button>
          {user && places.length === 0 && (
            <button onClick={handleCopy} disabled={copying}>{copying ? "Copying..." : "Copy my places from Supabase"}</button>
          )}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 20, flexWrap: "wrap" }}>
          {navBtn("🍽 Tracker", "tracker")}
          {navBtn("🗓️ Plans", "plans")}
          {navBtn("⚙️ Settings", "settings")}
        </div>
      </div>

      <div style={{ maxWidth: 1280, margin: "0 auto", padding: isMobile ? "16px 16px 40px" : "20px 28px 40px" }}>

        {/* ── PLANS ── */}
        {page === "plans" && <PlansPage plans={plans} places={places} onSave={handleSavePlan} onDelete={handleDeletePlan} isMobile={isMobile} />}

        {/* ── SETTINGS ── */}
        {page === "settings" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <ListManager title="Categories" icon="📂" items={config.categories} onUpdate={v => saveConfigKey("categories", v)} />
            <ListManager title="Dietary" icon="🥗" items={config.dietary} onUpdate={v => saveConfigKey("dietary", v)} />
            <ListManager title="Vibes" icon="✨" items={config.vibes} onUpdate={v => saveConfigKey("vibes", v)} />
            <ListManager title="Cost Tiers" icon="💰" items={config.costTiers} onUpdate={v => saveConfigKey("costTiers", v)} />
            <LocationManager items={config.locations} onUpdate={v => saveConfigKey("locations", v)} />
            <CsvUpload onImport={handleBulkImport} />
            <div style={{ background: PALETTE.dangerBg, borderRadius: 14, padding: 20 }}>
              <h3 style={{ fontFamily: "'Playfair Display',serif", fontSize: 18, color: PALETTE.danger, margin: "0 0 8px" }}>⚠️ Danger Zone</h3>
              <p style={{ fontSize: 13, color: PALETTE.textMid, margin: "0 0 12px" }}>Password-protected. Clears every place.</p>
              <button onClick={async () => {
                const pw = prompt("Enter password to clear ALL places:");
                if (pw === null) return;
                if (pw !== DANGER_PASSWORD) { alert("Wrong password."); return; }
                if (confirm("Delete ALL places? This cannot be undone.")) { setPlaces([]); await dbClearAllPlaces(); }
              }} style={{ padding: "10px 18px", borderRadius: 10, border: `1.5px solid ${PALETTE.danger}`, background: "transparent", color: PALETTE.danger, fontFamily: "'DM Sans',sans-serif", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>Clear All Places</button>
            </div>
          </div>
        )}

        {/* ── TRACKER ── */}
        {page === "tracker" && (
          <div style={{ display: isMobile ? "block" : "flex", gap: 24, alignItems: "flex-start" }}>
            {/* Sidebar: locations */}
            <div style={{ flex: isMobile ? "none" : "0 0 200px", width: isMobile ? "auto" : 200, marginBottom: isMobile ? 20 : 0 }}>
              <div style={{ background: PALETTE.card, borderRadius: 14, border: `1px solid ${PALETTE.border}`, overflow: "hidden" }}>
                <div style={{ padding: "12px 16px", borderBottom: `1px solid ${PALETTE.border}`, fontFamily: "'Playfair Display',serif", fontSize: 16, color: PALETTE.text }}>📍 Locations</div>
                <div style={{ maxHeight: isMobile ? 160 : 420, overflowY: "auto" }}>
                  <div onClick={() => setActiveLoc(null)} style={{ padding: "9px 16px", cursor: "pointer", fontSize: 13, fontFamily: "'DM Sans',sans-serif", background: !activeLoc ? PALETTE.accentSoft : "transparent", color: !activeLoc ? PALETTE.accent : PALETTE.textMid, fontWeight: !activeLoc ? 600 : 400, display: "flex", justifyContent: "space-between" }}>
                    <span>all places</span><span>{places.length}</span>
                  </div>
                  {config.locations.map(loc => (
                    <div key={loc} onClick={() => setActiveLoc(activeLoc === loc ? null : loc)} style={{ padding: "9px 16px", cursor: "pointer", fontSize: 13, fontFamily: "'DM Sans',sans-serif", background: activeLoc === loc ? PALETTE.accentSoft : "transparent", color: activeLoc === loc ? PALETTE.accent : PALETTE.textMid, fontWeight: activeLoc === loc ? 600 : 400, display: "flex", justifyContent: "space-between", gap: 8 }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{loc}</span><span style={{ flexShrink: 0 }}>{locCounts[loc] || 0}</span>
                    </div>
                  ))}
                </div>
                <div style={{ padding: "10px 12px", borderTop: `1px solid ${PALETTE.border}`, display: "flex", gap: 6 }}>
                  <CitySearch onSelect={handleAddLocation} />
                </div>
              </div>
            </div>

            {/* Main column */}
            <div style={{ flex: 1, minWidth: 0 }}>
              {/* Category chip bar — click toggles filter, ⓘ opens stats */}
              {config.categories.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
                  {config.categories.map(cat => (
                    <Chip key={cat} label={`${cat}${catCounts[cat] ? ` ${catCounts[cat]}` : ""}`}
                      active={activeCats.includes(cat)}
                      onClick={() => toggleIn(activeCats, setActiveCats, cat)}
                      onInfo={() => setCatModal(cat)} />
                  ))}
                </div>
              )}

              {/* Dietary filter bar (green, AND) */}
              {config.dietary.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12, alignItems: "center" }}>
                  <span style={{ fontSize: 12, color: PALETTE.textLight, fontWeight: 600 }}>🥗</span>
                  {config.dietary.map(d => (
                    <Chip key={d} label={d} green active={activeDiet.includes(d)} onClick={() => toggleIn(activeDiet, setActiveDiet, d)} />
                  ))}
                </div>
              )}

              {/* Vibes filter bar (blue, OR) */}
              {config.vibes.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16, alignItems: "center" }}>
                  <span style={{ fontSize: 12, color: PALETTE.textLight, fontWeight: 600 }}>✨</span>
                  {config.vibes.map(v => (
                    <Chip key={v} label={v} blue active={activeVibes.includes(v)} onClick={() => toggleIn(activeVibes, setActiveVibes, v)} />
                  ))}
                </div>
              )}

              {/* Controls row */}
              <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
                <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search places..."
                  style={{ border: `1.5px solid ${PALETTE.border}`, borderRadius: 10, padding: "8px 14px", fontSize: 13, fontFamily: "'DM Sans',sans-serif", color: PALETTE.text, outline: "none", flex: "1 1 180px", minWidth: 120, background: "#fff" }} />
                <button onClick={findMe} style={{ padding: "8px 14px", borderRadius: 10, border: `1.5px solid ${nearMe ? PALETTE.accent : PALETTE.border}`, background: nearMe ? PALETTE.accent : "#fff", color: nearMe ? "#fff" : PALETTE.textMid, fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "'DM Sans',sans-serif", whiteSpace: "nowrap" }}>📍 near me</button>
                <button onClick={surprise} style={{ padding: "8px 14px", borderRadius: 10, border: `1.5px solid ${PALETTE.border}`, background: "#fff", color: PALETTE.textMid, fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "'DM Sans',sans-serif", whiteSpace: "nowrap" }}>🎲 surprise me</button>
              </div>

              {geoMsg && <div style={{ fontSize: 12, color: PALETTE.textMid, marginBottom: 12 }}>{geoMsg}</div>}

              {/* View tabs — horizontal scroll on mobile */}
              <div style={{ display: "flex", gap: 4, background: PALETTE.card, borderRadius: 10, border: `1.5px solid ${PALETTE.border}`, padding: 3, marginBottom: 20, overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
                {viewTab("overview", "overview")}
                {viewTab("by rating", "rating")}
                {viewTab("by cost", "cost")}
                {viewTab("want to visit", "want")}
                {viewTab("🗺️ map", "map")}
              </div>

              {/* Active filter summary */}
              {(activeCats.length > 0 || activeDiet.length > 0 || activeVibes.length > 0 || activeLoc || nearMe) && (
                <div style={{ display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
                  <span style={{ fontSize: 12, color: PALETTE.textLight }}>filtering:</span>
                  {activeLoc && <Chip label={`📍 ${activeLoc}`} active onClick={() => setActiveLoc(null)} onRemove={() => setActiveLoc(null)} small />}
                  {activeCats.map(c => <Chip key={c} label={c} active small onClick={() => toggleIn(activeCats, setActiveCats, c)} onRemove={() => toggleIn(activeCats, setActiveCats, c)} />)}
                  {activeDiet.map(d => <Chip key={d} label={d} green active small onClick={() => toggleIn(activeDiet, setActiveDiet, d)} onRemove={() => toggleIn(activeDiet, setActiveDiet, d)} />)}
                  {activeVibes.map(v => <Chip key={v} label={v} blue active small onClick={() => toggleIn(activeVibes, setActiveVibes, v)} onRemove={() => toggleIn(activeVibes, setActiveVibes, v)} />)}
                  {nearMe && <Chip label="near me" active small onClick={() => setNearMe(false)} onRemove={() => setNearMe(false)} />}
                  <button onClick={() => { setActiveCats([]); setActiveDiet([]); setActiveVibes([]); setActiveLoc(null); setNearMe(false); }} style={{ border: "none", background: "transparent", color: PALETTE.textLight, fontSize: 12, cursor: "pointer", textDecoration: "underline" }}>clear all</button>
                </div>
              )}

              {/* MAP or GRID */}
              {view === "map" ? (
                <MapView places={filtered} userLoc={userLoc} />
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(auto-fill, minmax(240px, 1fr))", gap: 16 }}>
                  {filtered.map(p => <PlaceCard key={p.id} place={p} onClick={setModal} distance={nearMe ? placeDistance(p) : null} />)}
                  {filtered.length === 0 && (
                    <div style={{ gridColumn: "1/-1", textAlign: "center", padding: 60, color: PALETTE.textLight }}>
                      <div style={{ fontSize: 40, marginBottom: 12 }}>🍡</div>
                      <div style={{ fontSize: 15 }}>{places.length === 0 ? "No places yet. Add your first spot!" : "No places match your filters."}</div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {modal !== null && (
        <PlaceModal place={modal.id ? modal : null} config={config} onSave={handleSave} onClose={() => setModal(null)} onDelete={handleDelete}
          onAddLocation={handleAddLocation} onAddDietary={handleAddDietary} onAddVibe={handleAddVibe} onAddCategory={handleAddCategory} />
      )}
      {catModal && <CategoryModal category={catModal} places={places} onClose={() => setCatModal(null)} />}
    </div>
  );
}
