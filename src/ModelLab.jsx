// ─── Swing Lab: Model Data tab ───────────────────────────────────────────────
// The data the bat speed model will be fit on, shown as it comes in (Frank, 12/6/26).
// DESCRIPTIVE ONLY. The pre-registration (Bat Speed Model/PREREGISTRATION_2026-10-21.md)
// allows no fit until two gates pass, so this tab shows no predicted bat speed, no
// residual and no over/under label. What it does show:
//   - the two gates and how far along each is (section 7: 10 hitters with two sessions
//     5 to 9 days apart; section 4: 40 testers with 3 counted wood sessions),
//   - who is inside a retest window today, worked out from the visitor's own clock,
//   - top-5 bat speed against each strength input, with a plain correlation,
//   - the board, latest session per tester.
// When the gates pass, the fitted model, bands and flag list replace the plain trend line.
//
// Data: swing_data.json. build_swinglab_data.py joins each tester's latest session to
// the portal's ForceDecks and DynaMo files and writes it as `inputs`.
import { useMemo, useState } from "react";
import SWING_DATA from "./swing_data.json";
import { T, FONT, mean, shortDate, fmt, eyebrow, useMeasure, Segmented, AnalysisCard, SCENE_BG, GROUP_COLOR, GROUP_LABEL } from "./labKit.jsx";

const RETEST = [5, 9];   // days between two sessions that count toward the reliability check
const PAIRS_NEEDED = 10; // hitters
const FIT_SESSIONS = 3, FIT_NEEDED = 40;
const OTHER_BAT = T.orange;
const ROW_BG = "#111318"; // the card's tint over the page, opaque, for the sticky name column

const dayNum = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5);
const isoOf = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
const todayIso = () => { const d = new Date(); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-"); };
const weekday = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const top5 = (v) => mean([...v].sort((a, b) => b - a).slice(0, 5));
const list = (names) => (names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names[names.length - 1]);

// One row per tester: bat speed from the latest facility-bat session (the latest session of any kind for a tester
// with none), the strength inputs windowed to it, and every session for the gates. A session is one bat on one day.
const ROWS = SWING_DATA.testers.map((t) => {
  const keyOf = (s) => s.sid || s.date;
  const keys = [...new Set(t.swings.map(keyOf))].sort();
  const sessions = keys.map((key) => { const sw = t.swings.filter((s) => keyOf(s) === key); return { key, date: sw[0].date, bs: top5(sw.map((s) => s.bs)), bat: (t.ownBat && t.ownBat[key]) || null }; });
  const onFac = sessions.filter((s) => !s.bat);
  const last = onFac.length ? onFac[onFac.length - 1] : sessions[sessions.length - 1];
  const i = t.inputs || {};
  const [gl, gr] = i.grip || [null, null];
  const grip = gl == null && gr == null ? null : Math.max(gl ?? -Infinity, gr ?? -Infinity);
  return {
    name: t.name, group: t.group, date: last.date, bs: last.bs, other: !!last.bat, bat: last.bat ? last.bat.label : null,
    sessions, fac: onFac,
    ci: i.ci ?? null, rsi: i.rsi ?? null, bw: i.bw ?? null, grip, gripKg: grip != null && i.bw ? grip / i.bw : null,
    gripHand: grip == null ? null : gl != null && (gr == null || gl >= gr) ? "L" : "R", oneHand: grip != null && (gl == null || gr == null),
    ciDate: i.ciDate, rsiDate: i.rsiDate, gripDate: i.gripDate,
  };
});
const FAC = ROWS.filter((r) => !r.other).sort((a, b) => b.bs - a.bs);
const OTHERS = ROWS.filter((r) => r.other).sort((a, b) => b.bs - a.bs);
const RANK = new Map(FAC.map((r, i) => [r.name, i + 1]));

// First two facility-bat sessions that sit inside the retest window, if any.
function pairOf(r) {
  for (let a = 0; a < r.fac.length; a++) for (let b = a + 1; b < r.fac.length; b++) {
    const gap = dayNum(r.fac[b].date) - dayNum(r.fac[a].date);
    if (gap >= RETEST[0] && gap <= RETEST[1]) return { gap, first: r.fac[a], second: r.fac[b] };
  }
  return null;
}
// Both gates count sessions by the bat they were swung on, not by who swung: anyone with sessions on the
// facility (control) bat counts, staff and pitchers only included (Frank, 12/6/26).
const ON_FAC = ROWS.filter((r) => r.fac.length).sort((a, b) => b.bs - a.bs);
const PAIRED = ON_FAC.map((r) => ({ r, pair: pairOf(r) })).filter((x) => x.pair);
const FIT_READY = ON_FAC.filter((r) => r.fac.length >= FIT_SESSIONS);

const INPUTS = {
  ci: { tab: "Impulse", axis: "Concentric impulse (N·s)", dp: 1, tick: 0, unit: " N·s", date: "ciDate",
    about: "How much push the legs put into the jump. Best countermovement jump rep in the 270 days before the swing session." },
  rsi: { tab: "modRSI", axis: "modRSI", dp: 2, tick: 2, unit: "", date: "rsiDate",
    about: "Jump height for the time it took to produce it. Best rep in the same 270 days." },
  grip: { tab: "Grip", axis: "Grip, best hand (N)", dp: 1, tick: 0, unit: " N", date: "gripDate",
    about: "Best hand on the grip squeeze at 90° of elbow flexion." },
};

function trend(pairs) {
  const n = pairs.length, mx = mean(pairs.map((p) => p[0])), my = mean(pairs.map((p) => p[1]));
  let sxy = 0, sxx = 0, syy = 0;
  pairs.forEach(([x, y]) => { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; });
  const m = sxy / sxx;
  return { n, m, b: my - m * mx, r: sxy / Math.sqrt(sxx * syy) };
}
function ticks(lo, hi, want) {
  const raw = (hi - lo) / want, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toFixed(6));
  return out;
}

