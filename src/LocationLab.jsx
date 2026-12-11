// ─── Swing Lab: Location tab ─────────────────────────────────────────────────
// Where the ball was at contact, seen from behind the plate, with Blast's vertical bat
// angle drawn through each swing and attack angle beside it (Frank, 12/11/26). The point
// of the tab is the overlay: front toss against machine for the same hitter.
//
// Data: swing_data.json "locations", built by build_swinglab_data.py from the contact_*
// columns of the swing log. Those come from behind-the-plate video (Bat Speed Model/
// video_match_*): the ball's last tracked spot before contact, scaled off the 17 in plate.
// x = inches from the middle of the plate as the camera sees it (+ = first-base side),
// z = inches off the ground. Descriptive only: nothing here feeds the bat speed model.
import { useMemo, useState } from "react";
import SWING_DATA from "./swing_data.json";
import { T, FONT, mean, fmt, shortDate, eyebrow, SCENE_BG, GROUP_LABEL, useMeasure, Segmented, AnalysisCard } from "./labKit.jsx";

const HITTERS = SWING_DATA.locations || [];
export const LOCATION_DEFAULT = HITTERS.length ? [...HITTERS].sort((a, b) => b.swings.length - a.swings.length)[0].name : null;
export const hasLocationHitter = (name) => HITTERS.some((h) => h.name === name);

// Mode colors are a checked set (colorblind separation and contrast on the dark scene), and every mode
// also has its own mark shape, so a mode is never told apart by color alone.
const MODES = [["toss", "Front toss"], ["machine", "Machine"], ["tee", "Tee"]];
const MODE_NAME = Object.fromEntries(MODES);
const MODE_SHORT = { toss: "Toss", machine: "Machine", tee: "Tee" };
const MODE_COLOR = { toss: "#338ced", machine: "#e76624", tee: "#9887ef" };
// Attack angle: one hue, brighter = more upward (the scene is dark, so more reads as lighter).
const AA_RAMP = ["#2a65a8", "#338ced", "#62a8f3", "#98c6f8", "#d6e8fc"];
const AA_STEPS = ["under 5°", "5° to 9°", "10° to 14°", "15° to 19°", "20° and up"];
const aaColor = (aa) => AA_RAMP[Math.max(0, Math.min(4, Math.floor(aa / 5)))];

