// ─── Throwing (athlete link + coach portal) ──────────────────────────────────
// Read-only mirror of the throwing program the pitching coach writes in the
// athlete's Google Sheet. api/training.js (op=throwing) reads the sheet server-side
// and hands back one doc: weeks (Mon to Sun labels), the session tabs those labels
// point at, block goals and the metrics tabs. Nothing is edited here: the sheet is
// the source, this page re-reads it every 10 minutes.
import { useEffect, useMemo, useState } from "react";

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const todayIso = () => new Date().toLocaleDateString("en-CA");
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return d.toLocaleDateString("en-CA"); };
const md = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
const dayNum = (iso) => +iso.slice(8);
const plain = (label) => label.replace(/\?+\s*$/, "").trim();
const REST = /^(off|rest|recovery\/off|light catch\/off)$/i;

async function get(pw, query) {
  const r = await fetch("/api/training?" + new URLSearchParams(query), { headers: { Authorization: "Bearer " + pw } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || "Request failed"), { status: r.status });
  return data;
}
async function post(pw, body) {
  const r = await fetch("/api/training", { method: "POST", headers: { Authorization: "Bearer " + pw, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || "Request failed"), { status: r.status });
  return data;
}

function ago(isoTime) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(isoTime)) / 6e4));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 1440) return `${Math.round(mins / 60)} hr ago`;
  return new Date(isoTime).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const CSS = `
.th{--acc:#4FFFB0;--accd:rgba(79,255,176,.12);--ink:#fff;--ink2:#E0E0E0;--mut:#6B7280;--mut2:#8A8F98;--faint:#4A4F57;--rule:rgba(255,255,255,.06);--rule2:rgba(255,255,255,.12)}
.th *{box-sizing:border-box}
.th button{font:inherit;color:inherit;cursor:pointer}
.th .card{margin-top:14px;background:rgba(255,255,255,.02);border:1px solid rgba(255,255,255,.05);border-radius:14px}
.th .chead{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 14px 10px}
.th .eb{font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--acc)}
.th .ttl{font-size:17px;font-weight:800;color:var(--ink);margin-top:2px}
.th .nav{display:flex;gap:6px}
.th .nav button{width:34px;height:34px;border-radius:9px;border:1px solid var(--rule2);background:rgba(255,255,255,.03);font-size:16px;color:var(--ink2)}
.th .nav button:disabled{opacity:.3;cursor:default}
.th .day{display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:11px 14px;background:none;border:0;border-top:1px solid var(--rule)}
.th .day[disabled]{cursor:default}
.th .dow{width:44px;flex:none;line-height:1.15}
.th .dow b{display:block;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:var(--mut2)}
.th .dow span{font-size:17px;font-weight:800;color:var(--ink2);font-variant-numeric:tabular-nums}
.th .day.today .dow b,.th .day.today .dow span{color:var(--acc)}
.th .tlab{flex:1;min-width:0;font-size:15px;font-weight:700;color:var(--ink)}
.th .tlab.rest{font-weight:500;color:var(--mut)}
.th .tlab.none{font-weight:500;color:var(--faint)}
.th .pill{font-size:9px;font-weight:800;letter-spacing:.08em;color:#0A0C10;background:var(--acc);border-radius:5px;padding:2px 6px;margin-left:8px;vertical-align:2px}
.th .chev{color:var(--faint);font-size:14px;width:14px;text-align:center}
.th .day[aria-expanded=true] .chev{color:var(--acc)}
.th .sess{padding:0 14px 14px}
.th .stab{font-size:11px;color:var(--mut);margin:0 0 6px}
.th .sec{font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--mut2);margin:14px 0 2px}
.th .sec:first-child{margin-top:4px}
.th .tnote{font-size:13px;line-height:1.45;color:var(--ink2);border-left:2px solid var(--acc);padding:2px 0 2px 10px;margin:6px 0}
.th .row{display:flex;gap:10px;align-items:flex-start;padding:9px 0;border-top:1px solid var(--rule)}
.th .sec + .row,.th .tnote + .row{border-top:0}
.th .tslot{width:16px;flex:none;font-size:12px;font-weight:800;color:var(--acc);padding-top:1px}
.th .tex{flex:1;min-width:0}
.th .tex b{display:block;font-size:14px;font-weight:700;color:var(--ink);line-height:1.3}
.th .trx{font-size:13px;color:var(--ink2);margin-top:2px;font-variant-numeric:tabular-nums}
.th .trx i{font-style:normal;color:var(--mut)}
.th .cue{font-size:12px;color:var(--mut2);margin-top:3px;line-height:1.4}
.th .vid{flex:none;font-size:11px;font-weight:700;color:var(--acc);text-decoration:none;border:1px solid rgba(79,255,176,.35);border-radius:8px;padding:6px 9px;white-space:nowrap}
.th .wnote{padding:10px 14px 14px;font-size:13px;color:var(--ink2);border-top:1px solid var(--rule);line-height:1.45}
.th .wnote b{display:block;font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--mut2);margin-bottom:3px}
.th .body{padding:0 14px 14px}
.th .big{display:flex;gap:26px;align-items:flex-end}
.th .big div b{display:block;font-size:30px;font-weight:800;color:var(--ink);line-height:1;font-variant-numeric:tabular-nums}
.th .big div span{font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:var(--mut)}
.th .spark{position:relative;margin:0 6px;cursor:crosshair;touch-action:pan-y;user-select:none;-webkit-user-select:none}
.th .sparkdot{position:absolute;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;background:var(--acc);box-shadow:0 0 0 3px #15181d;pointer-events:none}
.th .sparkrule{position:absolute;top:0;bottom:0;width:1px;background:rgba(255,255,255,.18);pointer-events:none}
.th .sparkread{font-size:13px;color:var(--ink2);min-height:20px;font-variant-numeric:tabular-nums}
.th .sparkread b{font-size:16px;font-weight:800;color:var(--acc)}
.th .sparkread span{color:var(--mut2)}
.th .sparkread i{font-style:normal;font-size:11px;color:var(--faint);margin-left:10px}
.th table{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}
.th th{text-align:left;font-size:9px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:var(--mut);padding:6px 8px 6px 0;white-space:nowrap}
.th td{padding:7px 8px 7px 0;border-top:1px solid var(--rule);color:var(--ink2);vertical-align:top}
.th td:first-child{color:var(--mut2);white-space:nowrap}
.th .more{border:1px solid var(--rule2);background:none;border-radius:8px;font-size:11px;font-weight:600;color:var(--mut2);padding:6px 10px;margin-top:10px}
.th .acc{display:flex;justify-content:space-between;align-items:center;width:100%;text-align:left;background:none;border:0;border-top:1px solid var(--rule);padding:12px 14px;font-size:14px;font-weight:700;color:var(--ink)}
.th .acc span{font-size:11px;font-weight:500;color:var(--mut)}
.th .sub{font-size:11px;color:var(--mut);line-height:1.5}
.th .sub a{color:var(--mut2)}
.th .warn{margin-top:12px;font-size:12px;line-height:1.45;color:#FFB020;border:1px solid rgba(255,176,32,.3);background:rgba(255,176,32,.06);border-radius:10px;padding:9px 11px}
`;