// Same box and padding as the kit's AnalysisCard, so every card on the tab shares one left edge.
function Panel({ children }) {
  const [ref, size] = useMeasure();
  const wide = size.w >= 720;
  return <div ref={ref} style={{ background: T.card, border: T.border, borderRadius: 16, padding: wide ? "22px 24px 24px" : "18px 16px", marginBottom: 12 }}>{children(wide)}</div>;
}
const panelTitle = { fontSize: 16, fontWeight: 700, color: T.white, letterSpacing: -0.1 };
const panelSub = { fontSize: 12, color: T.muted, marginTop: 3, marginBottom: 14, lineHeight: 1.45 };

// ─── Gates ───────────────────────────────────────────────────────────────────
function Segments({ done, of }) {
  return (
    <div aria-hidden="true" style={{ display: "flex", gap: of > 20 ? 2 : 3, margin: "12px 0 10px" }}>
      {[...Array(of)].map((_, i) => <div key={i} style={{ flex: 1, height: 6, borderRadius: 2, background: i < done ? T.green : "rgba(255,255,255,0.09)" }} />)}
    </div>
  );
}
function Gate({ label, done, of, what, children }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={eyebrow}>{label}</div>
      <div style={{ fontSize: 30, fontWeight: 700, color: T.white, lineHeight: 1, marginTop: 8, fontVariantNumeric: "tabular-nums" }}>
        {done}<span style={{ fontSize: 14, fontWeight: 500, color: T.muted }}> of {of}</span>
      </div>
      <Segments done={done} of={of} />
      <div style={{ fontSize: 12, color: T.text, lineHeight: 1.45 }}>{what}</div>
      <div style={{ fontSize: 11, color: T.muted, lineHeight: 1.5, marginTop: 6 }}>{children}</div>
    </div>
  );
}

