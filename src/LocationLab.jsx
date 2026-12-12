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
//
// Body movement (Frank, 12/11/26): the selected swing's own body, replayed on the same plot ("it should just match up
// with each pitch"). swing_pose.json holds joint positions only (no footage), tracked on the Mac with Apple Vision
// (video_match_*/tools/pose_swings.py) in the plot's inch frame. It loads on demand so the other tabs do not carry it.
import { useEffect, useMemo, useRef, useState } from "react";
import SWING_DATA from "./swing_data.json";
import { T, FONT, mean, fmt, shortDate, eyebrow, SCENE_BG, GROUP_LABEL, useMeasure, Segmented, AnalysisCard, pillStyle } from "./labKit.jsx";

const HITTERS = SWING_DATA.locations || [];
const RATE = 120; // video frames per real second in the slow motion clips (approximate)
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
// Two framings: "close" is the hitting area, "full" backs out to the floor and a whole hitter so the spread reads at true scale.
// x ranges are for a right-handed hitter (the body on the negative side) and are mirrored for a lefty.
const VIEWS = {
  close: { x0: -15, x1: 15, z0: 14, z1: 44, ticks: [16, 20, 24, 28, 32, 36, 40, 44] },
  full: { x0: -58, x1: 26, z0: 0, z1: 76 }, // the least the whole hitter view shows; it grows to fit the tracked bodies
};
// Strike zone: the plate's 17 in wide, from 27% to 53.5% of the hitter's standing height (the 2026 MLB challenge-system zone).
// With no height on file (swing_data.json locations[].height, inches) it is drawn for a 6 ft hitter and labeled generic.
const zoneFor = (h) => ({ lo: 0.27 * (h || 72), hi: 0.535 * (h || 72), sized: !!h });
const feet = (h) => `${Math.floor(h / 12)} ft ${+(h % 12).toFixed(1)}`;
const FIGURE = "#262B34";
const BAT_INK = "#EDEFF2";