const clock = (t) => { const [h, m, s] = t.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`; };
const signed = (v, dp = 0) => (v > 0 ? "+" : "") + v.toFixed(dp);
// Which side of the plate a spot is on, for this hitter: a right-handed hitter stands on the camera's left.
const sideText = (x, bats) => (Math.abs(x) < 0.75 ? "middle" : `${Math.abs(x).toFixed(1)} in ${(x < 0) === (bats !== "L") ? "inside" : "outside"}`);

function Mark({ mode, x, y, r = 5.5, ...rest }) {
  if (mode === "machine") return <rect x={x - r} y={y - r} width={2 * r} height={2 * r} rx="1.5" {...rest} />;
  if (mode === "tee") { const k = r * 1.3; return <path d={`M${x} ${y - k}L${x + k} ${y}L${x} ${y + k}L${x - k} ${y}Z`} {...rest} />; }
  return <circle cx={x} cy={y} r={r} {...rest} />;
}

// Catcher's view. 1 unit = 1 px of the measured panel; inches are scaled equally both ways so a tilt drawn here is the real tilt.
const X0 = -13, X1 = 13, Z0 = 14, Z1 = 40;
const Z_TICKS = [16, 20, 24, 28, 32, 36, 40];
function Plot({ swings, averages, colorBy, bats, sel, onSel }) {
  const [ref, size] = useMeasure();
  const W = Math.min(size.w || 320, 600), padL = 40, padR = 10, padT = 14, padB = 62;
  const u = (W - padL - padR) / (X1 - X0), H = padT + (Z1 - Z0) * u + padB;
  const sx = (v) => padL + (v - X0) * u, sy = (v) => padT + (Z1 - v) * u;
  const dir = bats === "L" ? -1 : 1; // the barrel points away from the hitter
  const tilt = (s, half) => { const a = (Math.abs(s.vba) * Math.PI) / 180, dx = dir * half * u * Math.cos(a), dy = half * u * Math.sin(a); return { x1: sx(s.x) - dx, y1: sy(s.z) - dy, x2: sx(s.x) + dx, y2: sy(s.z) + dy }; };
  const color = (s) => (colorBy === "aa" ? aaColor(s.aa) : MODE_COLOR[s.mode]);
  const py = sy(Z0) + 16, picked = swings.find((s) => s.key === sel);
  const label = (s) => `${MODE_NAME[s.mode]}, swing ${s.n}: ${s.z.toFixed(1)} inches high, ${sideText(s.x, bats)}, bat angle ${s.vba.toFixed(0)} degrees, attack angle ${signed(s.aa)} degrees`;
  return (
    <div ref={ref} style={{ background: SCENE_BG, borderRadius: 12, border: "1px solid rgba(255,255,255,0.05)", display: "flex", justifyContent: "center" }}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Contact location from behind the plate" style={{ display: "block", fontFamily: FONT }}>
        {Z_TICKS.map((z) => (
          <g key={z}>
            <line x1={padL} x2={W - padR} y1={sy(z)} y2={sy(z)} stroke="rgba(255,255,255,0.06)" />
            <text x={padL - 7} y={sy(z) + 3.5} textAnchor="end" fontSize="10" fill={T.dim}>{z === Z1 ? z + " in" : z}</text>
          </g>
        ))}
        {[-8.5, 8.5].map((x) => <line key={x} x1={sx(x)} x2={sx(x)} y1={padT} y2={sy(Z0)} stroke="rgba(255,255,255,0.14)" strokeDasharray="1 5" strokeLinecap="round" />)}
        <text x={sx(8.5) - 6} y={sy(Z0) - 6} textAnchor="end" fontSize="10" fill={T.dim}>plate edge</text>
        <path d={`M${sx(-8.5)} ${py}H${sx(8.5)}V${py + 9}L${sx(0)} ${py + 20}L${sx(-8.5)} ${py + 9}Z`} fill="rgba(255,255,255,0.09)" stroke="rgba(255,255,255,0.28)" />
        <text x={padL} y={H - 8} fontSize="10.5" fill={T.muted}>{dir === 1 ? "Inside, toward the hitter" : "Outside"}</text>
        <text x={W - padR} y={H - 8} textAnchor="end" fontSize="10.5" fill={T.muted}>{dir === 1 ? "Outside" : "Inside, toward the hitter"}</text>

        {swings.map((s) => <line key={"l" + s.key} {...tilt(s, 2.1)} stroke={color(s)} strokeWidth="1.5" strokeLinecap="round" opacity={s.key === sel ? 0 : 0.4} />)}
        {averages.map((a) => (
          <g key={"a" + a.mode}>
            <line {...tilt(a, 4.2)} stroke={MODE_COLOR[a.mode]} strokeWidth="3" strokeLinecap="round" opacity="0.95" />
            <circle cx={sx(a.x)} cy={sy(a.z)} r="9.5" fill={SCENE_BG} stroke={MODE_COLOR[a.mode]} strokeWidth="2.5" />
            <text x={sx(a.x)} y={sy(a.z) + 3.2} textAnchor="middle" fontSize="8.5" fontWeight="700" fill={T.white}>avg</text>
          </g>
        ))}
        {swings.map((s) => (
          <g key={s.key} tabIndex={0} role="button" aria-label={label(s)} aria-pressed={s.key === sel} style={{ cursor: "pointer", outline: "none" }}
            onMouseEnter={() => onSel(s.key)} onFocus={() => onSel(s.key)} onClick={() => onSel(s.key)}>
            <Mark mode={s.mode} x={sx(s.x)} y={sy(s.z)} fill={s.rough ? SCENE_BG : color(s)} stroke={s.rough ? color(s) : SCENE_BG} strokeWidth="2" />
            <circle cx={sx(s.x)} cy={sy(s.z)} r="13" fill="transparent" />
          </g>
        ))}
        {picked && (
          <g pointerEvents="none">
            <line {...tilt(picked, 3.4)} stroke={T.white} strokeWidth="2.5" strokeLinecap="round" />
            <Mark mode={picked.mode} x={sx(picked.x)} y={sy(picked.z)} r={7} fill={picked.rough ? SCENE_BG : color(picked)} stroke={T.white} strokeWidth="2" />
          </g>
        )}
      </svg>
    </div>
  );
}

// The swing's attack angle from the side: the bat's path at contact against level.
function AttackGlyph({ aa }) {
  const a = (aa * Math.PI) / 180, x0 = 14, y0 = 40, len = 84;
  return (
    <svg width="118" height="56" viewBox="0 0 118 56" role="img" aria-label={`Side view: bat path ${signed(aa)} degrees from level`} style={{ display: "block" }}>
      <line x1={x0} y1={y0} x2={x0 + len + 10} y2={y0} stroke="rgba(255,255,255,0.22)" strokeDasharray="1 5" strokeLinecap="round" />
      <line x1={x0} y1={y0} x2={x0 + len * Math.cos(a)} y2={y0 - len * Math.sin(a)} stroke={T.white} strokeWidth="2.5" strokeLinecap="round" />
      <circle cx={x0 + len * Math.cos(a)} cy={y0 - len * Math.sin(a)} r="4" fill={T.white} />
    </svg>
  );
}

function Detail({ s, bats }) {
  if (!s) return <div style={{ fontSize: 12, color: T.dim, lineHeight: 1.5, padding: "14px 0 2px" }}>Tap a swing to see its Blast numbers.</div>;
  const cell = (l, v, unit) => (
    <div key={l}>
      <div style={{ ...eyebrow, fontSize: 9 }}>{l}</div>
      <div style={{ fontSize: 19, fontWeight: 700, color: T.white, lineHeight: 1.25, fontVariantNumeric: "tabular-nums" }}>{v}<span style={{ fontSize: 11, fontWeight: 400, color: T.muted }}>{unit}</span></div>
    </div>
  );
  return (
    <div style={{ borderTop: "1px solid rgba(255,255,255,0.06)", marginTop: 14, paddingTop: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><Mark mode={s.mode} x={7} y={7} r={4.6} fill={MODE_COLOR[s.mode]} /></svg>
        <span style={{ fontSize: 14, fontWeight: 700, color: T.white }}>{MODE_NAME[s.mode]}, swing {s.n}</span>
      </div>
      <div style={{ fontSize: 11, color: T.muted, marginTop: 3 }}>{shortDate(s.date)} {"·"} {clock(s.t)}{s.settle ? " · first swing, not counted" : ""}</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "12px 14px", marginTop: 14 }}>
        {cell("Height", s.z.toFixed(1), " in")}
        {cell("Side", sideText(s.x, bats), "")}
        {cell("Bat speed", fmt(s.bs, 1), " mph")}
        {cell("Vertical bat angle", fmt(s.vba, 0), "°")}
      </div>
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 10, marginTop: 12 }}>
        {cell("Attack angle", signed(s.aa), "°")}
        <AttackGlyph aa={s.aa} />
      </div>
      {s.rough && <div style={{ fontSize: 11, color: T.muted, lineHeight: 1.45, marginTop: 10 }}>Rough read: the ball was last seen a few frames before contact, so the height can sit 2 to 4 inches high.</div>}
    </div>
  );
}

// Mode averages side by side. With exactly two modes on, a third column gives the gap between them.
function Compare({ rows, bats }) {
  if (!rows.length) return null;
  const two = rows.length === 2;
  const lines = [
    ["Measured", (r) => `${r.n} of ${r.logged}`, null],
    ["Height", (r) => r.z.toFixed(1) + " in", (a, b) => signed(b.z - a.z, 1) + " in"],
    ["Side", (r) => sideText(r.x, bats), null],
    ["Bat angle", (r) => r.vba.toFixed(1) + "°", (a, b) => signed(b.vba - a.vba, 1) + "°"],
    ["Attack angle", (r) => signed(r.aa, 1) + "°", (a, b) => signed(b.aa - a.aa, 1) + "°"],
    ["Bat speed", (r) => r.bs.toFixed(1) + " mph", (a, b) => signed(b.bs - a.bs, 1) + " mph"],
  ];
  const th = { ...eyebrow, fontSize: 9, textAlign: "right", padding: "0 0 8px 10px", fontWeight: 600 };
  const td = { fontSize: 12.5, color: T.text, textAlign: "right", padding: "7px 0 7px 10px", borderTop: "1px solid rgba(255,255,255,0.05)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
  return (
    <div>
      <div style={{ ...eyebrow, marginBottom: 10 }}>Averages</div>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th style={{ ...th, textAlign: "left", paddingLeft: 0 }} />
            {rows.map((r) => (
              <th key={r.mode} style={th}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><Mark mode={r.mode} x={5} y={5} r={3.4} fill={MODE_COLOR[r.mode]} /></svg>{MODE_SHORT[r.mode]}
                </span>
              </th>
            ))}
            {two && <th style={th}>Gap</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map(([name, cellOf, gap]) => (
            <tr key={name}>
              <td style={{ ...td, textAlign: "left", paddingLeft: 0, color: T.muted, whiteSpace: "normal" }}>{name}</td>
              {rows.map((r) => <td key={r.mode} style={td}>{cellOf(r)}</td>)}
              {two && <td style={{ ...td, color: T.white, fontWeight: 600 }}>{gap ? gap(rows[0], rows[1]) : ""}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: 10.5, color: T.faint, lineHeight: 1.5, marginTop: 8 }}>Averages of the swings shown, so bat speed here is not the top 5 number.{two ? ` Gap is ${MODE_NAME[rows[1].mode].toLowerCase()} minus ${MODE_NAME[rows[0].mode].toLowerCase()}.` : ""}</div>
    </div>
  );
}

function ModeChip({ mode, on, count, onClick }) {
  const c = MODE_COLOR[mode];
  return (
    <button type="button" aria-pressed={on} onClick={onClick} style={{ display: "inline-flex", alignItems: "center", gap: 7, minHeight: 34, padding: "7px 12px", borderRadius: 9, cursor: "pointer", fontFamily: FONT, fontSize: 12, fontWeight: 600,
      border: "1px solid " + (on ? c + "88" : "rgba(255,255,255,0.1)"), background: on ? c + "1c" : "transparent", color: on ? T.white : T.dim }}>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><Mark mode={mode} x={6} y={6} r={4} fill={on ? c : "transparent"} stroke={c} strokeWidth="1.5" /></svg>
      {MODE_NAME[mode]}<span style={{ fontWeight: 400, color: on ? T.muted : T.faint }}>{count}</span>
    </button>
  );
}

export function LocationTab({ name, setName }) {
  const hitter = HITTERS.find((h) => h.name === name) || HITTERS[0];
  const [dayPick, setDayPick] = useState(null);
  const [off, setOff] = useState({}); // modes switched off; the overlay of every mode a hitter has is the default view
  const [colorBy, setColorBy] = useState("mode");
  const [sel, setSel] = useState(null);

  const dates = useMemo(() => (hitter ? [...new Set(hitter.swings.map((s) => s.date))].sort() : []), [hitter]);
  const day = dates.includes(dayPick) ? dayPick : dates[dates.length - 1];
  const all = useMemo(() => (hitter ? hitter.swings.filter((s) => s.date === day).map((s) => ({ ...s, key: `${s.mode}-${s.n}` })) : []), [hitter, day]);
  const have = MODES.map(([m]) => m).filter((m) => all.some((s) => s.mode === m));
  // Front toss against machine is the comparison this tab is for, so the tee starts off when a hitter has both.
  const defaultOff = (m) => m === "tee" && have.includes("toss") && have.includes("machine");
  const isOn = (m) => (off[m] == null ? !defaultOff(m) : !off[m]);
  const shown = all.filter((s) => isOn(s.mode));
  const rows = have.filter(isOn).map((m) => {
    const v = shown.filter((s) => s.mode === m), ses = hitter.sessions.filter((x) => x.date === day && x.mode === m);
    return { mode: m, n: v.length, logged: ses.reduce((a, x) => a + x.logged, 0), bat: ses.map((x) => x.bat).join(" and "),
      x: mean(v.map((s) => s.x)), z: mean(v.map((s) => s.z)), vba: mean(v.map((s) => s.vba)), aa: mean(v.map((s) => s.aa)), bs: mean(v.map((s) => s.bs)) };
  });
  const averages = rows.filter((r) => r.n >= 3 && r.mode !== "tee");

  if (!hitter) return <div style={{ fontSize: 13, color: T.muted, padding: "24px 4px" }}>No swings have a contact location yet. They appear here once a session is filmed from behind the plate and matched to Blast.</div>;
  const pickHitter = (n) => { setName(n); setDayPick(null); setOff({}); setSel(null); };
  const picked = shown.find((s) => s.key === sel);
  const bats = rows.map((r) => `${MODE_NAME[r.mode].toLowerCase()} on the ${r.bat}`).join(", ");

  return (
    <>
      <select value={hitter.name} onChange={(e) => pickHitter(e.target.value)} aria-label="Hitter"
        style={{ width: "100%", padding: "12px 14px", borderRadius: 12, border: "1px solid rgba(255,255,255,0.1)", background: "rgba(255,255,255,0.04)", color: T.white, fontSize: 14, fontFamily: FONT, marginBottom: 16, outline: "none" }}>
        {HITTERS.map((h) => <option key={h.name} value={h.name} style={{ background: "#14161B" }}>{h.name} ({GROUP_LABEL[h.group].toLowerCase()}, {h.swings.length} swings)</option>)}
      </select>

      <AnalysisCard
        title="Where the ball was at contact"
        subtitle={`${hitter.name}, ${shortDate(day)}, seen from behind the plate. The line through each swing is the bat's tilt at contact.`}
        lead={() => (
          <div>
            <div style={{ ...eyebrow, marginBottom: 8 }}>Overlay</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {have.map((m) => <ModeChip key={m} mode={m} on={isOn(m)} count={all.filter((s) => s.mode === m).length} onClick={() => { setOff((o) => ({ ...o, [m]: isOn(m) })); setSel(null); }} />)}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginTop: 12 }}>
              <span style={{ ...eyebrow }}>Color</span>
              <Segmented label="Color the swings by" options={[["mode", "Mode"], ["aa", "Attack angle"]]} value={colorBy} onChange={setColorBy} />
            </div>
            {dates.length > 1 && (
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginTop: 12 }}>
                <span style={{ ...eyebrow }}>Day</span>
                <Segmented label="Session day" options={dates.map((d) => [d, shortDate(d)])} value={day} onChange={(d) => { setDayPick(d); setSel(null); }} />
              </div>
            )}
            <Detail s={picked} bats={hitter.bats} />
          </div>
        )}
        diagram={() => (
          <div>
            <Plot swings={shown} averages={averages} colorBy={colorBy} bats={hitter.bats} sel={sel} onSel={setSel} />
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px", fontSize: 10.5, color: T.muted, marginTop: 9, lineHeight: 1.4 }}>
              {colorBy === "aa" && <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>Attack angle {AA_RAMP.map((c, i) => <span key={c} title={AA_STEPS[i]} style={{ width: 12, height: 8, borderRadius: 2, background: c }} />)} under 5° to 20° and up</span>}
              {averages.length > 0 && <span>Ring = the mode's average spot and tilt</span>}
              {shown.some((s) => s.rough) && <span>Hollow mark = rough read</span>}
              <span>{shown.length} swings shown</span>
            </div>
          </div>
        )}
        aux={() => <Compare rows={rows} bats={hitter.bats} />}
      />

      <div style={{ fontSize: 10, color: T.faint, lineHeight: 1.6, marginTop: 8 }}>
        Contact location comes from video shot behind the plate: the ball's last tracked spot before contact, scaled off the 17 inch plate. Height is good to about 1 to 2 inches.
        A hollow mark was read a few frames early and can sit 2 to 4 inches high. The first and last swing of most clips are missing because the phone's slow motion export plays those seconds at normal speed.
        Swings and misses are not shown: Blast did not log them. Bat tilt, attack angle and bat speed are Blast's numbers for the same swing, matched to the video by order.
        {bats ? ` This day: ${bats}.` : ""} Front toss and machine swings are a comparison only and are not part of the bat speed model.
      </div>
    </>
  );
}