function Gates() {
  const two = ON_FAC.filter((r) => r.fac.length === 2).length, one = ON_FAC.filter((r) => r.fac.length === 1).length;
  const noGrip = FAC.filter((r) => r.grip == null), oneHand = FAC.filter((r) => r.oneHand);
  const bothHands = FAC.length - noGrip.length - oneHand.length;
  return (
    <Panel>{(wide) => { const divider = (i) => (!i ? {} : wide ? { borderLeft: "1px solid " + T.line, paddingLeft: 22 } : { borderTop: "1px solid " + T.line, paddingTop: 18 }); return (<>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: wide ? 22 : 18 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 22, fontWeight: 800, color: T.white, lineHeight: 1.15 }}>Model Data</div>
          <div style={{ fontSize: 12, color: T.muted, marginTop: 6, lineHeight: 1.5, maxWidth: 560 }}>
            Bat speed against the strength tests the model will use. Nothing here is a prediction. Over and under labels stay off until both checks pass.
          </div>
        </div>
        <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: 0.5, color: T.amber, background: "rgba(255,176,32,0.1)", border: "1px solid rgba(255,176,32,0.3)", borderRadius: 6, padding: "3px 7px", whiteSpace: "nowrap" }}>EARLY DATA</div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: wide ? "repeat(3, minmax(0, 1fr))" : "minmax(0, 1fr)", columnGap: 22, rowGap: 18 }}>
        <div style={divider(0)}>
          <Gate label="Reliability check" done={PAIRED.length} of={PAIRS_NEEDED} what={`Testers with two sessions ${RETEST[0]} to ${RETEST[1]} days apart on the facility bat, same sensor. Staff and pitchers only count.`}>
            {PAIRED.length ? PAIRED.map(({ r, pair }) => { const d = pair.second.bs - pair.first.bs; return `${r.name}, ${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(1)} mph over ${pair.gap} days`; }).join(". ") + "." : "No pairs yet."}
          </Gate>
        </div>
        <div style={divider(1)}>
          <Gate label="First fit" done={FIT_READY.length} of={FIT_NEEDED} what={`Testers with ${FIT_SESSIONS} counted sessions on the facility bat.`}>
            {two} {two === 1 ? "has" : "have"} two sessions and {one} {one === 1 ? "has" : "have"} one.
          </Gate>
        </div>
        <div style={divider(2)}>
          <Gate label="Grip on file" done={bothHands} of={FAC.length} what="Facility-bat testers with both hands tested at 90° of elbow flexion.">
            {noGrip.length > 0 && <>No grip yet: {list(noGrip.map((r) => r.name))}. </>}
            {oneHand.length > 0 && <>One hand only: {list(oneHand.map((r) => r.name))}.</>}
            {!noGrip.length && !oneHand.length && "Everyone is covered."}
          </Gate>
        </div>
      </div>
    </>); }}</Panel>
  );
}

// ─── Retest windows ──────────────────────────────────────────────────────────
function Retests() {
  const [open, setOpen] = useState(false);
  const today = dayNum(todayIso());
  const need = ON_FAC.filter((r) => !pairOf(r)).map((r) => {
    const last = r.fac[r.fac.length - 1], since = today - dayNum(last.date);
    return { r, last, since, from: isoOf(dayNum(last.date) + RETEST[0]), to: isoOf(dayNum(last.date) + RETEST[1]) };
  });
  const stale = need.filter((x) => x.since > RETEST[1]);
  // Hitters come in on shared test days, so one line per day covers everyone whose window it opens.
  const days = [...new Set(need.filter((x) => x.since >= 0 && x.since <= RETEST[1]).map((x) => x.last.date))].sort()
    .map((date) => ({ ...need.find((x) => x.last.date === date), who: need.filter((x) => x.last.date === date).sort((p, q) => q.last.bs - p.last.bs) }));
  const pill = (c) => ({ fontSize: 9, fontWeight: 700, letterSpacing: 0.4, color: c, background: c + "18", borderRadius: 6, padding: "3px 7px", whiteSpace: "nowrap" });
  return (
    <Panel>{(wide) => (<>
      <div style={panelTitle}>Retest Windows</div>
      <div style={panelSub}>A second session counts toward the reliability check only if it lands {RETEST[0]} to {RETEST[1]} days after the last one, on the facility bat.</div>
      {days.length === 0 && <div style={{ fontSize: 12, color: T.dim, padding: "4px 0 12px" }}>Nobody is inside a retest window today.</div>}
      {days.map(({ last, since, from, to, who }) => {
        const isOpen = since >= RETEST[0], left = RETEST[1] - since;
        const when = isOpen ? (left === 0 ? "Last day is today" : left === 1 ? "Closes tomorrow" : "Through " + weekday(to)) : weekday(from) + " to " + weekday(to);
        return (
          <div key={last.date} style={{ display: "grid", gridTemplateColumns: wide ? "104px minmax(0, 1fr) auto" : "minmax(0, 1fr)", alignItems: "start", columnGap: 14, rowGap: 6, padding: "12px 0", borderTop: "1px solid " + T.line }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <span style={pill(isOpen ? T.green : T.blue)}>{isOpen ? "OPEN NOW" : "OPENS " + shortDate(from).toUpperCase()}</span>
              {!wide && <span style={{ fontSize: 12, color: isOpen && left <= 1 ? T.amber : T.muted, fontVariantNumeric: "tabular-nums" }}>{when}</span>}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: T.white, lineHeight: 1.5 }}>{who.map((x) => x.r.name).join(", ")}</div>
              <div style={{ fontSize: 11, color: T.dim, marginTop: 1 }}>{who.length === 1 ? "Last swung" : who.length === 2 ? "Both last swung" : `All ${who.length} last swung`} {shortDate(last.date)}</div>
            </div>
            {wide && <div style={{ fontSize: 12, color: isOpen && left <= 1 ? T.amber : T.muted, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", paddingTop: 2 }}>{when}</div>}
          </div>
        );
      })}
      {stale.length > 0 && (
        <div style={{ borderTop: "1px solid " + T.line, paddingTop: 12 }}>
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: FONT, fontSize: 12, color: T.muted, textAlign: "left", lineHeight: 1.45 }}>
            <span style={{ color: T.text, fontWeight: 600 }}>{stale.length} more</span> are past their window. Each needs a fresh session, then a retest {RETEST[0]} to {RETEST[1]} days later. <span style={{ color: T.green, fontWeight: 600, whiteSpace: "nowrap" }}>{open ? "Hide names" : "Show names"}</span>
          </button>
          {open && <div style={{ fontSize: 12, color: T.muted, lineHeight: 1.7, marginTop: 8 }}>{stale.map((x) => x.r.name).join(" · ")}</div>}
        </div>
      )}
    </>)}</Panel>
  );
}