// The bat as tracked from the video (tools/bat_track.py): knob and barrel end per frame, in the same inches as the body.
// Half widths are a real bat's, placed by share of the drawn length, so a bat pointing toward or away from the camera draws short and thick.
const BAT_TAPER = [[0, 0.6], [0.39, 0.62], [0.73, 1.3], [1, 1.3]];
// A smooth curve through four neighbouring frames (Catmull-Rom), t from 0 to 1 between the middle two: the replay glides on an arc
// between frames, where a straight line would kink at every frame at slow speeds.
const glide = (a, b, c, d, t) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
function TrackedBat({ q, solid, trail, fade, sx, sy }) {
  const [kx, kz, tx, tz] = q, len = Math.hypot(tx - kx, tz - kz) || 1, nx = -(tz - kz) / len, nz = (tx - kx) / len;
  const pt = ([f, w], sgn) => `${sx(kx + (tx - kx) * f + sgn * w * nx)} ${sy(kz + (tz - kz) * f + sgn * w * nz)}`;
  const d = "M" + [...BAT_TAPER.map((v) => pt(v, 1)), ...BAT_TAPER.slice().reverse().map((v) => pt(v, -1))].join("L") + "Z";
  return (
    <g pointerEvents="none" opacity={fade}>
      {trail.length > 1 && <polyline points={trail.map(([x, z]) => `${sx(x)},${sy(z)}`).join(" ")} fill="none" stroke={BAT_INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" opacity="0.28" />}
      <path d={d} fill={BAT_INK} opacity={0.14 + 0.78 * solid} />
      {solid < 0.99 && <path d={d} fill="none" stroke={BAT_INK} strokeOpacity={0.6 * (1 - solid)} strokeWidth="1.2" strokeDasharray="2 4" strokeLinejoin="round" />}
    </g>
  );
}

// A 33 in bat at true scale, set on a contact spot at Blast's vertical bat angle (the barrel points away from the hitter).
const BAT_SHAPE = [[27, 0.6], [14, 0.62], [3, 1.3], [-6, 1.3]]; // inches up the bat from the ball toward the knob, half width
function Bat({ at, dir, sx, sy }) {
  const a = (Math.abs(at.vba) * Math.PI) / 180;
  const pt = ([d, w], sgn) => `${sx(dir * (dir * at.x - d * Math.cos(a) + sgn * w * Math.sin(a)))} ${sy(at.z + d * Math.sin(a) + sgn * w * Math.cos(a))}`;
  return <path d={"M" + [...BAT_SHAPE.map((q) => pt(q, 1)), ...BAT_SHAPE.slice().reverse().map((q) => pt(q, -1))].join("L") + "Z"} fill="#EDEFF2" opacity="0.92" pointerEvents="none" />;
}

// A generic 6 ft hitter at contact, seen from behind the plate, holding a 33 in bat on the given swing's spot and tilt.
// Used only when the selected swing has no tracked body. A stand-in for scale, not the athlete.
// Drawn in the hitter's own frame (body on the negative side); X() mirrors it for a lefty.
function GenericHitter({ at, dir, sx, sy, u }) {
  const a = (Math.abs(at.vba) * Math.PI) / 180, bx = dir * at.x, X = (x) => sx(dir * x), Y = sy;
  const along = (d) => [bx - d * Math.cos(a), at.z + d * Math.sin(a)]; // d inches up the bat from the ball, toward the knob
  const [hx, hz] = along(21);                                           // hands grip about 21 in from the sweet spot
  const lean = ((12 + 0.55 * Math.abs(at.vba)) * Math.PI) / 180;         // a steeper bat goes with more tilt over the plate
  const hip = [-31, 37], sh = [hip[0] + 19 * Math.sin(lean), hip[1] + 19 * Math.cos(lean)];
  const head = [sh[0] + 9.5 * Math.sin(lean * 0.6), sh[1] + 9.5 * Math.cos(lean * 0.6)];
  const shA = [sh[0] - 5 * Math.cos(lean), sh[1] + 5 * Math.sin(lean)], shB = [sh[0] + 5.5 * Math.cos(lean), sh[1] - 5.5 * Math.sin(lean)];
  const arm = (s0) => { // two 11.5 in segments from the shoulder to the hands, the elbow dropping below the line between them
    const dx = hx - s0[0], dz = hz - s0[1], d = Math.hypot(dx, dz) || 1, L = 11.5, h = d < 2 * L ? Math.sqrt(L * L - (d / 2) ** 2) : 0;
    return `M${X(s0[0])} ${Y(s0[1])}L${X(s0[0] + dx / 2 + (h * dz) / d)} ${Y(s0[1] + dz / 2 - (h * dx) / d)}L${X(hx)} ${Y(hz)}`;
  };
  const line = (pts) => "M" + pts.map(([x, z]) => `${X(x)} ${Y(z)}`).join("L");
  const body = { fill: "none", stroke: FIGURE, strokeLinecap: "round", strokeLinejoin: "round" };
  return (
    <g pointerEvents="none">
      <path d={line([[-34, 36], [-36, 19.5], [-37.5, 3.5], [-33, 1.8]])} {...body} strokeWidth={5.6 * u} />
      <path d={line([[-28, 36], [-26.5, 20], [-25.5, 3.5], [-21, 1.8]])} {...body} strokeWidth={5.6 * u} />
      <path d={line([[hip[0], hip[1] + 1], [sh[0] - 2.5 * Math.sin(lean), sh[1] - 2.5 * Math.cos(lean)]])} {...body} strokeWidth={12.5 * u} />
      <path d={line([shA, shB])} {...body} strokeWidth={6.5 * u} />
      <path d={line([sh, head])} {...body} strokeWidth={4.4 * u} />
      <circle cx={X(head[0])} cy={Y(head[1])} r={4.7 * u} fill={FIGURE} />
      <path d={arm(shA)} {...body} strokeWidth={3.9 * u} />
      <path d={arm(shB)} {...body} strokeWidth={3.9 * u} />
      <Bat at={at} dir={dir} sx={sx} sy={sy} />
      <circle cx={X(hx)} cy={Y(hz)} r={2.6 * u} fill={FIGURE} stroke={SCENE_BG} strokeWidth="1" />
    </g>
  );
}

// body = the selected swing's tracked joints (or null), frame = where the replay is.
function Plot({ swings, averages, colorBy, bats, sel, hov, onSel, onHover, view, box, body, frame, figureAt, zone }) {
  const [ref, size] = useMeasure();
  const ZONE = zone;
  const full = view === "full", V = full ? box : VIEWS.close;
  const dir = bats === "L" ? -1 : 1; // the barrel points away from the hitter
  const xa = dir === 1 ? V.x0 : -V.x1, xb = dir === 1 ? V.x1 : -V.x0;
  const W = Math.min(size.w || 320, 600), padL = 40, padR = 10, padT = 14, padB = full ? 30 : 62;
  const u = (W - padL - padR) / (xb - xa), H = padT + (V.z1 - V.z0) * u + padB;
  const sx = (v) => padL + (v - xa) * u, sy = (v) => padT + (V.z1 - v) * u;
  const tilt = (s, half) => { const a = (Math.abs(s.vba) * Math.PI) / 180, dx = dir * half * u * Math.cos(a), dy = half * u * Math.sin(a); return { x1: sx(s.x) - dx, y1: sy(s.z) - dy, x2: sx(s.x) + dx, y2: sy(s.z) + dy }; };
  const color = (s) => (colorBy === "aa" ? aaColor(s.aa) : MODE_COLOR[s.mode]);
  const py = sy(V.z0) + 16, picked = swings.find((s) => s.key === sel), hovered = hov !== sel && swings.find((s) => s.key === hov);
  const label = (s) => `${MODE_NAME[s.mode]}, swing ${s.n}: ${s.z.toFixed(1)} inches high, ${sideText(s.x, bats)}, bat angle ${s.vba.toFixed(0)} degrees, attack angle ${signed(s.aa)} degrees`;
  const r = full ? 3.6 : 5.5;
  const ticks = full ? Array.from({ length: Math.floor(V.z1 / 12) + 1 }, (_, i) => i * 12) : V.ticks, top = ticks[ticks.length - 1];
  // The replay position is a fraction of a frame while playing, so slow speeds glide between tracked frames instead of stepping.
  const at = (f) => {
    const last = body.frames - 1, i = Math.min(Math.floor(f), last), t = f - i, P = body.p;
    const o = [Math.max(i - 1, 0), i, Math.min(i + 1, last), Math.min(i + 2, last)].map((k) => k * STRIDE);
    return P.slice(o[1], o[1] + STRIDE).map((v, q) => (t === 0 ? v : glide(P[o[0] + q], v, P[o[2] + q], P[o[3] + q], t)));
  };
  const fi = body ? Math.min(Math.round(frame), body.frames - 1) : 0;
  // Floor: under the feet where the replay starts. The hitter stands nearer the camera than the front of the plate, so it sits below the plate line.
  const floor = useMemo(() => {
    if (!body) return null;
    let lo = null;
    for (let k = 0; k < body.frames && (k < 15 || lo == null); k++) { if (body.lost[k] === "1") continue; for (const j of [13, 14]) { const z = body.p[k * STRIDE + 2 * j + 1] / 10; if (lo == null || z < lo) lo = z; } }
    return lo == null ? null : lo - 3; // ankles sit about 3 in off the floor
  }, [body]);
  const showBody = full && body, atContact = showBody && !body.b && Math.abs(frame - body.c) <= 1;
  // How surely each joint was seen at this replay position, 0 to 1: the tracker's seen / filled-in marks eased over a few frames.
  const seenAt = (j) => {
    if (!body) return 1;
    let on = 0, wt = 0;
    for (let k = Math.max(0, Math.floor(frame) - 3); k <= Math.min(body.frames - 1, Math.floor(frame) + 4); k++) { const w = Math.max(0, 1 - Math.abs(k - frame) / 4); on += w * ((body.v[k] >> j) & 1); wt += w; }
    return wt ? on / wt : 1;
  };
  // The tracked bat at this replay position: glides between frames like the body, fades in and out at the ends of each stretch where
  // it is drawn, and is absent where the tracker never found it.
  const bat = useMemo(() => {
    if (!full || !body || !body.b) return null;
    const last = body.frames - 1, drawn = (k) => k >= 0 && k <= last && body.bt[k] !== "0", get = (k) => body.b.slice(4 * k, 4 * k + 4).map((v) => v / 10);
    const i = Math.min(Math.floor(frame), last), j = Math.min(i + 1, last), t = frame - i;
    if (!drawn(i)) return null;
    const b1 = get(i), b2 = drawn(j) ? get(j) : b1, b0 = drawn(i - 1) ? get(i - 1) : b1, b3 = drawn(j + 1) ? get(j + 1) : b2;
    const q = b1.map((v, n) => (t === 0 ? v : glide(b0[n], v, b2[n], b3[n], t))), trail = [];
    for (let k = Math.max(0, i - 14); k <= i; k++) { if (drawn(k)) trail.push(get(k).slice(2)); else trail.length = 0; }
    trail.push(q.slice(2));
    let lo = i, hi = i;
    while (drawn(lo - 1)) lo--;
    while (drawn(hi + 1)) hi++;
    const fade = Math.min(1, lo > 0 ? (frame - lo + 1) / 6 : 1, hi < last ? (hi - frame + 1) / 6 : 1);
    // tracked or filled in, eased over a few frames so the bat does not blink between the two looks
    let on = 0, wt = 0;
    for (let k = i - 3; k <= i + 4; k++) { if (!drawn(k)) continue; const w = Math.max(0, 1 - Math.abs(k - frame) / 4); on += w * (body.bt[k] === "2" ? 1 : 0); wt += w; }
    return { q, trail, fade: Math.max(0, fade), solid: wt ? on / wt : 0 };
  }, [full, body, frame]);
  return (
    <div ref={ref} style={{ background: SCENE_BG, borderRadius: 12, border: "1px solid rgba(255,255,255,0.05)", display: "flex", justifyContent: "center" }}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="group" aria-label={full ? "Contact location from behind the plate, with the hitter's body" : "Contact location from behind the plate"} style={{ display: "block", fontFamily: FONT }}>
        {ticks.map((z) => (
          <g key={z}>
            <line x1={padL} x2={W - padR} y1={sy(z)} y2={sy(z)} stroke="rgba(255,255,255,0.06)" />
            <text x={padL - 7} y={sy(z) + 3.5} textAnchor="end" fontSize="10" fill={T.dim}>{z === top ? z + " in" : z}</text>
          </g>
        ))}
        {showBody && floor != null && <line x1={padL} x2={W - padR} y1={sy(floor)} y2={sy(floor)} stroke="rgba(255,255,255,0.16)" />}
        {full && !body && figureAt && <GenericHitter at={figureAt} dir={dir} sx={sx} sy={sy} u={u} />}
        <rect x={sx(-8.5)} y={sy(ZONE.hi)} width={17 * u} height={(ZONE.hi - ZONE.lo) * u} fill="none" stroke="rgba(255,255,255,0.3)" strokeDasharray="4 4" />
        <text x={sx(0)} y={sy(ZONE.lo) + 13} textAnchor="middle" fontSize="10" fill={T.dim}>{ZONE.sized ? "strike zone" : "generic zone"}</text>
        {full
          ? <g><rect x={sx(-8.5)} y={sy(0) - 2} width={17 * u} height="4" rx="1" fill="rgba(255,255,255,0.6)" /><text x={sx(0)} y={sy(0) + 15} textAnchor="middle" fontSize="10" fill={T.dim}>front of plate</text></g>
          : <path d={`M${sx(-8.5)} ${py}H${sx(8.5)}V${py + 9}L${sx(0)} ${py + 20}L${sx(-8.5)} ${py + 9}Z`} fill="rgba(255,255,255,0.09)" stroke="rgba(255,255,255,0.28)" />}
        <text x={padL} y={H - 8} fontSize="10.5" fill={T.muted}>{dir === 1 ? "Inside, toward the hitter" : "Outside"}</text>
        <text x={W - padR} y={H - 8} textAnchor="end" fontSize="10.5" fill={T.muted}>{dir === 1 ? "Outside" : "Inside, toward the hitter"}</text>

        {showBody && <g pointerEvents="none"><Skeleton pts={at(0)} sx={sx} sy={sy} ghost lost={body.lost[0] === "1"} /><Skeleton pts={at(frame)} seenAt={seenAt} sx={sx} sy={sy} lost={body.lost[fi] === "1"} /></g>}
        {atContact && picked && <Bat at={picked} dir={dir} sx={sx} sy={sy} />}
        {bat && <TrackedBat {...bat} sx={sx} sy={sy} />}

        {swings.map((s) => <line key={"l" + s.key} {...tilt(s, 2.1)} stroke={color(s)} strokeWidth="1.5" strokeLinecap="round" opacity={s.key === sel ? 0 : 0.4} />)}
        {averages.map((a) => (
          <g key={"a" + a.mode}>
            <line {...tilt(a, 4.2)} stroke={MODE_COLOR[a.mode]} strokeWidth={full ? 2 : 3} strokeLinecap="round" opacity="0.95" />
            <circle cx={sx(a.x)} cy={sy(a.z)} r={full ? 5.5 : 9.5} fill={SCENE_BG} stroke={MODE_COLOR[a.mode]} strokeWidth={full ? 2 : 2.5} />
            {!full && <text x={sx(a.x)} y={sy(a.z) + 3.2} textAnchor="middle" fontSize="8.5" fontWeight="700" fill={T.white}>avg</text>}
          </g>
        ))}
        {swings.map((s) => (
          <g key={s.key} tabIndex={0} role="button" aria-label={label(s)} aria-pressed={s.key === sel} style={{ cursor: "pointer", outline: "none" }}
            onMouseEnter={() => onHover(s.key)} onMouseLeave={() => onHover(null)} onFocus={() => onHover(s.key)} onBlur={() => onHover(null)} onClick={() => onSel(s.key)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSel(s.key); } }}>
            <Mark mode={s.mode} x={sx(s.x)} y={sy(s.z)} r={r} fill={s.rough ? SCENE_BG : color(s)} stroke={s.rough ? color(s) : SCENE_BG} strokeWidth={full ? 1.5 : 2} />
            <circle cx={sx(s.x)} cy={sy(s.z)} r={full ? 8 : 13} fill="transparent" />
          </g>
        ))}
        {hovered && <g pointerEvents="none"><Mark mode={hovered.mode} x={sx(hovered.x)} y={sy(hovered.z)} r={r + 1.5} fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth="1.5" /></g>}
        {picked && (
          <g pointerEvents="none">
            {!atContact && <line {...tilt(picked, full ? 2.6 : 3.4)} stroke={T.white} strokeWidth={full ? 2 : 2.5} strokeLinecap="round" />}
            <Mark mode={picked.mode} x={sx(picked.x)} y={sy(picked.z)} r={full ? 5 : 7} fill={picked.rough ? SCENE_BG : color(picked)} stroke={T.white} strokeWidth="2" />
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
  const located = s.x != null;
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
        {located && cell("Height", s.z.toFixed(1), " in")}
        {located && cell("Side", sideText(s.x, bats), "")}
        {cell("Bat speed", fmt(s.bs, 1), " mph")}
        {cell("Vertical bat angle", fmt(s.vba, 0), "°")}
      </div>
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 10, marginTop: 12 }}>
        {cell("Attack angle", signed(s.aa), "°")}
        <AttackGlyph aa={s.aa} />
      </div>
      {!located && <div style={{ fontSize: 11, color: T.muted, lineHeight: 1.45, marginTop: 10 }}>No contact location was read for this swing, so it has no mark on the plot.</div>}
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

// ─── Body movement: the tracked skeleton and its replay controls ─────────────
// Joint order in swing_pose.json: head, neck, pelvis, then shoulders, elbows, wrists, hips, knees, ankles (left then right).
// The tracker swaps left and right now and then from this camera, so the drawing does not color one side.
const TRUNK = [[3, 4], [9, 10], [3, 9], [4, 10]];
const ARMS = [[3, 5], [5, 7], [4, 6], [6, 8]];
const LEG_A = [[9, 11], [11, 13]], LEG_B = [[10, 12], [12, 14]];
const STRIDE = 30; // 15 joints, x and y
const BONE_WHITE = "#E8EAED";
const SPEEDS = [[0.125, "1/8"], [0.25, "1/4"], [1, "Full"]];

// lost = the tracker has put both lower legs on one foot (see the legs guard in build_swinglab_data.py): one dotted
// leg is drawn in place of two.
function Skeleton({ pts, seenAt, sx, sy, ghost, lost }) {
  if (!pts) return null;
  const P = (j) => [sx(pts[2 * j] / 10), sy(pts[2 * j + 1] / 10)];
  const seen = (j) => (ghost || !seenAt ? 1 : seenAt(j));
  const ink = ghost ? "rgba(255,255,255,0.13)" : BONE_WHITE, wd = ghost ? 2 : 3;
  const bone = ([a, b], key, guess) => {
    // how surely the tracker saw this limb, 0 to 1: solid when seen, dotted when filled in, a cross-fade between (no blinking)
    const [x1, y1] = P(a), [x2, y2] = P(b), s = guess ? 0 : Math.min(seen(a), seen(b));
    return (
      <g key={key}>
        {s > 0.01 && <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={ink} strokeWidth={wd} strokeLinecap="round" opacity={s} />}
        {s < 0.99 && <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={ink} strokeWidth={wd} strokeLinecap="round" opacity={0.34 * (1 - s)} strokeDasharray="2 5" />}
      </g>
    );
  };
  const [hx, hy] = P(0), [nx, ny] = P(1), unit = Math.abs(sy(0) - sy(1));
  return (
    <g>
      {!lost && LEG_A.map((b, i) => bone(b, "la" + i))}
      {LEG_B.map((b, i) => bone(b, "lb" + i, lost))}
      {TRUNK.map((b, i) => bone(b, "t" + i))}
      {ARMS.map((b, i) => bone(b, "a" + i))}
      <line x1={nx} y1={ny} x2={hx} y2={hy} stroke={ink} strokeWidth={wd} strokeLinecap="round" />
      <circle cx={hx} cy={hy} r={4.2 * unit} fill={ghost ? "none" : SCENE_BG} stroke={ink} strokeWidth={wd} />
    </g>
  );
}

// Replay clock for one tracked swing: starts parked on contact.
function useReplay(swing) {
  const [frame, setFrame] = useState(swing ? swing.c : 0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(0.25);
  const last = swing ? swing.frames - 1 : 0;
  useEffect(() => { setFrame(swing ? swing.c : 0); setPlaying(false); }, [swing]);
  useEffect(() => {
    if (!playing || !swing) return undefined;
    let id, prev = null;
    const tick = (now) => {
      if (prev != null) {
        const step = ((now - prev) / 1000) * RATE * speed;
        setFrame((f) => { const n = f + step; if (n >= last) { setPlaying(false); return last; } return n; });
      }
      prev = now; id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, speed, swing, last]);
  const go = (f) => { setPlaying(false); setFrame((cur) => Math.max(0, Math.min(last, Math.round(typeof f === "function" ? f(Math.round(cur)) : f)))); };
  const toggle = () => { if (!playing && frame >= last) setFrame(0); setPlaying(!playing); };
  return { frame: Math.min(frame, last), last, playing, speed, setSpeed, go, toggle };
}

function Transport({ swing, rp }) {
  const dt = (rp.frame - swing.c) / RATE;
  const when = Math.abs(dt) < 0.004 ? "Contact" : `${Math.abs(dt).toFixed(2)} s ${dt < 0 ? "before" : "after"} contact`;
  const btn = { ...pillStyle(false), border: "1px solid rgba(255,255,255,0.1)", borderRadius: 9, color: T.text, minWidth: 40 };
  return (
    <div role="group" aria-label="Body replay">
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
        <button type="button" onClick={rp.toggle} style={{ ...btn, minWidth: 64, background: "rgba(79,255,176,0.12)", color: T.green, borderColor: "rgba(79,255,176,0.3)" }}>{rp.playing ? "Pause" : "Play"}</button>
        <input type="range" min={0} max={rp.last} value={Math.round(rp.frame)} aria-label="Position in the swing" aria-valuetext={when}
          onChange={(e) => rp.go(+e.target.value)} style={{ flex: 1, minWidth: 0, accentColor: T.green, height: 30 }} />
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 8 }}>
        <button type="button" aria-label="Back one frame" onClick={() => rp.go((f) => f - 1)} style={btn}>{"‹"}</button>
        <button type="button" onClick={() => rp.go(swing.c)} style={btn}>Contact</button>
        <button type="button" aria-label="Forward one frame" onClick={() => rp.go((f) => f + 1)} style={btn}>{"›"}</button>
        <Segmented label="Replay speed" options={SPEEDS} value={rp.speed} onChange={rp.setSpeed} />
        <span style={{ fontSize: 12, color: T.text, fontVariantNumeric: "tabular-nums", marginLeft: "auto" }}>{when}</span>
      </div>
    </div>
  );
}

// One row of numbered buttons per mode: the way to pick a swing without hunting for its mark.
function SwingPicker({ items, sel, onSel }) {
  return (
    <div style={{ marginTop: 14 }}>
      <div style={{ ...eyebrow, marginBottom: 8 }}>Swing</div>
      {MODES.map(([m, text]) => {
        const list = items.filter((s) => s.mode === m);
        return list.length ? (
          <div key={m} style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 6 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, color: T.muted, width: 78, flexShrink: 0, minHeight: 30 }}>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><Mark mode={m} x={5} y={5} r={3.4} fill={MODE_COLOR[m]} /></svg>{MODE_SHORT[m]}
            </span>
            <div role="group" aria-label={`${text} swings`} style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
              {list.map((s) => {
                const on = s.key === sel;
                return <button key={s.key} type="button" aria-pressed={on} aria-label={`${text} swing ${s.n}`} onClick={() => onSel(s.key)}
                  style={{ width: 32, height: 30, borderRadius: 8, cursor: "pointer", fontFamily: FONT, fontSize: 12, fontWeight: 600, fontVariantNumeric: "tabular-nums",
                    border: "1px solid " + (on ? MODE_COLOR[m] : "rgba(255,255,255,0.1)"), background: on ? MODE_COLOR[m] + "2e" : "transparent", color: on ? T.white : T.muted }}>{s.n}</button>;
              })}
            </div>
          </div>
        ) : null;
      })}
    </div>
  );
}

