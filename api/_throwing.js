/**
 * Throwing programs: reads an athlete's Google Sheet (written by the pitching coach)
 * and turns it into the doc the portal's Throwing tab shows. No Google login: the
 * sheets and their folder are shared "anyone with the link", so the folder listing
 * and each sheet's .xlsx export are plain HTTPS fetches.
 *
 * Not a route (underscore prefix): imported by api/training.js, which owns auth
 * and storage. Nothing here touches Redis.
 *
 * Sheet template (144 workbooks surveyed 2026-12-06):
 *   Schedule            one row per week: Start | End | Monday..Sunday | Notes | Goals for this block:
 *   <session sheets>    "Back Leg Focus", "MediumPatterning", "High Intent (VeloBullpen)", arm care...
 *                       sections (Warm Up, Notes, Throwing) with Exercise | Sets | Reps | Load | Notes | Video
 *   Velocity Metrics    Date | Peak Velo (mph) | Avg Velo (mph) | Notes
 *   Arm Strength Metrics  Date | ER1 | ER2 | ER AVG | IR1 | IR2 | IR AVG | ER/IR
 */
import zlib from "zlib";

export const FOLDER_ID = process.env.THROW_FOLDER_ID || "1iNhUfccZffWsca0m1z-LBgMHr0McGDcH";
export const DOC_V = 1;   // bump when the doc shape changes so cached copies are re-read
export const SHEET_ID = /^[A-Za-z0-9_-]{20,80}$/;
const UA = { "User-Agent": "Mozilla/5.0 (compatible; rpm-portal/1.0)" };

// ─── Fetching ────────────────────────────────────────────────────────────────
export async function fetchFolder(folderId = FOLDER_ID) {
  const r = await fetch(`https://drive.google.com/embeddedfolderview?id=${folderId}`, { headers: UA, redirect: "follow" });
  if (!r.ok) throw new Error(`Folder listing failed (${r.status})`);
  return parseFolder(await r.text());
}