function Session({ s, showTitle }) {
  return (
    <div>
      {showTitle && <div className="stab">From the “{s.title}” tab</div>}
      {s.sections.map((sec, i) => (
        <div key={i}>
          {sec.title && <div className="sec">{sec.title}</div>}
          {sec.notes.map((n, j) => <div key={j} className="tnote">{n}</div>)}
          {sec.rows.map((r, j) => {
            const [main, load] = [r.sets && r.reps ? `${r.sets} × ${r.reps}` : r.reps || (r.sets ? `${r.sets} set${r.sets === "1" ? "" : "s"}` : ""), r.load];
            return (
              <div key={j} className="row">
                <div className="tslot">{r.a}</div>
                <div className="tex">
                  <b>{r.name}</b>
                  {(main || load) && <div className="trx">{main}{main && load ? <i> · </i> : null}{load}</div>}
                  {r.notes && <div className="cue">{r.notes}</div>}
                </div>
                {r.video && <a className="vid" href={r.video} target="_blank" rel="noopener noreferrer" aria-label={`Video for ${r.name} (opens Dropbox)`}>Video ↗</a>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function Week({ doc }) {
  const today = todayIso();
  const weeks = doc.weeks;
  const dated = weeks.length > 0 && !!weeks[0].start;
  const startIdx = useMemo(() => {
    if (!weeks.length) return -1;
    if (!dated) return weeks.length - 1;
    const cur = weeks.findIndex((w) => w.start <= today && today <= addDays(w.start, 6));
    if (cur >= 0) return cur;
    const next = weeks.findIndex((w) => w.start > today);
    return next >= 0 ? next : weeks.length - 1;
  }, [doc]);
  const [wi, setWi] = useState(startIdx);
  const [open, setOpen] = useState(null);
  useEffect(() => { setWi(startIdx); setOpen(null); }, [startIdx]);
  const byTitle = useMemo(() => Object.fromEntries(doc.sessions.map((s) => [s.title, s])), [doc]);
  if (wi < 0) {
    return (
      <div className="card"><div className="chead"><div><div className="eb">Schedule</div><div className="ttl">Nothing scheduled lately</div></div></div>
        <div className="body sub">{doc.lastDated ? `The last week on the schedule starts ${md(doc.lastDated)}.` : "The Schedule tab has no weeks filled in yet."} The sessions are listed below.</div></div>
    );
  }
  const w = weeks[wi];
  const isCur = dated && w.start <= today && today <= addDays(w.start, 6);
  const title = !dated ? `Week ${wi + 1}` : `${md(w.start)} to ${md(addDays(w.start, 6))}`;
  const eyebrow = !dated ? "Schedule" : isCur ? "This week" : w.start > today ? (wi > 0 && weeks[wi - 1].start <= today ? "Next week" : "Upcoming") : "Earlier";
  const sessionsFor = (label) => (doc.links[plain(label)] || []).map((t) => byTitle[t]).filter(Boolean);
  const openKey = open != null ? open : isCur ? (today >= w.start ? Math.round((new Date(today + "T12:00:00") - new Date(w.start + "T12:00:00")) / 864e5) : null) : null;
  const empty = !w.days.some(Boolean);
  return (
    <div className="card">
      <div className="chead">
        <div><div className="eb">{eyebrow}</div><div className="ttl">{title}</div></div>
        <div className="nav">
          <button aria-label="Earlier week" disabled={wi === 0} onClick={() => { setWi(wi - 1); setOpen(-1); }}>‹</button>
          <button aria-label="Later week" disabled={wi === weeks.length - 1} onClick={() => { setWi(wi + 1); setOpen(-1); }}>›</button>
        </div>
      </div>
      {empty && <div className="body sub" style={{ borderTop: "1px solid var(--rule)", paddingTop: 12 }}>Nothing filled in for this week yet.</div>}
      {!empty && w.days.map((label, i) => {
        const date = dated ? addDays(w.start, i) : null;
        const ss = sessionsFor(label);
        const isToday = date === today;
        const expanded = openKey === i && ss.length > 0;
        const cls = !label ? "tlab none" : REST.test(plain(label)) ? "tlab rest" : "tlab";
        return (
          <div key={i}>
            <button className={"day" + (isToday ? " today" : "")} disabled={!ss.length} aria-expanded={ss.length ? expanded : undefined} onClick={() => setOpen(expanded ? -1 : i)}>
              <div className="dow"><b>{DOW[i]}</b>{date && <span>{dayNum(date)}</span>}</div>
              <div className={cls}>{label || "Nothing listed"}{isToday && <span className="pill">TODAY</span>}</div>
              {ss.length > 0 && <div className="chev" aria-hidden="true">{expanded ? "▾" : "›"}</div>}
            </button>
            {expanded && <div className="sess">{ss.map((s) => <Session key={s.title} s={s} showTitle={ss.length > 1 || plain(label).toLowerCase() !== s.title.toLowerCase()} />)}</div>}
          </div>
        );
      })}
      {w.notes && <div className="wnote"><b>Notes for the week</b>{w.notes}</div>}
    </div>
  );
}

// Peak velocity trendline. Move the mouse over it (or drag a finger along it) to read
// each session's number; the readout goes back to the latest session when you leave.
function Spark({ pts }) {
  const [at, setAt] = useState(null);
  if (pts.length < 2) return null;
  const W = 300, H = 64, PAD = 8, vals = pts.map((p) => p.v), lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const fx = (i) => i / (pts.length - 1), fy = (v) => PAD + (1 - (v - lo) / span) * (H - 2 * PAD);
  const pick = (e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1))))); };
  const i = at == null ? pts.length - 1 : at, p = pts[i], left = fx(i) * 100;
  return (
    <div style={{ marginTop: 12 }}>
      <div className="sparkread" aria-live="polite">
        <b>{p.v}</b> mph<span> · {md(p.d)}{p.d.slice(0, 4) !== todayIso().slice(0, 4) ? `, ${p.d.slice(0, 4)}` : ""}{p.avg != null ? ` · avg ${p.avg}` : ""}</span>
        {at == null && <i>Slide along the line to see each session</i>}
      </div>
      <div className="spark" style={{ height: H }} role="img" aria-label={`Peak velocity over ${pts.length} sessions, ${lo} to ${hi} mph`}
        onPointerDown={pick} onPointerMove={pick} onPointerLeave={(e) => { if (e.pointerType === "mouse") setAt(null); }}>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" style={{ display: "block" }}>
          <polyline points={pts.map((q, k) => `${fx(k) * W},${fy(q.v)}`).join(" ")} fill="none" stroke="#4FFFB0" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
        {at != null && <div className="sparkrule" style={{ left: `${left}%` }} />}
        <div className="sparkdot" style={{ left: `${left}%`, top: fy(p.v) }} />
      </div>
    </div>
  );
}

function Metrics({ m }) {
  const [all, setAll] = useState(false);
  const peakI = m.cols.findIndex((c) => /peak/i.test(c)), avgI = m.cols.findIndex((c) => /avg|average/i.test(c));
  const isVelo = /velo/i.test(m.title) && peakI >= 0;
  const numAt = (r, i) => (i >= 0 && typeof r[i + 1] === "number" ? r[i + 1] : null);
  const rows = all ? m.rows : m.rows.slice(0, 6);
  const useCols = m.cols.map((c, i) => i).filter((i) => m.rows.some((r) => r[i + 1] != null));
  const peaks = m.rows.map((r) => numAt(r, peakI)).filter((v) => v != null);
  const latest = m.rows[0];
  return (
    <div className="card">
      <div className="chead"><div><div className="eb">{isVelo ? "Velocity" : "Tracking"}</div><div className="ttl">{isVelo ? "Velocity log" : m.title}</div></div></div>
      <div className="body">
        {isVelo && peaks.length > 0 && (
          <>
            <div className="big">
              {numAt(latest, peakI) != null && <div><b>{numAt(latest, peakI)}</b><span>Latest peak · {md(latest[0])}</span></div>}
              {numAt(latest, avgI) != null && <div><b>{numAt(latest, avgI)}</b><span>Avg</span></div>}
              <div><b>{Math.max(...peaks)}</b><span>Best</span></div>
            </div>
            <Spark pts={m.rows.filter((r) => numAt(r, peakI) != null).map((r) => ({ d: r[0], v: numAt(r, peakI), avg: numAt(r, avgI) })).reverse()} />
          </>
        )}
        <div style={{ overflowX: "auto", marginTop: isVelo ? 10 : 0 }}>
          <table>
            <thead><tr><th>Date</th>{useCols.map((i) => <th key={i}>{m.cols[i].replace(/\s*\(mph\)/i, "")}</th>)}</tr></thead>
            <tbody>{rows.map((r, k) => <tr key={k}><td>{md(r[0])}{r[0].slice(0, 4) !== todayIso().slice(0, 4) ? ` ’${r[0].slice(2, 4)}` : ""}</td>{useCols.map((i) => <td key={i}>{r[i + 1] ?? ""}</td>)}</tr>)}</tbody>
          </table>
        </div>
        {m.rows.length > 6 && <button className="more" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${m.rows.length}`}</button>}
      </div>
    </div>
  );
}

function Library({ doc }) {
  const [open, setOpen] = useState(null);
  if (!doc.sessions.length) return null;
  return (
    <div className="card">
      <div className="chead"><div><div className="eb">Sessions</div><div className="ttl">Every session in the program</div></div></div>
      {doc.sessions.map((s) => {
        const n = s.sections.reduce((a, x) => a + x.rows.length, 0);
        return (
          <div key={s.title}>
            <button className="acc" aria-expanded={open === s.title} onClick={() => setOpen(open === s.title ? null : s.title)}>{s.title}<span>{n} item{n === 1 ? "" : "s"} {open === s.title ? "▾" : "›"}</span></button>
            {open === s.title && <div style={{ padding: "0 14px 14px" }}><Session s={s} /></div>}
          </div>
        );
      })}
    </div>
  );
}

// The Throwing tab. `id` is set on the coach side; an athlete link reads its own.
export function ThrowingTab({ pw, id, role = "athlete", onLocked = () => {} }) {
  const [T, setT] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = (fresh) => {
    setBusy(true);
    return get(pw, { op: "throwing", ...(id ? { id } : {}), ...(fresh ? { fresh: "1" } : {}) })
      .then((d) => { setT(d); setErr(null); })
      .catch((e) => { if (e.status === 401) onLocked(); else setErr(e.message); })
      .finally(() => setBusy(false));
  };
  useEffect(() => { setT(null); load(false); }, [id, pw]);
  // Re-read when the page comes back to the front (phones keep the tab open for days).
  useEffect(() => {
    const on = () => { if (document.visibilityState === "visible" && T && T.at && Date.now() - new Date(T.at) > 10 * 60e3) load(false); };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [T]);
  if (err && !T) return <div className="th"><style>{CSS}</style><div className="warn">Couldn’t load the throwing program: {err}</div></div>;
  if (!T) return <div style={{ fontSize: 13, color: "#6B7280", padding: "20px 0" }}>Loading the throwing program…</div>;
  if (T.none) return <div style={{ fontSize: 13, color: "#6B7280", padding: "20px 0" }}>No throwing program is linked yet.</div>;
  const doc = T.doc;
  return (
    <div className="th"><style>{CSS}</style>
      <div className="sub" style={{ marginTop: 12, display: "flex", flexWrap: "wrap", gap: "4px 12px", alignItems: "center" }}>
        <span>Synced from {role === "coach" ? "Hack’s sheet" : "your throwing sheet"} {ago(T.at)}</span>
        {role === "coach" && <a href={`https://docs.google.com/spreadsheets/d/${T.sheet.sheetId}/edit`} target="_blank" rel="noopener noreferrer">Open the sheet ↗</a>}
        {role === "coach" && <button className="more" style={{ marginTop: 0, padding: "3px 9px" }} disabled={busy} onClick={() => load(true)}>{busy ? "Reading…" : "Read it again"}</button>}
      </div>
      {T.stale && <div className="warn">The sheet couldn’t be read just now ({T.error}). This is the copy from {new Date(T.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.</div>}
      {role === "coach" && doc.problems.length > 0 && <div className="warn">{doc.problems.join(" ")}</div>}
      <Week doc={doc} />
      {doc.goals.length > 0 && (
        <div className="card"><div className="chead"><div><div className="eb">Goals</div><div className="ttl">Goals for this block</div></div></div>
          <div className="body">{doc.goals.map((g, i) => <div key={i} className="tnote">{g}</div>)}</div></div>
      )}
      {doc.metrics.map((m) => <Metrics key={m.title} m={m} />)}
      <Library doc={doc} />
    </div>
  );
}

// Lifting | Throwing switch for athletes who have both.
export function SideSwitch({ side, onSide }) {
  return (
    <div role="tablist" aria-label="Program" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, padding: 4, marginTop: 14, background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.06)", borderRadius: 12 }}>
      {[["lift", "Lifting"], ["throw", "Throwing"]].map(([k, l]) => (
        <button key={k} role="tab" aria-selected={side === k} onClick={() => onSide(k)}
          style={{ padding: "10px 8px", border: 0, borderRadius: 9, fontSize: 14, fontWeight: 800, cursor: "pointer", background: side === k ? "#4FFFB0" : "transparent", color: side === k ? "#0A0C10" : "#8A8F98" }}>{l}</button>
      ))}
    </div>
  );
}

// Coach: which sheets in the pitching coach's folder are tied to a portal athlete.
export function ThrowingSheets({ pw, onOpen, onChanged = () => {}, onLocked = () => {} }) {
  const [open, setOpen] = useState(false);
  const [D, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(null);
  const load = () => get(pw, { op: "throwingIndex" }).then((d) => { setD(d); setErr(null); }).catch((e) => { if (e.status === 401) onLocked(); else setErr(e.message); });
  useEffect(() => { if (open && !D) load(); }, [open]);
  const add = async (s) => {
    setBusy(s.sheetId);
    try { await post(pw, { op: "throwAdd", sheetId: s.sheetId }); await load(); onChanged(); }
    catch (e) { setErr(e.message); } finally { setBusy(null); }
  };
  const linked = D ? D.sheets.filter((s) => s.athlete) : [], loose = D ? D.sheets.filter((s) => !s.athlete) : [];
  return (
    <div className="th"><style>{CSS}</style>
      <div className="card" style={{ marginTop: 18 }}>
        <button className="acc" style={{ borderTop: 0 }} aria-expanded={open} onClick={() => setOpen(!open)}>Throwing sheets<span>{D ? `${linked.length} linked · ${loose.length} not in the portal` : "Hack’s folder"} {open ? "▾" : "›"}</span></button>
        {open && (
          <div className="body">
            {err && <div className="warn" style={{ marginTop: 0, marginBottom: 10 }}>{err}</div>}
            {!D && !err && <div className="sub">Reading the folder…</div>}
            {D && (
              <>
                <div className="sub">Every sheet in Hack’s folder, matched to a portal athlete by name. The folder is re-read every 30 minutes, so a new athlete’s sheet shows up here by itself.{D.error ? ` The last folder read failed (${D.error}); this is the saved list.` : ""}</div>
                {loose.length > 0 && <div className="sec">Not in the portal yet</div>}
                {loose.map((s) => (
                  <div key={s.sheetId} className="row" style={{ alignItems: "center" }}>
                    <div className="tex"><b>{s.title}</b>{s.gone && <div className="cue">No longer in the folder</div>}</div>
                    <button className="more" style={{ marginTop: 0 }} disabled={busy === s.sheetId} onClick={() => add(s)}>{busy === s.sheetId ? "Adding…" : "Add athlete"}</button>
                  </div>
                ))}
                <div className="sec">Linked</div>
                {linked.map((s) => (
                  <div key={s.sheetId} className="row" style={{ alignItems: "center" }}>
                    <div className="tex"><b>{s.athlete.name}</b>{s.title !== s.athlete.name && <div className="cue">Sheet: {s.title}</div>}</div>
                    <button className="more" style={{ marginTop: 0 }} onClick={() => onOpen(s.athlete.id)}>Open</button>
                  </div>
                ))}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