export function LocationTab({ name, setName }) {
  const hitter = HITTERS.find((h) => h.name === name) || HITTERS[0];
  const [dayPick, setDayPick] = useState(null);
  const [off, setOff] = useState({}); // modes switched off; the overlay of every mode a hitter has is the default view
  const [colorBy, setColorBy] = useState("mode");
  const [view, setView] = useState("full");
  const [sel, setSel] = useState(null); // the swing whose body and numbers are showing (a click or the picker)
  const [hov, setHov] = useState(null); // the mark under the pointer: an outline only
  const [pose, setPose] = useState(null);
  useEffect(() => { let live = true; import("./swing_pose.json").then((m) => { if (live) setPose(m.default); }).catch(() => {}); return () => { live = false; }; }, []);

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
  // Every swing of the day that has a contact spot, a tracked body, or both. A few have a body but no spot (the ball was not tracked).
  const items = useMemo(() => {
    const m = new Map(all.map((s) => [s.key, s]));
    if (pose && hitter) for (const r of pose.swings) {
      if (r.athlete !== hitter.name || r.date !== day) continue;
      const key = `${r.mode}-${r.n}`, cur = m.get(key);
      m.set(key, cur ? { ...cur, body: r } : { key, mode: r.mode, n: r.n, date: r.date, t: r.t, bs: r.bs, aa: r.aa, vba: r.vba, settle: r.settle, body: r });
    }
    return [...m.values()].sort((a, b) => MODES.findIndex(([k]) => k === a.mode) - MODES.findIndex(([k]) => k === b.mode) || a.n - b.n);
  }, [all, pose, hitter, day]);
  const listed = items.filter((s) => isOn(s.mode));
  const cur = listed.find((s) => s.key === sel) || listed.find((s) => s.x != null && s.body) || listed.find((s) => s.x != null) || listed[0] || null;
  const body = cur && cur.body ? cur.body : null;
  const rp = useReplay(body);
  // Whole hitter framing: at least the default box, grown to hold every tracked body and bat of the day so the scale holds from swing to swing.
  const box = useMemo(() => {
    const dir = hitter && hitter.bats === "L" ? -1 : 1, b = { ...VIEWS.full };
    for (const it of items) { if (!it.body) continue; const P = it.body.p; for (let i = 0; i < P.length; i += 2) { const x = (dir * P[i]) / 10, z = P[i + 1] / 10; if (x - 4 < b.x0) b.x0 = x - 4; if (x + 4 > b.x1) b.x1 = x + 4; if (z - 5 < b.z0) b.z0 = z - 5; if (z + 7 > b.z1) b.z1 = z + 7; } }
    // ... and every tracked bat (frames where it is drawn)
    for (const it of items) { const B = it.body && it.body.b; if (!B) continue; for (let i = 0; i < B.length; i += 2) { if (it.body.bt[i >> 2] === "0") continue; const x = (dir * B[i]) / 10, z = B[i + 1] / 10; if (x - 3 < b.x0) b.x0 = x - 3; if (x + 3 > b.x1) b.x1 = x + 3; if (z - 3 < b.z0) b.z0 = z - 3; if (z + 3 > b.z1) b.z1 = z + 3; } }
    return b;
  }, [items, hitter]);

  if (!hitter) return <div style={{ fontSize: 13, color: T.muted, padding: "24px 4px" }}>No swings have a contact location yet. They appear here once a session is filmed from behind the plate and matched to Blast.</div>;
  const pickHitter = (n) => { setName(n); setDayPick(null); setOff({}); setSel(null); setHov(null); };
  // With no tracked body to draw, a generic figure holds the bat on the selected swing, else on the first mode's average.
  const figureAt = (cur && cur.x != null ? cur : null) || averages[0] || null;
  const bats = rows.map((r) => `${MODE_NAME[r.mode].toLowerCase()} on the ${r.bat}`).join(", ");
  const anyBody = items.some((s) => s.body), anyBat = items.some((s) => s.body && s.body.b);
  const zone = zoneFor(hitter.height);

  return (
    <>
      <select value={hitter.name} onChange={(e) => pickHitter(e.target.value)} aria-label="Hitter"
        style={{ width: "100%", padding: "12px 14px", borderRadius: 12, border: "1px solid rgba(255,255,255,0.1)", background: "rgba(255,255,255,0.04)", color: T.white, fontSize: 14, fontFamily: FONT, marginBottom: 16, outline: "none" }}>
        {HITTERS.map((h) => <option key={h.name} value={h.name} style={{ background: "#14161B" }}>{h.name} ({GROUP_LABEL[h.group].toLowerCase()}, {h.swings.length} swings)</option>)}
      </select>

      <AnalysisCard
        title="Contact location and body movement"
        subtitle={`${hitter.name}, ${shortDate(day)}, seen from behind the plate. Each mark is where the ball was at contact, with the bat's tilt through it.${anyBody ? " The body is the selected swing's own, tracked from the same video." : ""}`}
        lead={(wide) => (
          <div>
            <div style={{ ...eyebrow, marginBottom: 8 }}>Overlay</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {have.map((m) => <ModeChip key={m} mode={m} on={isOn(m)} count={all.filter((s) => s.mode === m).length} onClick={() => { setOff((o) => ({ ...o, [m]: isOn(m) })); setSel(null); }} />)}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginTop: 12 }}>
              <span style={{ ...eyebrow }}>View</span>
              <Segmented label="How much of the scene to show" options={[["full", "Whole hitter"], ["close", "Close up"]]} value={view} onChange={setView} />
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
            <SwingPicker items={listed} sel={cur ? cur.key : null} onSel={setSel} />
            {wide && <Detail s={cur} bats={hitter.bats} />}
          </div>
        )}
        diagram={() => (
          <div>
            <Plot swings={shown} averages={averages} colorBy={colorBy} bats={hitter.bats} sel={cur ? cur.key : null} hov={hov} onSel={setSel} onHover={setHov}
              view={view} box={box} body={body} frame={rp.frame} figureAt={figureAt} zone={zone} />
            {view === "full" && body && <Transport swing={body} rp={rp} />}
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px", fontSize: 10.5, color: T.muted, marginTop: 10, lineHeight: 1.4 }}>
              {colorBy === "aa" && <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>Attack angle {AA_RAMP.map((c, i) => <span key={c} title={AA_STEPS[i]} style={{ width: 12, height: 8, borderRadius: 2, background: c }} />)} under 5° to 20° and up</span>}
              {view === "full" && body && <span>Dotted limb = filled in where the tracker lost it</span>}
              {view === "full" && body && <span>Faint outline = where the body started</span>}
              {view === "full" && body && body.b && <span>Bat tracked from the video, with the barrel's recent path. Dotted bat = filled in between tracked frames</span>}
              {view === "full" && body && !body.b && cur.x != null && <span>Bat drawn at contact only, 33 in at Blast's tilt</span>}
              {view === "full" && !body && figureAt && <span>No tracked body for this swing: a generic 6 ft hitter and 33 in bat stand in, for scale</span>}
              {view === "close" && anyBody && <span>Whole hitter shows the body for the selected swing</span>}
              {zone.sized
                ? <span>Strike zone sized to {hitter.name.split(" ")[0]} at {feet(hitter.height)}: {zone.lo.toFixed(0)} to {zone.hi.toFixed(0)} in high</span>
                : <span>Strike zone is generic (a 6 ft hitter): no height on file for {hitter.name.split(" ")[0]}</span>}
              {averages.length > 0 && <span>Ring = the mode's average spot and tilt</span>}
              {shown.some((s) => s.rough) && <span>Hollow mark = rough read</span>}
              <span>{shown.length} swings shown</span>
            </div>
          </div>
        )}
        // On a narrow screen the swing's numbers go under the plot, so the plot is not pushed down the page.
        aux={(wide) => <div>{!wide && <div style={{ marginBottom: 18 }}><Detail s={cur} bats={hitter.bats} /></div>}<Compare rows={rows} bats={hitter.bats} /></div>}
      />

      <div style={{ fontSize: 10, color: T.faint, lineHeight: 1.6, marginTop: 8 }}>
        {zone.sized
          ? `The dashed strike zone is sized to ${hitter.name.split(" ")[0]}'s standing height (${feet(hitter.height)}): the plate's 17 inches wide, from 27% to 53.5% of height, which is the zone the 2026 MLB challenge system uses. It is a reference, not an umpire's zone.`
          : "The dashed strike zone is generic: the plate's 17 inches wide, from 27% to 53.5% of a 6 foot hitter's height (the zone the 2026 MLB challenge system uses). It is sized to this hitter once a height is on file."}{" "}
        Contact location comes from video shot behind the plate: the ball's last tracked spot before contact, scaled off the 17 inch plate. Height is good to about 1 to 2 inches.
        A hollow mark was read a few frames early and can sit 2 to 4 inches high. The first and last swing of most clips are missing because the phone's slow motion export plays those seconds at normal speed.
        Swings and misses are not shown: Blast did not log them. Bat tilt, attack angle and bat speed are Blast's numbers for the same swing, matched to the video by order.
        {bats ? ` This day: ${bats}.` : ""} Front toss and machine swings are a comparison only and are not part of the bat speed model.
        {anyBody ? " The body is tracked from the same one camera and drawn in the same inches as the marks, so it is a flat picture: read it for the shape and order of the movement, not for exact angles. The hitter stands nearer the camera than the front of the plate, which is why the feet sit below the plate line. Each video frame is read five ways and the reads are combined. Where the tracker still loses a joint, most often a leg in the follow-through, it is filled in from the frames around it and drawn dotted. On 3 swings it slid a lower leg onto the other foot; that foot is put back where it was planted and drawn dotted. Body and bat are then smoothed, heavily while they are slow and lightly while they are fast, so the stance does not shake and the swing does not lag." + (anyBat ? " The light blue bat is tracked from the same video through the whole swing: by its colour, and while it is moving by its motion, which also finds its white face. Where it could not be followed for a few frames (it blurs and points at the camera just before and just after contact) it is filled in along its path and drawn dotted. Where it could not be found at all it is left out. It draws short when it points toward or away from the camera. Where the white face sat still against the wall in the load it could not be found; there the bat is drawn dotted from where the same hitter held it on his other swings that day. At contact the tracked tilt came within 10 degrees of Blast's on 29 of 31 swings. The black facility bat is not tracked: on those swings a 33 in bat appears only at contact, drawn from Blast's tilt." : " The bat is not tracked: it appears only at contact, drawn from Blast's tilt.") + " Replay timing is approximate, about 120 video frames for each second of the swing. Only joint positions are stored here, never the video." : ""}
      </div>
    </>
  );
}