// -> [{id, title}] for every Google Sheet in the folder listing page.
export function parseFolder(html) {
  const out = [], seen = new Set();
  const re = /id="entry-([A-Za-z0-9_-]+)"[\s\S]*?<div class="flip-entry-title">([^<]*)<\/div>/g;
  let m;
  while ((m = re.exec(html))) {
    const chunk = m[0];
    if (!/docs\.google\.com\/spreadsheets\/d\//.test(chunk) || seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ id: m[1], title: xml(m[2]).trim() });
  }
  return out;
}

export async function fetchWorkbook(sheetId) {
  if (!SHEET_ID.test(sheetId || "")) throw new Error("Bad sheet id");
  const r = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx`, { headers: UA, redirect: "follow" });
  const type = r.headers.get("content-type") || "";
  if (!r.ok || /text\/html/i.test(type)) throw new Error(r.status === 404 || r.status === 410 ? "The sheet was deleted" : "The sheet isn't shared by link anymore");
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 12 * 1024 * 1024) throw new Error("The sheet is too large to read");
  return buf;
}

// ─── .xlsx reading (zip + the handful of XML parts we need, no dependencies) ──
function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("Not a spreadsheet file");
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const files = {};
  for (let i = 0; i < count && buf.readUInt32LE(p) === 0x02014b50; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    files[name] = { method, csize, local };
    p += 46 + nlen + xlen + clen;
  }
  return (name) => {
    const f = files[name];
    if (!f) return null;
    const start = f.local + 30 + buf.readUInt16LE(f.local + 26) + buf.readUInt16LE(f.local + 28);
    const raw = buf.subarray(start, start + f.csize);
    return (f.method === 0 ? raw : zlib.inflateRawSync(raw)).toString("utf8");
  };
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function xml(s) {
  return String(s == null ? "" : s).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (all, c) =>
    c[0] === "#" ? String.fromCodePoint(c[1] === "x" ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10)) : ENT[c] ?? all);
}
const attr = (tag, name) => { const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag); return m ? xml(m[1]) : null; };
const texts = (frag) => { let s = "", m; const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g; while ((m = re.exec(frag))) s += xml(m[1]); return s; };
const colIndex = (letters) => { let n = 0; for (const ch of letters) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

// -> [{title, hidden, rows: Map(rowNumber -> [cell value by column]), links: {"G5": url}}]
function workbook(buf) {
  const read = unzip(buf);
  const wb = read("xl/workbook.xml");
  if (!wb) throw new Error("Not a spreadsheet file");
  const rels = {};
  for (const m of (read("xl/_rels/workbook.xml.rels") || "").matchAll(/<Relationship\s[^>]*>/g)) rels[attr(m[0], "Id")] = attr(m[0], "Target");
  const shared = [];
  for (const m of (read("xl/sharedStrings.xml") || "").matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(m[1] ? texts(m[1].replace(/<rPh[\s\S]*?<\/rPh>/g, "")) : "");
  const sheets = [];
  for (const m of wb.matchAll(/<sheet\s[^>]*>/g)) {
    const target = rels[attr(m[0], "r:id")];
    if (!target) continue;
    const path = target.startsWith("/") ? target.slice(1) : "xl/" + target;
    const body = read(path);
    if (body == null) continue;
    const rows = new Map();
    for (const c of body.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /(?:^|\s)r="([A-Z]+)(\d+)"/.exec(c[1]);
      if (!ref || c[2] == null) continue;
      const t = attr(c[1], "t");
      const v = /<v>([\s\S]*?)<\/v>/.exec(c[2]);
      let val = null;
      if (t === "s") val = v ? shared[+v[1]] ?? "" : "";
      else if (t === "inlineStr") val = texts(c[2]);
      else if (t === "str" || t === "e") val = v ? xml(v[1]) : "";
      else if (t === "b") val = v ? v[1] === "1" : null;
      else if (v) { const n = Number(v[1]); val = Number.isFinite(n) ? n : xml(v[1]); }
      if (val == null || val === "") continue;
      const r = +ref[2];
      if (!rows.has(r)) rows.set(r, []);
      rows.get(r)[colIndex(ref[1])] = val;
    }
    const links = {};
    if (/<hyperlink\s/.test(body)) {
      const srels = {};
      const rp = path.replace(/([^/]+)$/, "_rels/$1.rels");
      for (const r of (read(rp) || "").matchAll(/<Relationship\s[^>]*>/g)) srels[attr(r[0], "Id")] = attr(r[0], "Target");
      for (const h of body.matchAll(/<hyperlink\s[^>]*>/g)) {
        const url = srels[attr(h[0], "r:id")], ref = (attr(h[0], "ref") || "").split(":")[0];
        if (ref && /^https:\/\//i.test(url || "")) links[ref] = url;
      }
    }
    sheets.push({ title: attr(m[0], "name") || "", hidden: /state="(hidden|veryHidden)"/.test(m[0]), rows, links });
  }
  return sheets;
}

// ─── Values ──────────────────────────────────────────────────────────────────
const isSerial = (v) => typeof v === "number" && v > 30000 && v < 70000;       // 1982..2091 as a sheet date
const serialDate = (v) => new Date(Date.UTC(1899, 11, 30) + Math.floor(v + 1e-6) * 864e5);
const iso = (d) => d.toISOString().slice(0, 10);
const letter = (i) => { let s = ""; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const clean = (v) => String(v).replace(/\s+/g, " ").trim();
function num(v) { return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100); }
// A cell as the coach meant it. Sheets turns a typed "8-10" into a date (Aug 10); show it as typed.
function show(v) {
  if (v == null) return "";
  if (typeof v === "number") { if (isSerial(v)) { const d = serialDate(v); return `${d.getUTCMonth() + 1}-${d.getUTCDate()}`; } return num(v); }
  if (typeof v === "boolean") return v ? "Yes" : "";
  return clean(v);
}
function anyDate(v) {
  if (isSerial(v)) return serialDate(v);
  if (typeof v === "string") {
    const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(v.trim());
    if (m) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; const d = new Date(Date.UTC(y, +m[1] - 1, +m[2])); if (!isNaN(d)) return d; }
  }
  return null;
}
const key = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

// ─── Schedule ────────────────────────────────────────────────────────────────
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
function schedule(sheet, today) {
  const nums = [...sheet.rows.keys()].sort((a, b) => a - b);
  const head = nums.slice(0, 4).find((r) => (sheet.rows.get(r) || []).some((v) => key(v) === "monday"));
  if (head == null) return { weeks: [], goals: [], problem: "The Schedule tab has no Monday to Sunday header row." };
  const h = Array.from(sheet.rows.get(head), key);
  const dayCols = DAYS.map((d) => h.indexOf(d));
  const first = Math.min(...dayCols.filter((c) => c >= 0));
  const notesCol = h.indexOf("notes");
  const goalsCol = h.findIndex((x) => x.startsWith("goals"));
  const weeks = [], goals = [];
  let prev = null;
  for (const r of nums) {
    if (r <= head) continue;
    const row = sheet.rows.get(r);
    if (goalsCol >= 0 && typeof row[goalsCol] === "string" && clean(row[goalsCol])) goals.push(clean(row[goalsCol]).replace(/^[-•]\s*/, ""));
    const days = dayCols.map((c) => (c >= 0 && row[c] != null ? show(row[c]) : ""));
    let start = null;
    for (let c = 0; c < first && !start; c++) start = anyDate(row[c]);
    if (!start && !days.some(Boolean)) continue;
    if (start) {
      // A year typed wrong around New Year puts a week ~52 weeks behind its neighbours.
      if (prev && start < prev) for (const add of [364, 371]) { const t = new Date(+start + add * 864e5); if (t > prev && t - prev <= 21 * 864e5) { start = t; break; } }
      start = new Date(+start - ((start.getUTCDay() + 6) % 7) * 864e5);  // columns run Monday to Sunday
      prev = start;
    }
    weeks.push({ start: start ? iso(start) : null, days, notes: notesCol >= 0 && row[notesCol] != null ? show(row[notesCol]) : "" });
  }
  const dated = weeks.filter((w) => w.start);
  let keep;
  if (dated.length) {
    const from = iso(new Date(+today - 84 * 864e5));
    const byStart = new Map();
    for (const w of dated) if (w.start >= from) byStart.set(w.start, w);   // a repeated week: the later row wins
    keep = [...byStart.values()].sort((a, b) => a.start.localeCompare(b.start));
  } else keep = weeks.filter((w) => w.days.some(Boolean)).slice(-12);
  return { weeks: keep, goals: goals.slice(0, 12), lastDated: dated.length ? dated.map((w) => w.start).sort().pop() : null };
}

// ─── Session sheets ──────────────────────────────────────────────────────────
// Section headings the template uses. Anything else alone on a line is a heading only
// when a column-header row follows it; otherwise it is an item ("Dynamic Warm Up") or a
// sentence of instructions ("50-60% effort, just moving the arm").
const TITLES = new Set(["warmup", "throwing", "notes", "effortlevel", "armcare", "prethrowing", "coachnotes", "evalfocus", "postevalarmcare", "cooldown", "postthrowing"]);
const TEXT_ONLY = new Set(["notes", "effortlevel", "coachnotes", "evalfocus"]);
const FIELD = { exercise: "name", sets: "sets", reps: "reps", load: "load", weight: "load", notes: "notes", note: "notes", video: "video", videos: "video" };
const sentence = (s) => s.length > 44 || /[%,.]|\beffort\b/i.test(s);

function session(sheet) {
  const nums = [...sheet.rows.keys()].sort((a, b) => a - b);
  const headerOf = (row) => {
    const b = row.findIndex((v) => key(v) === "exercise");
    if (b < 0 || !row.some((v, i) => i !== b && FIELD[key(v)])) return null;
    const cols = {};
    row.forEach((v, i) => { const f = FIELD[key(v)]; if (f && cols[f] == null) cols[f] = i; });
    return cols;
  };
  const firstHeader = nums.map((r) => headerOf(sheet.rows.get(r))).find(Boolean);
  if (!firstHeader) return null;
  let cols = firstHeader;                       // rows above the first header sit in the same columns
  const sections = [];
  let cur = null;
  const open = (title) => { cur = { title, notes: [], rows: [] }; sections.push(cur); return cur; };
  const sec = () => cur || open("");
  nums.forEach((r, idx) => {
    const row = sheet.rows.get(r);
    const hdr = headerOf(row);
    if (hdr) { cols = hdr; if (!cur || cur.rows.some((x) => x.sets || x.reps || x.load)) open(""); return; }
    const filled = row.map((v, i) => (v == null ? -1 : i)).filter((i) => i >= 0);
    if (!filled.length) return;
    const name = row[cols.name] != null ? show(row[cols.name]) : "";
    const label = cols.name > 0 && row[cols.name - 1] != null ? show(row[cols.name - 1]) : "";
    const rest = filled.filter((i) => i !== cols.name && i !== cols.name - 1).map((i) => show(row[i])).filter((s) => s && !FIELD[key(s)]);
    if (!name) {
      // Text parked beside the table (coach comments), or a stray slot letter.
      const text = rest.filter((s) => s.length > 3).join(" · ");
      if (text) sec().notes.push(text);
      return;
    }
    if (key(name) === "exercise") return;
    if (!label && TITLES.has(key(name)) && !rest.some((s) => /^\d/.test(s) && s.length < 8)) {
      open(name);
      for (const s of rest) cur.notes.push(s);
      return;
    }
    if (!label && !rest.length) {
      const next = nums[idx + 1] != null ? sheet.rows.get(nums[idx + 1]) : null;
      if (next && headerOf(next)) { open(name); return; }
      if (sentence(name) || (cur && TEXT_ONLY.has(key(cur.title)) && !cur.rows.length)) { sec().notes.push(name); return; }
      sec().rows.push({ a: "", name });
      return;
    }
    const get = (f) => (cols[f] != null && row[cols[f]] != null ? show(row[cols[f]]) : "");
    const item = { a: label.length <= 4 ? label : "", name, sets: get("sets"), reps: get("reps"), load: get("load"), notes: get("notes") };
    const url = (cols.video != null && sheet.links[letter(cols.video) + r]) || sheet.links[letter(cols.name) + r] || null;
    if (url) item.video = url;
    for (const k of Object.keys(item)) if (item[k] === "" && k !== "a") delete item[k];
    sec().rows.push(item);
  });
  const out = sections.filter((s) => s.rows.length || s.notes.length);
  return out.some((s) => s.rows.some((x) => x.sets || x.reps || x.load)) ? { title: sheet.title, sections: out } : null;
}

// ─── Metrics tabs (Velocity Metrics, Arm Strength Metrics, ...) ──────────────
function metrics(sheet) {
  const nums = [...sheet.rows.keys()].sort((a, b) => a - b);
  const head = nums.slice(0, 4).find((r) => key((sheet.rows.get(r) || [])[0]) === "date");
  if (head == null) return null;
  const h = sheet.rows.get(head);
  const cols = [];
  for (let i = 1; i < h.length && i < 12; i++) if (h[i] != null && clean(String(h[i]))) cols.push({ i, name: clean(String(h[i])) });
  if (!cols.length) return null;
  const rows = [];
  for (const r of nums) {
    if (r <= head) continue;
    const row = sheet.rows.get(r), d = anyDate(row[0]);
    if (!d) continue;
    const vals = cols.map((c) => { const v = row[c.i]; return v == null ? null : typeof v === "number" ? Math.round(v * 100) / 100 : clean(String(v)).slice(0, 200) || null; });
    if (vals.some((v) => v != null)) rows.push([iso(d), ...vals]);
  }
  if (!rows.length) return null;
  rows.sort((a, b) => b[0].localeCompare(a[0]));
  return { title: sheet.title, cols: cols.map((c) => c.name), rows: rows.slice(0, 150) };
}

// ─── Schedule label -> session tab ───────────────────────────────────────────
const STOP = new Set(["focus", "intent", "catch", "light", "slope", "throwing", "throws", "long", "toss", "with", "side", "body", "and"]);
export function resolveLabel(label, titles) {
  const whole = key(label);
  if (!whole) return [];
  const ks = titles.map((t) => [t, key(t)]);
  const exact = ks.filter(([, k]) => k === whole);
  if (exact.length) return exact.map(([t]) => t);
  const parts = [label, ...label.split(/\s*(?:\/|\+|&|\bw\/|\bor\b|\bto\b)\s*/i)].map(key).filter((p) => p.length >= 4);
  for (const p of parts) {
    const eq = ks.filter(([, k]) => k === p);
    if (eq.length) return eq.map(([t]) => t);
  }
  for (const p of parts) {
    const hit = ks.filter(([, k]) => k.length >= 4 && (k.includes(p) || p.includes(k)));
    if (hit.length) return hit.map(([t]) => t).slice(0, 3);
  }
  const words = label.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 5 && !STOP.has(w));
  for (const w of words) {
    const hit = ks.filter(([, k]) => k.includes(w));
    if (hit.length === 1) return [hit[0][0]];
  }
  // Older workbooks name the tabs by effort; the current template spells the pairing out
  // ("High Intent (VeloBullpen)", "MediumPatterning"). Only when exactly one tab fits.
  for (const [said, tab] of EFFORT) {
    if (!said.test(whole)) continue;
    const hit = ks.filter(([, k]) => tab.test(k));
    if (hit.length === 1) return [hit[0][0]];
  }
  return [];
}
const EFFORT = [
  [/^(velo|velocity|veloday|bullpen|pulldowns?)$/, /^(highintent|higheffort)/],
  [/^(patterning|medium)$/, /^(mediumintent|mediumeffort)/],
  [/^recovery$/, /^(lowintent|loweffort)/],
];

// ─── Whole workbook -> the Throwing tab's doc ────────────────────────────────
const SKIP = /^(old\b|copy of\b|sheet\d+$)/i;
export function readWorkbook(buf, { today = new Date() } = {}) {
  const sheets = workbook(buf);
  const problems = [];
  const live = sheets.filter((s) => !s.hidden && !SKIP.test(s.title.trim()));
  const sched = live.find((s) => key(s.title) === "schedule") || live.find((s) => key(s.title).endsWith("schedule"));
  let weeks = [], goals = [], lastDated = null;
  if (sched) {
    const s = schedule(sched, today);
    weeks = s.weeks; goals = s.goals; lastDated = s.lastDated || null;
    if (s.problem) problems.push(s.problem);
  } else problems.push("No Schedule tab found.");
  const sessions = [], tables = [];
  for (const s of live) {
    if (s === sched) continue;
    const m = /metric|velos?$|tracking/i.test(s.title) ? metrics(s) : null;
    if (m) { tables.push(m); continue; }
    const one = session(s);
    if (one) sessions.push(one);
    else { const t = metrics(s); if (t) tables.push(t); }
  }
  const titles = sessions.map((s) => s.title);
  const links = {};
  for (const w of weeks) for (const d of w.days) {
    const label = d.replace(/\?+\s*$/, "").trim();
    if (label && !(label in links)) links[label] = resolveLabel(label, titles);
  }
  return { v: DOC_V, weeks, goals, lastDated, links, sessions, metrics: tables, problems };
}

// Athlete name <-> sheet title. Same person when the letters match ("Dom D'Alto" = "Dom D_Alto").
export const nameKey = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z]/g, "");
// Same rule as the lifting loader (training-log/seed_program.py), so a throwing-first athlete
// who later gets a lifting program lands on the same record ("Dom D'Alto" -> dom-d-alto).
export const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