// ─── Bat speed against one strength input ────────────────────────────────────
function Scatter({ k, sel, onSel }) {
  const [ref, size] = useMeasure();
  const [hover, setHover] = useState(null);
  const inp = INPUTS[k];
  const pts = [...FAC, ...OTHERS].filter((r) => r[k] != null);
  const line = trend(pts.filter((r) => !r.other).map((r) => [r[k], r.bs]));
  const w = size.w || 560, h = w >= 520 ? 360 : 290, L = 42, R = 14, TOP = 14, B = 42;
  const xs = pts.map((r) => r[k]), ys = pts.map((r) => r.bs);
  const padX = (Math.max(...xs) - Math.min(...xs)) * 0.06;
  const x0 = Math.min(...xs) - padX, x1 = Math.max(...xs) + padX, y0 = Math.floor((Math.min(...ys) - 2) / 5) * 5, y1 = Math.ceil((Math.max(...ys) + 2) / 5) * 5;
  const X = (v) => L + ((v - x0) / (x1 - x0)) * (w - L - R), Y = (v) => h - B - ((v - y0) / (y1 - y0)) * (h - B - TOP);
  const facX = pts.filter((r) => !r.other).map((r) => r[k]), lo = Math.min(...facX), hi = Math.max(...facX);
  const named = [sel, hover].filter((n, i, a) => n && a.indexOf(n) === i).map((n) => pts.find((r) => r.name === n)).filter(Boolean);
  const order = [...pts].sort((a, b) => (a.name === sel) - (b.name === sel)); // the picked dot draws on top
  return (
    <div ref={ref} style={{ background: SCENE_BG, border: "1px solid rgba(255,255,255,0.06)", borderRadius: 12 }}>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" style={{ display: "block", fontFamily: FONT }}
        aria-label={`Top-5 bat speed against ${inp.axis} for ${line.n} facility-bat testers. Correlation ${line.r.toFixed(2)}.`}>
        <rect x="0" y="0" width={w} height={h} fill="transparent" onClick={() => onSel(null)} />
        {ticks(y0, y1, 5).map((v) => <g key={"y" + v}><line x1={L} x2={w - R} y1={Y(v)} y2={Y(v)} stroke="rgba(255,255,255,0.05)" /><text x={L - 8} y={Y(v) + 3.5} textAnchor="end" fontSize="10" fill={T.dim} style={{ fontVariantNumeric: "tabular-nums" }}>{v}</text></g>)}
        {ticks(x0, x1, w >= 520 ? 6 : 4).map((v) => <text key={"x" + v} x={X(v)} y={h - B + 16} textAnchor="middle" fontSize="10" fill={T.dim} style={{ fontVariantNumeric: "tabular-nums" }}>{v.toFixed(inp.tick)}</text>)}
        <text x={(L + w - R) / 2} y={h - 8} textAnchor="middle" fontSize="11" fill={T.muted}>{inp.axis}</text>
        <text x="12" y={(TOP + h - B) / 2} textAnchor="middle" fontSize="11" fill={T.muted} transform={`rotate(-90 12 ${(TOP + h - B) / 2})`}>Top-5 bat speed (mph)</text>
        <line x1={X(lo)} y1={Y(line.b + line.m * lo)} x2={X(hi)} y2={Y(line.b + line.m * hi)} stroke="rgba(255,255,255,0.28)" strokeWidth="1.25" strokeDasharray="5 5" pointerEvents="none" />
        {order.map((r) => {
          const on = r.name === sel, c = r.other ? OTHER_BAT : GROUP_COLOR[r.group];
          return (
            <g key={r.name} style={{ cursor: "pointer" }} onClick={() => onSel(on ? null : r.name)} onPointerEnter={() => setHover(r.name)} onPointerLeave={() => setHover(null)}>
              <circle cx={X(r[k])} cy={Y(r.bs)} r="13" fill="transparent" />
              <circle cx={X(r[k])} cy={Y(r.bs)} r={on ? 7.5 : 5.5} fill={r.other ? SCENE_BG : c} fillOpacity={r.other ? 1 : on ? 1 : 0.82}
                stroke={on ? T.white : r.other ? c : SCENE_BG} strokeWidth={on ? 2 : 1.5} />
            </g>
          );
        })}
        {named.map((r) => {
          const px = X(r[k]), py = Y(r.bs), right = px > w - 150;
          return <text key={r.name} x={px + (right ? -11 : 11)} y={py - 9} textAnchor={right ? "end" : "start"} fontSize="12" fontWeight="700" fill={T.white}
            stroke={SCENE_BG} strokeWidth="4" strokeLinejoin="round" paintOrder="stroke" pointerEvents="none">{r.name}</text>;
        })}
      </svg>
    </div>
  );
}

function Legend() {
  const item = (label, dot) => <span key={label} style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>{dot}{label}</span>;
  const dot = (c, hollow) => <span style={{ width: 9, height: 9, borderRadius: "50%", background: hollow ? "transparent" : c, border: hollow ? "1.5px solid " + c : "none", boxSizing: "border-box" }} />;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 16px", fontSize: 11, color: T.muted, marginTop: 12 }}>
      {["Hitter", "2W", "PO", "Staff"].filter((g) => FAC.some((r) => r.group === g)).map((g) => item(GROUP_LABEL[g], dot(GROUP_COLOR[g])))}
      {OTHERS.length > 0 && item("Other bat, not in the trend", dot(OTHER_BAT, true))}
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}><span style={{ width: 16, borderTop: "1.5px dashed rgba(255,255,255,0.4)" }} />Trend, facility bat</span>
    </div>
  );
}

function Detail({ r, onOpen }) {
  if (!r) return <div style={{ fontSize: 12, color: T.dim, lineHeight: 1.5 }}>Tap a dot or a board row to see one tester's numbers and when each test was taken.</div>;
  const c = r.other ? OTHER_BAT : GROUP_COLOR[r.group];
  const rows = [
    ["Bat speed", r.bs.toFixed(1) + " mph", shortDate(r.date)],
    ["Impulse", r.ci == null ? "–" : r.ci.toFixed(1) + " N·s", r.ciDate && shortDate(r.ciDate)],
    ["modRSI", fmt(r.rsi, 2), r.rsiDate && shortDate(r.rsiDate)],
    ["Grip", r.grip == null ? "Not tested" : r.grip.toFixed(1) + " N, " + (r.gripHand === "L" ? "left" : "right") + (r.oneHand ? " only" : ""), r.gripDate && shortDate(r.gripDate)],
  ];
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: T.white }}>{r.name}</div>
        <div style={{ fontSize: 9, fontWeight: 700, color: c, whiteSpace: "nowrap" }}>{r.other ? "OTHER BAT" : GROUP_LABEL[r.group].toUpperCase()}</div>
      </div>
      <div style={{ fontSize: 11, color: T.dim, marginTop: 2, marginBottom: 8 }}>{r.other ? r.bat : `${r.fac.length} of ${FIT_SESSIONS} sessions toward the first fit`}</div>
      {rows.map(([label, value, when]) => (
        <div key={label} style={{ display: "grid", gridTemplateColumns: "72px minmax(0, 1fr) auto", gap: 8, alignItems: "baseline", padding: "6px 0", borderTop: "1px solid " + T.line, fontSize: 12 }}>
          <span style={{ color: T.dim }}>{label}</span>
          <span style={{ color: T.text, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{value}</span>
          <span style={{ color: T.faint, fontVariantNumeric: "tabular-nums" }}>{when || ""}</span>
        </div>
      ))}
      <button type="button" onClick={() => onOpen(r.name)} style={{ marginTop: 10, width: "100%", minHeight: 36, borderRadius: 9, border: "1px solid rgba(255,255,255,0.12)", background: "transparent", color: T.text, fontSize: 12, fontWeight: 600, fontFamily: FONT, cursor: "pointer" }}>Open swings in Blast Motion</button>
    </div>
  );
}

// ─── Board ───────────────────────────────────────────────────────────────────
const COLS = [
  { k: "bs", label: "Bat speed", dp: 1 }, { k: "ci", label: "Impulse", dp: 1 }, { k: "rsi", label: "modRSI", dp: 2 },
  { k: "grip", label: "Grip N", dp: 1 }, { k: "gripKg", label: "Grip N/kg", dp: 2 }, { k: "n", label: "Sessions", dp: 0 },
];
const PHONE_COLS = [["ci", "Impulse"], ["rsi", "modRSI"], ["grip", "Grip"], ["n", "Sessions"]];
function Board({ sel, onSel }) {
  const [sort, setSort] = useState("bs");
  const [extra, setExtra] = useState("ci"); // on a phone: the one column shown beside bat speed
  const val = (r, k) => (k === "n" ? (r.other ? r.sessions.length : r.fac.length) : r[k]); // a facility-bat row counts facility-bat sessions, as the gates do
  const by = (rows) => [...rows].sort((a, b) => (val(b, sort) ?? -Infinity) - (val(a, sort) ?? -Infinity) || b.bs - a.bs);
  const th = { fontSize: 10, fontWeight: 600, color: T.dim, textTransform: "uppercase", letterSpacing: 0.6, padding: "0 6px 8px", textAlign: "right", whiteSpace: "nowrap", borderBottom: "1px solid rgba(255,255,255,0.1)" };
  const td = { padding: "9px 6px", textAlign: "right", fontSize: 12.5, color: T.text, fontVariantNumeric: "tabular-nums", borderBottom: "1px solid " + T.line, whiteSpace: "nowrap" };
  return (
    <Panel>{(wide) => {
      const cols = wide ? COLS : COLS.filter((c) => c.k === "bs" || c.k === extra);
      const nameCell = wide ? { position: "sticky", left: 0, background: ROW_BG } : { width: "100%", maxWidth: 0 };
      const row = (r) => {
        const on = r.name === sel, c = r.other ? OTHER_BAT : GROUP_COLOR[r.group], tint = on ? "rgba(79,255,176,0.07)" : "transparent";
        return (
          <tr key={r.name} onClick={() => onSel(on ? null : r.name)} aria-selected={on} style={{ cursor: "pointer" }}>
            <td style={{ ...td, textAlign: "left", padding: 0, ...nameCell }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 6px 9px 4px", background: tint, minWidth: 0 }}>
                <span style={{ width: 20, color: T.dim, fontSize: 11, textAlign: "right", flexShrink: 0 }}>{r.other ? "" : RANK.get(r.name)}</span>
                <span style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, boxSizing: "border-box", background: r.other ? "transparent" : c, border: r.other ? "1.5px solid " + c : "none" }} />
                <span style={{ color: on ? T.white : T.text, fontWeight: on ? 700 : 500, overflow: "hidden", textOverflow: "ellipsis" }}>{r.name}</span>
                {wide && (r.other || r.group !== "Hitter") && <span style={{ fontSize: 10, color: T.dim }}>{r.other ? "other bat" : GROUP_LABEL[r.group].toLowerCase()}</span>}
              </div>
            </td>
            {cols.map((col) => {
              const v = val(r, col.k);
              return (
                <td key={col.k} style={{ ...td, background: tint, ...(col.k === "bs" ? { color: T.white, fontWeight: 700 } : {}), ...(col.k === sort && col.k !== "bs" ? { color: T.white } : {}) }}>
                  {col.k === "grip" && r.oneHand && <span style={{ color: T.dim, fontSize: 10, marginRight: 6 }}>{r.gripHand} only</span>}
                  {v == null ? <span style={{ color: T.faint }}>–</span> : v.toFixed(col.dp)}
                </td>
              );
            })}
          </tr>
        );
      };
      return (<>
        <div style={panelTitle}>Board</div>
        <div style={panelSub}>Latest session for each tester. Ranked by top-5 bat speed on the facility bat. Tap a column to sort by it.</div>
        {!wide && <div style={{ marginBottom: 14 }}><Segmented label="Second column" options={PHONE_COLS} value={extra} onChange={setExtra} /></div>}
        <div style={wide ? { overflowX: "auto", margin: "0 -6px" } : { margin: "0 -6px" }}>
          <table style={{ width: "100%", minWidth: wide ? 620 : 0, borderCollapse: "collapse", fontFamily: FONT }}>
            <thead>
              <tr>
                <th scope="col" style={{ ...th, textAlign: "left", paddingLeft: 32, ...nameCell }}>Tester</th>
                {cols.map((col) => (
                  <th key={col.k} scope="col" aria-sort={sort === col.k ? "descending" : "none"} style={th}>
                    <button type="button" onClick={() => setSort(col.k)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer", font: "inherit", letterSpacing: "inherit", textTransform: "inherit", color: sort === col.k ? T.green : T.dim }}>
                      {col.label}{sort === col.k ? " ↓" : ""}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {by(FAC).map(row)}
              {by(OTHERS).map(row)}
            </tbody>
          </table>
        </div>
      </>);
    }}</Panel>
  );
}

// ─── Tab ─────────────────────────────────────────────────────────────────────
export function ModelTab({ onOpen }) {
  const [k, setK] = useState("ci");
  const [sel, setSel] = useState(null);
  const inp = INPUTS[k];
  const line = useMemo(() => trend(FAC.filter((r) => r[k] != null).map((r) => [r[k], r.bs])), [k]);
  const picked = ROWS.find((r) => r.name === sel) || null;
  const sync = SWING_DATA.synced;
  return (
    <>
      <Gates />
      <Retests />
      <AnalysisCard title="Bat Speed Against Strength" subtitle="Each dot is one tester's latest session. The dashed line is the plain trend, not the model."
        lead={() => (
          <div>
            <Segmented label="Strength input" options={Object.entries(INPUTS).map(([key, v]) => [key, v.tab])} value={k} onChange={setK} />
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginTop: 16 }}>
              <span style={{ fontSize: 34, fontWeight: 700, color: T.white, lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>{line.r.toFixed(2)}</span>
              <span style={{ fontSize: 12, color: T.muted }}>correlation, {line.n} testers</span>
            </div>
            <div style={{ fontSize: 12, color: T.muted, lineHeight: 1.5, marginTop: 10 }}>{inp.about}</div>
            <div style={{ fontSize: 11, color: T.dim, lineHeight: 1.5, marginTop: 8 }}>Most testers have swung once, and one session can move 4 mph on its own. How far a dot sits from the line is not a verdict yet.</div>
          </div>
        )}
        diagram={() => (<div><Scatter k={k} sel={sel} onSel={setSel} /><Legend /></div>)}
        aux={() => <div style={{ borderTop: "1px solid " + T.line, paddingTop: 14 }}><Detail r={picked} onOpen={onOpen} /></div>} />
      <Board sel={sel} onSel={setSel} />
      <div style={{ fontSize: 10, color: T.faint, lineHeight: 1.6, marginTop: 8 }}>
        Bat speed is the average of the top 5 counted swings in the latest session, off a tee. Impulse and modRSI are the best countermovement jump rep in the 270 days before that session. Grip is the best hand at 90° of elbow flexion, and grip per kilogram uses bodyweight from the last jump test before the session.
        The correlation and the trend line cover everyone on the facility Baum 33/30, including pitchers only and staff. They describe the group so far and are not the model. Testers on any other bat are drawn hollow and left out.
        {sync ? ` ForceDecks synced ${shortDate(sync.forcedecks)}, DynaMo synced ${shortDate(sync.dynamo)}.` : ""}
      </div>
    </>
  );
}
