# sync-trigger: 2026-12-03 Jordan Steiger jump data (scheduled sync skipped)
#!/usr/bin/env python3
# Suppress blake2 hash warnings on macOS Python 3.14
import warnings
warnings.filterwarnings("ignore")
import logging as _lg
_lg.disable(_lg.CRITICAL)
import hashlib
_lg.disable(_lg.NOTSET)
del _lg

import os, random, sys, json, threading, time, requests
from datetime import datetime, timezone
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed

TENANT_ID = "3127f695-175f-4b63-8331-f1295a34cd51"
AUTH_URL = "https://auth.prd.vald.com/oauth/token"
FORCEDECKS_BASE = "https://prd-use-api-extforcedecks.valdperformance.com"
PROFILES_BASE = "https://prd-use-api-externalprofile.valdperformance.com"

# VALD profile-name typos -> portal-canonical spelling (mirrors dynamo_sync's
# NAME_ALIASES). Applied wherever a profile becomes an athlete name, so adding
# an entry re-canonicalizes the whole store on the next sync run.
NAME_ALIASES = {
    "Alex Rodriquez": "Alex Rodriguez",   # VALD typo (missing g), 2026-08-01
}

def profile_name(profile):
    n = f"{profile.get('givenName', '')} {profile.get('familyName', '')}".strip()
    return NAME_ALIASES.get(n, n)
TENANTS_BASE = "https://prd-use-api-externaltenants.valdperformance.com"
AUTH_AUDIENCE = "vald-api-external"
CLIENT_ID = os.environ.get("VALD_CLIENT_ID", "jOvajkmerTNoNt1wV4xrtgEizdBCt8Va")
CLIENT_SECRET = os.environ.get("VALD_CLIENT_SECRET", "")
TESTS_PAGE_SIZE = 50
STATE_FILE = "vald_sync_state.json"
OUTPUT_FILE = "forcedecks_portal.json.gz"
# The store is gzip-compressed on disk (2026-10-18): the plain JSON hit
# GitHub's 100 MiB blob limit. Same bytes inside, ~8x smaller in git. Every
# reader goes through _open_store so the compression is invisible.
LEGACY_OUTPUT_FILE = "forcedecks_portal.json"


def _open_store(mode="r"):
    """Open the ForceDecks store for text I/O, gzip-transparent. Reading falls
    back to the legacy plain file if the .gz does not exist yet."""
    import gzip
    if mode.startswith("r") and not os.path.exists(OUTPUT_FILE) and os.path.exists(LEGACY_OUTPUT_FILE):
        return open(LEGACY_OUTPUT_FILE, mode)
    return gzip.open(OUTPUT_FILE, mode + "t", encoding="utf-8")
RATE_LIMIT_PAUSE = 0.05

# ─── Portal Metrics (only these get kept) ────────────────────────────────────
# Maps result ID → { portal display name, unit, scale factor }
PORTAL_METRICS = {
    # CMJ metrics
    6553614: {"key": "jumpHeight",         "label": "Jump Height",         "unit": "in",   "scale": 1},
    # RSI-modified (Imp-Mom) — the variant RPM reads in VALD Hub, and consistent
    # with jumpHeight above (6553614 = "Jump Height (Imp-Mom) in Inches").
    # 6553698 is plain "RSI-modified" (flight-time derived) — do not use.
    # Names verified against GET /resultdefinitions (see fd_result_definitions.json).
    6553733: {"key": "rsiModified",        "label": "RSI-modified (Imp-Mom)", "unit": "m/s", "scale": 0.01},
    6553604: {"key": "relativePower",      "label": "Relative Power",      "unit": "W/kg", "scale": 1},
    # Braking slot = Eccentric Deceleration Mean Force / BW (id 6553757), a ×BW
    # multiple. Replaced Eccentric Braking RFD (6553678) 2026-07-17: RFD is a rate
    # and measured ~11% between-trial CV vs ~4% for this mean force — far steadier
    # for tracking training adaptation, and legible to parents ("braked at 1.9×BW").
    # Native to Hub (the 7340* "Takeoff" twin is empty). See rpm-portal memory.
    6553757: {"key": "brakingForceBW",     "label": "Ecc Braking Force / BW", "unit": "×BW", "scale": 1},
    6553603: {"key": "cmDepth",            "label": "Countermovement Depth", "unit": "cm", "scale": 1},  # signed (neg = deeper); context for braking
    6553712: {"key": "concentricImpulse",  "label": "Concentric Impulse",  "unit": "N·s",  "scale": 1},
    # Physicality radar additions (2026-07-23): absolute peak power, mean power
    # relative to bodymass, and early-drive impulse in the first 100ms of the
    # concentric. 6553* family = the populated CMJ ids (7340* twins are empty).
    6553633: {"key": "peakPower",          "label": "Peak Power",          "unit": "W",    "scale": 1},
    6553624: {"key": "conMeanPowerBM",     "label": "Conc Mean Power / BM","unit": "W/kg", "scale": 1},
    6553675: {"key": "conImpulse100",      "label": "Conc Impulse-100ms",  "unit": "N·s",  "scale": 1},
    6553703: {"key": "eccBrakingImpulse",  "label": "Ecc Braking Impulse", "unit": "N·s",  "scale": 1},
    6553685: {"key": "concPeakForce",      "label": "Conc Peak Force",     "unit": "N",    "scale": 1},
     655387: {"key": "bodyweightLbs",      "label": "Bodyweight",          "unit": "lbs",  "scale": 2.20462},
    # ── 2026-08-01 metric sweep: 18 pre-registered candidates (timing/velocity/
    # force-at-event/stiffness/landing/RFD). Screened vs velo residual after the
    # [refresh-cmj] backfill; verdicts in the velo-model notes. Additive only.
    6553643: {"key": "contractionTime",   "label": "Contraction Time", "unit": "ms", "scale": 1000, "trialOnly": True},
    6553657: {"key": "concDuration",      "label": "Concentric Duration", "unit": "ms", "scale": 1000, "trialOnly": True},
    6553664: {"key": "brakingPhaseDur",   "label": "Braking Phase Duration", "unit": "ms", "scale": 1000, "trialOnly": True},
    6553668: {"key": "eccDecelPhaseDur",  "label": "Ecc Deceleration Phase Duration", "unit": "s", "scale": 1, "trialOnly": True},
    # 2026-11-05 phase bar (Frank's call; ~/Desktop/Pitch Model/cmj_strategy/
    # PHASE_BAR_SPEC.md): with 6553668 above, contractionTime and concDuration,
    # these split contraction time into unload / yield / brake / push on the
    # strategy cards. Display only, never a bucket input. Backfill via [refresh-cmj].
    # Pinned in ms like contractionTime/concDuration (0.01 ms after the 2-dp store
    # rounding), NOT seconds like 6553668 above, which keeps only 10 ms.
    6553744: {"key": "eccUnloadPhaseDur", "label": "Ecc Unloading Phase Duration", "unit": "ms", "scale": 1000, "trialOnly": True},
    6553750: {"key": "eccYieldPhaseDur",  "label": "Ecc Yielding Phase Duration",  "unit": "ms", "scale": 1000, "trialOnly": True},
    # 6553642 concTimeToPF DROPPED 2026-08-09 (Frank's call, DECISIONS_2026-08-09.md).
    # VALD emits a literal 0 on 42.9% of reps instead of omitting the value — an
    # upstream event-detection failure, not a real "peak force at concentric onset".
    # Averages come out ~43% low. Evidence: ~/Desktop/Pitch Model/cmj_strategy/
    # impulse_rsi_model/CMJ_METRIC_AUDIT.md. Historical values already in
    # forcedecks_portal.json are intentionally KEPT; only future capture stops.
    6553660: {"key": "ftCtRatio",         "label": "Flight Time:Contraction Time", "unit": "", "scale": 1, "trialOnly": True},
    6553634: {"key": "concPeakVelo",      "label": "Concentric Peak Velocity", "unit": "m/s", "scale": 1, "trialOnly": True},
    6553701: {"key": "eccPeakVelo",       "label": "Eccentric Peak Velocity", "unit": "m/s", "scale": 1, "trialOnly": True},
    # trialOnly REMOVED 2026-08-07: the L/R split is the transition-leak signal
    # the CMJ-strategy S2 bucket was approximating. Verified stable within
    # athlete (session-to-session sd 1-3% vs a -26..+24% between-athlete range).
    6553713: {"key": "forceAtZeroV",      "label": "Force at Zero Velocity", "unit": "N", "scale": 1},
    # ── 2026-08-07 CMJ-strategy widening. The trials endpoint carries 273
    # result definitions per rep; we pin only what has a stated use. P1/P2 are
    # the bimodality (stalled second push) the 44-metric set could not see.
    6553676: {"key": "p1ConcImpulse",     "label": "P1 Concentric Impulse", "unit": "N·s", "scale": 1},
    6553677: {"key": "p2ConcImpulse",     "label": "P2 Concentric Impulse", "unit": "N·s", "scale": 1},
    6553725: {"key": "p2p1ImpulseRatio",  "label": "P2:P1 Concentric Impulse", "unit": "", "scale": 1, "trialOnly": True},
    6553726: {"key": "ci100Ratio",        "label": "Conc Impulse-100ms:Conc Impulse", "unit": "", "scale": 1, "trialOnly": True},
    6553673: {"key": "forceAtPeakPower",  "label": "Force at Peak Power", "unit": "N", "scale": 1, "trialOnly": True},
    6553718: {"key": "cmjStiffness",      "label": "CMJ Stiffness", "unit": "N/m", "scale": 1, "trialOnly": True},
    6553709: {"key": "activeStiffness",   "label": "Active Stiffness", "unit": "N/m", "scale": 1, "trialOnly": True},
    6553612: {"key": "landingRfd",        "label": "Landing RFD", "unit": "N/s", "scale": 1, "trialOnly": True},
    6553647: {"key": "landingPeakForceBM", "label": "Landing Net Peak Force / BM", "unit": "N/kg", "scale": 1, "trialOnly": True},
    6553727: {"key": "landingImpulse",    "label": "Landing Impulse", "unit": "N s", "scale": 1, "trialOnly": True},
    6553768: {"key": "landingStiffness",  "label": "Landing Stiffness", "unit": "N/m", "scale": 1, "trialOnly": True},
    6553682: {"key": "eccDecelRfd",       "label": "Ecc Deceleration RFD", "unit": "N/s", "scale": 1, "trialOnly": True},
    # 6553641 concMaxRfd DROPPED 2026-08-09 (Frank's call, DECISIONS_2026-08-09.md).
    # Present on only 17.7% of reps, and the populated subset is non-random, so any
    # reference built on it compares different athletes to each other. Evidence:
    # ~/Desktop/Pitch Model/cmj_strategy/impulse_rsi_model/CMJ_METRIC_AUDIT.md.
    # Historical values in forcedecks_portal.json are KEPT; only future capture stops.
    # HJ (Hop Jump) metrics — VALD returns CT/FT in seconds, scale ×1000 to ms
    13303830: {"key": "hopMeanRsi",        "label": "Hop Mean RSI (FT/CT)","unit": "ratio","scale": 1},
    13303819: {"key": "hopRsi",            "label": "Hop RSI (FT/CT)",     "unit": "ratio","scale": 1},
    13303814: {"key": "hopContactTime",    "label": "Hop Contact Time",    "unit": "ms",   "scale": 1000},
    # ── 2026-08-01 hop sweep: 10 pre-registered HJ candidates (BestHop set-level
    # aggregates + Fatigue family). Screened vs velo residual after [refresh-hop].
    13303821: {"key": "bestActiveStiffness", "label": "Best Active Stiffness", "unit": "N/m", "scale": 1, "trialOnly": True},
    13303812: {"key": "bestLandingRfd",    "label": "Best Landing RFD",      "unit": "N/s", "scale": 1, "trialOnly": True},
    13303813: {"key": "bestTimeToPF",      "label": "Best Time to Peak Force", "unit": "ms", "scale": 1000, "trialOnly": True},
    13303817: {"key": "bestImpulse",       "label": "Best Impulse",          "unit": "N s", "scale": 1, "trialOnly": True},
    13303811: {"key": "bestAvgForce",      "label": "Best Average Force",    "unit": "N",   "scale": 1, "trialOnly": True},
    13303855: {"key": "bestPeakPower",     "label": "Best Peak Power",       "unit": "W",   "scale": 1, "trialOnly": True},
    13303816: {"key": "bestJumpHeightFT",  "label": "Best Jump Height (FT)", "unit": "cm",  "scale": 1, "trialOnly": True},
    13303841: {"key": "rsiFatigue",        "label": "RSI Fatigue",           "unit": "%",   "scale": 1, "trialOnly": True},
    13303840: {"key": "peakForceFatigue",  "label": "Peak Force Fatigue",    "unit": "%",   "scale": 1, "trialOnly": True},
    13303843: {"key": "stiffnessFatigue",  "label": "Stiffness Fatigue",     "unit": "%",   "scale": 1, "trialOnly": True},
    13303815: {"key": "hopFlightTime",     "label": "Hop Flight Time",     "unit": "ms",   "scale": 1000},
    13303818: {"key": "hopPeakForce",      "label": "Hop Peak Force",      "unit": "N",    "scale": 1},
}
PORTAL_METRIC_IDS = set(PORTAL_METRICS.keys())

# ─── PPU (Plyometric Push Up) metrics — kept ONLY on PPU tests ───────────────
# Scoped like the hop set: Flight/Contraction Time are generic Takeoff-group
# ids that also exist on jump tests, where we don't keep them. Wire units for
# the time metrics are unverified (the hop twins arrive in SECONDS despite ms
# catalog labels), so _ppu_norm() normalizes defensively instead of trusting a
# fixed scale. Ids verified against fd_result_definitions.json.
PPU_METRICS = {
    6553606: {"key": "flightTime",      "label": "Flight Time",                 "unit": "ms"},
    6553643: {"key": "contractionTime", "label": "Contraction Time",            "unit": "ms"},
    7405572: {"key": "pushUpHeight",    "label": "Push Up Height (Flight Time)","unit": "cm"},
    6553637: {"key": "conRfd",          "label": "Concentric RFD",              "unit": "N/s"},
    6553678: {"key": "eccBrakingRfd",   "label": "Eccentric Braking RFD",       "unit": "N/s"},
    7405574: {"key": "pushUpDepth",     "label": "Push Up Depth",               "unit": "cm"},
    6553686: {"key": "concPeakForceBM", "label": "Concentric Peak Force / BM",  "unit": "N/kg"},
}
PPU_METRIC_IDS = set(PPU_METRICS.keys())


def _ppu_norm(key, value):
    """Wire-unit defense for PPU metrics. Times: seconds → ms when value < 10
    (real PPU times are 100-3000 ms). Lengths: metres → cm when value < 1
    (real heights/depths are 5-60 cm). Identity when values already arrive in
    display units, so a future wire change cannot double-scale."""
    if value is None:
        return None
    if key in ("flightTime", "contractionTime") and 0 < value < 10:
        return value * 1000.0
    if key in ("pushUpHeight", "pushUpDepth") and 0 < value < 1:
        return value * 100.0
    return value

# Per-hop repeat results (Takeoff group, isRepeatResult=True). Averaging these
# over ALL hops in a set gives the WHOLE-SET mean that VALD Hub headlines.
# VALD's own "Mean RSI" (13303830) is the mean of only the best N hops, so it
# reads high (e.g. 3.04 vs the whole-set 2.86 Hub shows). CT/FT come in seconds.
HOP_REPEAT_IDS = {
    "rsi": 13303852,   # RSI (Flight/Contact Time) per hop — ratio
    "ct":  13303847,   # Contact Time per hop — seconds
    "ft":  13303848,   # Flight Time per hop — seconds
    "pf":  13303851,   # Peak Force per hop (limb "Trial" = L+R total) — N
}


def log(msg):
    print(f"[{datetime.now().strftime('%H:%M:%S')}] {msg}", flush=True)


def authenticate():
    if not CLIENT_SECRET:
        print("ERROR: VALD_CLIENT_SECRET not set. Run: export VALD_CLIENT_SECRET=\"your_secret\"", flush=True)
        sys.exit(1)
    log("Authenticating with VALD...")
    resp = requests.post(AUTH_URL, json={
        "client_id": CLIENT_ID, "audience": AUTH_AUDIENCE,
        "grant_type": "client_credentials", "client_secret": CLIENT_SECRET,
    }, timeout=15)
    resp.raise_for_status()
    data = resp.json()
    log(f"Authenticated! Token valid for {data.get('expires_in', 86400) // 3600}h.")
    return data["access_token"]


def H(token):
    return {"Authorization": f"Bearer {token}"}


def fetch_groups(token):
    """Return {groupId: groupName} for all groups in this tenant."""
    log("Fetching groups...")
    resp = requests.get(f"{TENANTS_BASE}/groups",
        headers=H(token), params={"TenantId": TENANT_ID}, timeout=30)
    resp.raise_for_status()
    groups = {}
    for g in resp.json().get("groups", []):
        groups[g["id"]] = g.get("name", "")
    log(f"Total groups: {len(groups)} ({', '.join(groups.values())})")
    return groups


def fetch_profiles(token):
    log("Fetching profiles...")
    resp = requests.get(f"{PROFILES_BASE}/profiles",
        headers=H(token), params={"tenantId": TENANT_ID, "pageSize": 500}, timeout=30)
    resp.raise_for_status()
    profiles = {}
    for p in resp.json().get("profiles", []):
        profiles[p["profileId"]] = {
            "givenName": p.get("givenName", ""),
            "familyName": p.get("familyName", ""),
            "dateOfBirth": p.get("dateOfBirth"),
            "groups": [],  # populated by attach_groups_to_profiles
        }
    log(f"Total profiles: {len(profiles)}")
    return profiles


def attach_groups_to_profiles(token, profiles, groups):
    """For each group, fetch its members and tag each profile with group names.
    Modifies `profiles` in place."""
    log("Fetching group memberships...")
    for group_id, group_name in groups.items():
        time.sleep(RATE_LIMIT_PAUSE)
        resp = requests.get(f"{PROFILES_BASE}/profiles",
            headers=H(token),
            params={"tenantId": TENANT_ID, "GroupId": group_id, "pageSize": 500},
            timeout=30)
        resp.raise_for_status()
        members = resp.json().get("profiles", [])
        for p in members:
            pid = p.get("profileId")
            if pid in profiles and group_name not in profiles[pid]["groups"]:
                profiles[pid]["groups"].append(group_name)
        log(f"  {group_name}: {len(members)} members")


def fetch_tests(token, modified_from="2020-01-01T00:00:00Z"):
    log(f"Fetching tests (modified from {modified_from[:10]})...")
    all_tests = []
    cursor = modified_from
    page = 0
    while True:
        time.sleep(RATE_LIMIT_PAUSE)
        # VALD quota is 25 calls per 5s shared across endpoints; full-history
        # pagination (~350 pages) trips it under load. Back off and retry on
        # 429 instead of dying (bit both [refresh-hop] runs, 2026-08-02).
        for attempt in range(6):
            resp = requests.get(f"{FORCEDECKS_BASE}/tests", headers=H(token),
                params={"tenantId": TENANT_ID, "modifiedFromUtc": cursor}, timeout=30)
            if resp.status_code != 429:
                break
            wait = 6 + attempt * 4
            log(f"  Tests page rate-limited (429); waiting {wait}s...")
            time.sleep(wait)
        if resp.status_code == 204:
            log(f"  No new data (HTTP 204)")
            break
        if resp.status_code != 200:
            log(f"  ERROR: API returned {resp.status_code}: {resp.text[:200]}")
            resp.raise_for_status()
        try:
            tests = resp.json().get("tests", [])
        except Exception as e:
            log(f"  ERROR: Failed to parse JSON: {e}")
            log(f"  Response content: {resp.text[:300]}")
            raise
        if not tests:
            break
        all_tests.extend(tests)
        page += 1
        last_modified = tests[-1].get("modifiedDateUtc", "")
        log(f"  Tests page {page}: {len(tests)} (total: {len(all_tests)}, through {last_modified[:10]})")
        if len(tests) < TESTS_PAGE_SIZE or last_modified == cursor:
            break
        cursor = last_modified
    log(f"Total tests: {len(all_tests)}")
    return all_tests


def fetch_trials_for_test(token, test_id):
    url = f"{FORCEDECKS_BASE}/v2019q3/teams/{TENANT_ID}/tests/{test_id}/trials"
    time.sleep(RATE_LIMIT_PAUSE)
    try:
        resp = requests.get(url, headers=H(token), timeout=30)
        resp.raise_for_status()
        return resp.json()
    except requests.exceptions.HTTPError as e:
        if e.response.status_code == 429:
            log("  Rate limited, waiting 5s...")
            time.sleep(5)
            resp = requests.get(url, headers=H(token), timeout=30)
            resp.raise_for_status()
            return resp.json()
        return []
    except Exception:
        return []


# Cooperative 429 cooldown: when VALD throttles one worker, every worker
# pauses until the window passes instead of burning its own retry budget
# against the same wall. The 2026-08-02 round-2 hop re-pull died at trial
# 1500/7968 exactly this way — a sustained tenant-side throttle (Hub
# activity shares the quota) outlasted five short per-test retries.
_cooldown = {"until": 0.0}
_cooldown_lock = threading.Lock()


def _respect_cooldown():
    while True:
        wait = _cooldown["until"] - time.time()
        if wait <= 0:
            return
        time.sleep(min(wait, 5))


def _set_cooldown(seconds):
    with _cooldown_lock:
        _cooldown["until"] = max(_cooldown["until"], time.time() + seconds)


def fetch_trials_strict(token, test_id, tries=9):
    """Like fetch_trials_for_test but RAISES on persistent failure instead of
    returning []. Used by the CMJ/hop refreshes: a silently-empty result would
    make build_portal_data drop that test entirely (data loss). Better to fail
    the whole job — nothing gets committed — than to lose tests.
    429s: exponential backoff capped at 45s honoring Retry-After, shared
    through a process-wide cooldown so a sustained throttle window pauses all
    workers together."""
    url = f"{FORCEDECKS_BASE}/v2019q3/teams/{TENANT_ID}/tests/{test_id}/trials"
    for attempt in range(tries):
        _respect_cooldown()
        try:
            resp = requests.get(url, headers=H(token), timeout=30)
            if resp.status_code == 429:
                try:
                    wait = float(resp.headers.get("Retry-After"))
                except (TypeError, ValueError):
                    wait = min(45, 2 * (2 ** attempt))
                _set_cooldown(wait + random.uniform(0, 2))
                continue
            resp.raise_for_status()
            return resp.json()
        except requests.RequestException as e:
            if attempt < tries - 1:
                time.sleep(1.5 * (attempt + 1))
                continue
            raise RuntimeError(f"trials fetch failed for {test_id}: {e}")
    raise RuntimeError(f"trials fetch: 429 budget exhausted for {test_id}")


def fetch_all_trials_parallel(token, tests, workers=5):
    """Fetch trials for many tests concurrently (bounded). Any worker error
    propagates and aborts the run (strict). Modest worker count keeps VALD
    rate-limiting manageable; the 429 backoff in fetch_trials_strict absorbs
    the rest."""
    out = {}
    done = 0
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(fetch_trials_strict, token, t["testId"]): t["testId"]
                for t in tests}
        for f in as_completed(futs):
            out[futs[f]] = f.result()  # re-raises any worker exception
            done += 1
            if done % 250 == 0:
                log(f"  trials {done}/{len(tests)}")
    return out


# -- 2026-10-18 CMJ Takeoff-family sweep (Frank's go). One-off pull of the
# eccentric sub-phase / concentric-rate family that the stored metric set
# never covered, written to sweeps/<date>.json.gz for the pre-registered
# velo-model screen (median-of-sessions for rate metrics; rank-based and
# drop-top-3 robustness). Trial limb only. Never merged into the store.
SWEEP_CMJ_IDS = {
    6553711: {"name": "Active Stiffness Index", "unit": "", "scale": 1},
    6553601: {"name": "Average Force", "unit": "N", "scale": 1},
    13303862: {"name": "Average Power", "unit": "W", "scale": 1},
    6553670: {"name": "Braking Phase Duration:Concentric Duration", "unit": "%", "scale": 1},
    6553674: {"name": "Concentric Impulse-50ms", "unit": "N s", "scale": 1},
    6553762: {"name": "Concentric Impulse:Eccentric Deceleration Impulse Ratio", "unit": "", "scale": 1},
    6553641: {"name": "Concentric Maximum RFD", "unit": "N/s", "scale": 1},
    6553619: {"name": "Concentric Mean Force", "unit": "N", "scale": 1},
    6553738: {"name": "Concentric Mean Instantaneous Power", "unit": "W", "scale": 1},
    6553623: {"name": "Concentric Mean Power", "unit": "W", "scale": 1},
    6553626: {"name": "Concentric Mean Velocity", "unit": "m/s", "scale": 1},
    6553637: {"name": "Concentric RFD", "unit": "N/s", "scale": 1},
    6553638: {"name": "Concentric RFD - 100ms", "unit": "N/s", "scale": 1},
    6553639: {"name": "Concentric RFD - 200ms", "unit": "N/s", "scale": 1},
    6553640: {"name": "Concentric RFD - 50ms", "unit": "N/s", "scale": 1},
    6553692: {"name": "Concentric RPD", "unit": "W/s", "scale": 1},
    6553696: {"name": "Concentric RPD - 100ms", "unit": "W/s", "scale": 1},
    6553694: {"name": "Concentric RPD - 50ms", "unit": "W/s", "scale": 1},
    6553658: {"name": "Contraction Time:Eccentric Duration", "unit": "%", "scale": 1},
    6553667: {"name": "Eccentric Acceleration Phase Duration", "unit": "s", "scale": 1},
    6553678: {"name": "Eccentric Braking RFD", "unit": "N/s", "scale": 1},
    6553680: {"name": "Eccentric Braking RFD-100ms", "unit": "N/s", "scale": 1},
    6553704: {"name": "Eccentric Deceleration Impulse", "unit": "N s", "scale": 1},
    6553723: {"name": "Eccentric Deceleration Impulse:Concentric Impulse", "unit": "", "scale": 1},
    6553672: {"name": "Eccentric Deceleration Mean Force", "unit": "N", "scale": 1},
    6553770: {"name": "Eccentric Deceleration Mean Power", "unit": "W", "scale": 1},
    6553771: {"name": "Eccentric Deceleration Mean Velocity", "unit": "m/s", "scale": 1},
    6553760: {"name": "Eccentric Deceleration Peak Force", "unit": "N", "scale": 1},
    6553644: {"name": "Eccentric Duration", "unit": "ms", "scale": 1000},
    6553715: {"name": "Eccentric Impulse", "unit": "N s", "scale": 1},
    6553671: {"name": "Eccentric Mean Braking Force", "unit": "N", "scale": 1},
    6553620: {"name": "Eccentric Mean Force", "unit": "N", "scale": 1},
    6553621: {"name": "Eccentric Mean Power", "unit": "W", "scale": 1},
    6553687: {"name": "Eccentric Peak Force", "unit": "N", "scale": 1},
    6553702: {"name": "Eccentric Peak Power", "unit": "W", "scale": 1},
    6553724: {"name": "Eccentric Peak Power:Concentric Peak Power", "unit": "", "scale": 1},
    6553716: {"name": "Eccentric Unloading Impulse", "unit": "N s", "scale": 1},
    6553744: {"name": "Eccentric Unloading Phase Duration", "unit": "s", "scale": 1},
    6553747: {"name": "Eccentric Unloading Phase Impulse", "unit": "N s", "scale": 1},
    6553748: {"name": "Eccentric Unloading Phase Mean Force", "unit": "N", "scale": 1},
    6553745: {"name": "Eccentric Unloading Phase RFD", "unit": "N/s", "scale": 1},
    6553750: {"name": "Eccentric Yielding Phase Duration", "unit": "s", "scale": 1},
    6553753: {"name": "Eccentric Yielding Phase Impulse", "unit": "N s", "scale": 1},
    6553754: {"name": "Eccentric Yielding Phase Mean Force", "unit": "N", "scale": 1},
    6553751: {"name": "Eccentric Yielding Phase RFD", "unit": "N/s", "scale": 1},
    6553659: {"name": "Eccentric:Concentric Duration", "unit": "%", "scale": 1},
    6553622: {"name": "Eccentric:Concentric Mean Force Ratio", "unit": "%", "scale": 1},
    6553606: {"name": "Flight Time", "unit": "ms", "scale": 1000},
    6553661: {"name": "FlightTime:Eccentric Duration", "unit": "", "scale": 1},
    6553691: {"name": "Lower-Limb Stiffness", "unit": "N/m", "scale": 1},
    6553690: {"name": "Mean Eccentric+Concentric Power:Time", "unit": "W/s", "scale": 1},
    6553663: {"name": "Minimum Eccentric Force", "unit": "N", "scale": 1},
    6553707: {"name": "Peak Drive-Off Force", "unit": "N", "scale": 1},
    6553736: {"name": "Peak Instantaneous Power", "unit": "W", "scale": 1},
    6553631: {"name": "Peak Takeoff Acceleration", "unit": "m/s\u00b2", "scale": 1},
    13172744: {"name": "Peak Takeoff Force", "unit": "N", "scale": 1},
    6553714: {"name": "Positive Impulse", "unit": "N s", "scale": 1},
    6553717: {"name": "Positive Takeoff Impulse", "unit": "N s", "scale": 1},
    6553666: {"name": "Time to Braking Phase", "unit": "s", "scale": 1},
    6553699: {"name": "Total Work", "unit": "J", "scale": 1},
    6553700: {"name": "Velocity at Peak Power", "unit": "m/s", "scale": 1}
}


def sweep_cmj():
    from datetime import date as _date
    import gzip
    log("=" * 50)
    log(f"CMJ sweep: {len(SWEEP_CMJ_IDS)} Takeoff-family metrics, trial limb only")
    log("=" * 50)
    token = authenticate()
    profiles = fetch_profiles(token)
    names = {pid: profile_name(p) for pid, p in profiles.items()}  # fetch_profiles returns a dict keyed by profileId
    all_tests = fetch_tests(token, "2020-01-01T00:00:00Z")
    cmj = [t for t in all_tests if t.get("testType") == "CMJ"]
    log(f"CMJ tests: {len(cmj)} of {len(all_tests)}")
    if not cmj:
        log("No CMJ tests returned; aborting.")
        sys.exit(1)
    trials_by_test = fetch_all_trials_parallel(token, cmj)
    out = []
    for t in cmj:
        rows = []
        for tr in trials_by_test.get(t["testId"]) or []:
            vals = {}
            for r in tr.get("results", []):
                rid = r.get("resultId")
                if rid is None:
                    rid = r.get("definition", {}).get("id")
                if rid in SWEEP_CMJ_IDS and r.get("limb", "Trial") in (None, "Trial") and r.get("value") is not None:
                    vals[str(rid)] = round(r["value"] * SWEEP_CMJ_IDS[rid]["scale"], 3)
            if vals:
                rows.append(vals)
        if rows:
            out.append({"profileId": t.get("profileId"), "name": names.get(t.get("profileId")),
                        "date": t.get("recordedDateUtc") or t.get("testDateUtc") or t.get("modifiedDateUtc"),
                        "testId": t["testId"], "trials": rows})
    os.makedirs("sweeps", exist_ok=True)
    path = f"sweeps/cmj_takeoff_{_date.today():%Y-%m-%d}.json.gz"
    with gzip.open(path, "wt", encoding="utf-8") as f:
        json.dump({"meta": {"ranAt": datetime.now(timezone.utc).isoformat(),
                            "metrics": {str(k): v for k, v in SWEEP_CMJ_IDS.items()}},
                   "tests": out}, f, separators=(",", ":"), default=str)
    log(f"SWEEP COMPLETE: {len(out)} CMJ tests with values -> {path} ({os.path.getsize(path)/1048576:.1f} MB)")


def refresh_cmj():
    """Re-fetch + re-extract ONLY CMJ tests and merge them into the existing
    portal JSON, leaving Hop (HJ) / IMTP / everything else untouched. Used to
    apply a CMJ-metric change (e.g. RSI-modified → Imp-Mom variant) without a
    full 16k-test re-pull that can't finish in one CI job. RSI-modified only
    exists on CMJ tests, so this is the minimal correct scope."""
    log("=" * 50)
    log("CMJ-only refresh (re-pull trials for CMJ tests)")
    log("=" * 50)
    if not os.path.exists(OUTPUT_FILE):
        log(f"ERROR: {OUTPUT_FILE} missing — nothing to merge into.")
        sys.exit(1)
    token = authenticate()
    profiles = fetch_profiles(token)
    groups = fetch_groups(token)
    attach_groups_to_profiles(token, profiles, groups)

    all_tests = fetch_tests(token, "2020-01-01T00:00:00Z")
    cmj = [t for t in all_tests if t.get("testType") == "CMJ"]
    log(f"CMJ tests: {len(cmj)} of {len(all_tests)} total")
    if not cmj:
        log("No CMJ tests returned — aborting rather than wiping CMJ data.")
        sys.exit(1)

    trials_by_test = fetch_all_trials_parallel(token, cmj)
    log(f"Fetched trials for {len(trials_by_test)} CMJ tests.")
    new_data = build_portal_data(profiles, cmj, trials_by_test)  # CMJ-only athletes

    with _open_store("r") as f:
        existing = json.load(f)
    existing, stats = merge_cmj(existing, new_data)
    with _open_store("w") as f:
        json.dump(existing, f, separators=(',', ':'), default=str)
    log("=" * 50)
    log(f"CMJ REFRESH COMPLETE — dropped {stats['dropped']} old CMJ tests, added "
        f"{stats['added']} fresh; {stats['totalTests']} total tests across "
        f"{stats['totalAthletes']} athletes.")
    log("=" * 50)


def merge_cmj(existing, new_data):
    """Replace every athlete's CMJ tests with the freshly-built ones; leave all
    non-CMJ tests (Hop/IMTP/etc.) untouched. Pure + unit-testable."""
    ath = existing.setdefault("athletes", {})
    dropped = 0
    for a in ath.values():
        before = len(a.get("tests", []))
        a["tests"] = [t for t in a.get("tests", []) if t.get("testType") != "CMJ"]
        dropped += before - len(a["tests"])
    added = 0
    for pid, na in new_data["athletes"].items():
        if pid not in ath:
            ath[pid] = na
        else:
            ath[pid]["tests"].extend(na["tests"])
            ath[pid]["tests"].sort(key=lambda t: t.get("date", ""), reverse=True)
            ath[pid]["name"] = na.get("name") or ath[pid].get("name")
            ath[pid]["dateOfBirth"] = na.get("dateOfBirth") or ath[pid].get("dateOfBirth")
            ath[pid]["groups"] = na.get("groups") or ath[pid].get("groups")
        added += len(na["tests"])
    total_tests = sum(len(a["tests"]) for a in ath.values())
    existing["meta"] = {
        "syncDate": datetime.now(timezone.utc).isoformat(),
        "totalAthletes": len(ath),
        "totalTests": total_tests,
        "totalTrials": new_data["meta"]["totalTrials"],
    }
    return existing, {"dropped": dropped, "added": added,
                      "totalTests": total_tests, "totalAthletes": len(ath)}


def merge_ppu(existing, new_data):
    """Replace every athlete's PPU tests with the freshly-built ones; leave all
    other test types untouched. Mirrors merge_cmj. Pure + unit-testable."""
    ath = existing.setdefault("athletes", {})
    dropped = 0
    for a in ath.values():
        before = len(a.get("tests", []))
        a["tests"] = [t for t in a.get("tests", []) if t.get("testType") != "PPU"]
        dropped += before - len(a["tests"])
    added = 0
    for pid, na in new_data["athletes"].items():
        if pid not in ath:
            ath[pid] = na
        else:
            ath[pid]["tests"].extend(na["tests"])
            ath[pid]["tests"].sort(key=lambda t: t.get("date", ""), reverse=True)
            ath[pid]["name"] = na.get("name") or ath[pid].get("name")
            ath[pid]["dateOfBirth"] = na.get("dateOfBirth") or ath[pid].get("dateOfBirth")
            ath[pid]["groups"] = na.get("groups") or ath[pid].get("groups")
        added += len(na["tests"])
    total_tests = sum(len(a["tests"]) for a in ath.values())
    existing["meta"] = {
        "syncDate": datetime.now(timezone.utc).isoformat(),
        "totalAthletes": len(ath),
        "totalTests": total_tests,
        "totalTrials": new_data["meta"]["totalTrials"],
    }
    return existing, {"dropped": dropped, "added": added,
                      "totalTests": total_tests, "totalAthletes": len(ath)}


def count_legacy_ppu(existing):
    """PPU tests ingested before the 2026-07-28 metric mapping (ffdf113) lack
    flightTime/contractionTime/ppuRsi. Date-bounded so a future test that
    genuinely lacks a metric can never trigger a refetch loop."""
    stale = 0
    for a in existing.get("athletes", {}).values():
        for t in a.get("tests", []):
            if (t.get("testType") == "PPU"
                    and (t.get("date") or "")[:10] < "2026-07-28"
                    and t.get("trials")
                    and not any("flightTime" in (tr.get("metrics") or {})
                                for tr in t["trials"])):
                stale += 1
    return stale


def heal_legacy_ppu(token, profiles):
    """Self-healing PPU backfill: when legacy PPU tests are missing the new
    metrics, re-pull ONLY the PPU tests (a handful of API calls) and merge
    them in. Runs on every sync; a no-op once the store has converged."""
    if not os.path.exists(OUTPUT_FILE):
        return
    with _open_store("r") as f:
        existing = json.load(f)
    stale = count_legacy_ppu(existing)
    if not stale:
        return
    log(f"PPU self-heal: {stale} legacy PPU test(s) missing new metrics; re-pulling all PPU tests...")
    all_tests = fetch_tests(token, "2020-01-01T00:00:00Z")
    ppu = [t for t in all_tests if t.get("testType") == "PPU"]
    if not ppu:
        log("PPU self-heal: no PPU tests returned; skipping rather than wiping PPU data.")
        return
    trials_by_test = fetch_all_trials_parallel(token, ppu)
    new_data = build_portal_data(profiles, ppu, trials_by_test)
    with _open_store("r") as f:
        existing = json.load(f)
    existing, stats = merge_ppu(existing, new_data)
    with _open_store("w") as f:
        json.dump(existing, f, separators=(',', ':'), default=str)
    log(f"PPU self-heal complete: replaced {stats['dropped']} legacy with "
        f"{stats['added']} fresh PPU tests.")


def refresh_hop():
    """Re-fetch + re-extract ONLY HJ (hop) tests and merge into the portal JSON,
    leaving CMJ / IMTP / everything else untouched. Used to backfill the
    whole-set-mean hop fields (hopSetMean*) that match VALD Hub, without a full
    16k-test re-pull. Hop metrics only live on HJ tests — minimal correct scope."""
    log("=" * 50)
    log("HOP-only refresh (re-pull trials for HJ tests)")
    log("=" * 50)
    if not os.path.exists(OUTPUT_FILE):
        log(f"ERROR: {OUTPUT_FILE} missing — nothing to merge into.")
        sys.exit(1)
    token = authenticate()
    profiles = fetch_profiles(token)
    groups = fetch_groups(token)
    attach_groups_to_profiles(token, profiles, groups)

    all_tests = fetch_tests(token, "2020-01-01T00:00:00Z")
    hj = [t for t in all_tests if t.get("testType") == "HJ"]
    log(f"HJ tests: {len(hj)} of {len(all_tests)} total")
    if not hj:
        log("No HJ tests returned — aborting rather than wiping Hop data.")
        sys.exit(1)

    trials_by_test = fetch_all_trials_parallel(token, hj)
    log(f"Fetched trials for {len(trials_by_test)} HJ tests.")
    new_data = build_portal_data(profiles, hj, trials_by_test)  # HJ-only athletes

    with _open_store("r") as f:
        existing = json.load(f)
    existing, stats = merge_hop(existing, new_data)
    with _open_store("w") as f:
        json.dump(existing, f, separators=(',', ':'), default=str)
    log("=" * 50)
    log(f"HOP REFRESH COMPLETE — dropped {stats['dropped']} old HJ tests, added "
        f"{stats['added']} fresh; {stats['totalTests']} total tests across "
        f"{stats['totalAthletes']} athletes.")
    log("=" * 50)


def merge_hop(existing, new_data):
    """Replace every athlete's HJ tests with the freshly-built ones; leave all
    non-HJ tests (CMJ/IMTP/etc.) untouched. Mirrors merge_cmj."""
    ath = existing.setdefault("athletes", {})
    dropped = 0
    for a in ath.values():
        before = len(a.get("tests", []))
        a["tests"] = [t for t in a.get("tests", []) if t.get("testType") != "HJ"]
        dropped += before - len(a["tests"])
    added = 0
    for pid, na in new_data["athletes"].items():
        if pid not in ath:
            ath[pid] = na
        else:
            ath[pid]["tests"].extend(na["tests"])
            ath[pid]["tests"].sort(key=lambda t: t.get("date", ""), reverse=True)
            ath[pid]["name"] = na.get("name") or ath[pid].get("name")
            ath[pid]["dateOfBirth"] = na.get("dateOfBirth") or ath[pid].get("dateOfBirth")
            ath[pid]["groups"] = na.get("groups") or ath[pid].get("groups")
        added += len(na["tests"])
    total_tests = sum(len(a["tests"]) for a in ath.values())
    existing["meta"] = {
        "syncDate": datetime.now(timezone.utc).isoformat(),
        "totalAthletes": len(ath),
        "totalTests": total_tests,
        "totalTrials": new_data["meta"]["totalTrials"],
    }
    return existing, {"dropped": dropped, "added": added,
                      "totalTests": total_tests, "totalAthletes": len(ath)}


def process_trial(trial, test_type=""):
    """Extract the named portal metrics (CMJ + Hop + PPU) from a trial.
    L/R limbs get Left/Right suffixes."""
    metrics = {}

    for result in trial.get("results", []):
        # Get result ID from either top level or nested definition
        result_id = result.get("resultId")
        if result_id is None:
            result_id = result.get("definition", {}).get("id")

        is_ppu_metric = test_type == "PPU" and result_id in PPU_METRIC_IDS
        if result_id not in PORTAL_METRIC_IDS and not is_ppu_metric:
            continue

        value = result.get("value")
        limb = result.get("limb", "Trial")
        meta = PPU_METRICS[result_id] if is_ppu_metric else PORTAL_METRICS[result_id]
        # Sweep metrics are screened at trial level only; skipping the
        # Left/Right/Asym variants keeps the portal JSON ~30 MB smaller
        # (GitHub rejects blobs over 100 MB — bitten 2026-08-02).
        if meta.get("trialOnly") and limb != "Trial":
            continue
        # Guard against any "Dominant" limb row from VALD: side labels are
        # never stored (see the asymmetry block below, 2026-10-17).
        if limb == "Dominant":
            continue
        scale = meta.get("scale", 1)
        if is_ppu_metric:
            value = _ppu_norm(meta["key"], value)
        display_value = round(value * scale, 2) if value is not None else None

        key = meta["key"]
        if limb == "Left":
            key = f"{meta['key']}Left"
        elif limb == "Right":
            key = f"{meta['key']}Right"
        elif limb == "Asym":
            # Keep the asymmetry entry OUT of the bare key: VALD emits up to
            # four limb rows per result (Trial/Left/Right/Asym) and Asym comes
            # last, so it silently overwrote the Trial value for any metric
            # with limb splits. Caught 2026-07-23: Concentric Impulse-100ms
            # showed 11.4 N·s (the asym %) instead of 241.0 (the Hub value).
            key = f"{meta['key']}Asym"
        elif limb not in (None, "Trial"):
            # Same overwrite class, generalized (2026-07-28): any limb label we
            # don't recognize gets suffixed so it can never clobber the Trial
            # total. Bare key stays reserved for Trial/None rows only.
            key = f"{meta['key']}{limb}"

        metrics[key] = display_value

    # RPM-computed PPU reactive ratio: VALD defines no RSI metric for the PPU
    # test type (confirmed in Hub, 2026-07-28), so we derive flight/contraction
    # ourselves. Label as RPM-computed anywhere athlete-facing.
    if test_type == "PPU":
        ft, ct = metrics.get("flightTime"), metrics.get("contractionTime")
        if ft and ct:
            metrics["ppuRsi"] = round(ft / ct, 3)

    # Whole-set hop means: average every hop in this set (matches VALD Hub).
    # Unlike the best-N means above, this includes the athlete's weaker hops.
    perhop = {k: [] for k in HOP_REPEAT_IDS}
    for result in trial.get("results", []):
        rid = result.get("resultId")
        if rid is None:
            rid = result.get("definition", {}).get("id")
        if result.get("limb") not in (None, "Trial"):
            continue  # per-hop L/R splits — the "Trial" value is the L+R total
        v = result.get("value")
        if v is None:
            continue
        for k, want in HOP_REPEAT_IDS.items():
            if rid == want:
                perhop[k].append(v)
    if perhop["rsi"]:
        _mean = lambda xs: sum(xs) / len(xs)
        metrics["hopSetHops"] = len(perhop["rsi"])
        metrics["hopSetMeanRsi"] = round(_mean(perhop["rsi"]), 2)
        if perhop["ct"]:
            metrics["hopSetMeanCt"] = round(_mean(perhop["ct"]) * 1000, 2)  # s → ms
        if perhop["ft"]:
            metrics["hopSetMeanFt"] = round(_mean(perhop["ft"]) * 1000, 2)  # s → ms
        if perhop["pf"]:
            metrics["hopSetMeanPeakForce"] = round(_mean(perhop["pf"]), 2)   # N (L+R)

    # Calculate asymmetry percentages for L/R metrics
    for base_key in ["concentricImpulse", "eccBrakingImpulse", "concPeakForce",
                     "forceAtZeroV", "p1ConcImpulse", "p2ConcImpulse"]:
        left = metrics.get(f"{base_key}Left")
        right = metrics.get(f"{base_key}Right")
        if left is not None and right is not None and (left + right) > 0:
            asym_pct = round(abs(right - left) / max(left, right) * 100, 1)
            metrics[f"{base_key}Asym"] = asym_pct
            # No f"{base_key}Dominant" side label (dropped 2026-10-17): it is
            # derivable from Left/Right, generate_portal_data recomputes it,
            # and 378k of them cost 10.5 MB against the 100 MiB blob limit.

    return metrics


def build_portal_data(profiles, tests, trials_by_test):
    athletes = defaultdict(lambda: {"name": "", "dateOfBirth": None, "groups": [], "tests": []})
    total_trials = 0

    for test in tests:
        pid = test["profileId"]
        tid = test["testId"]
        profile = profiles.get(pid, {})
        ath = athletes[pid]
        ath["name"] = profile_name(profile)
        ath["dateOfBirth"] = profile.get("dateOfBirth")
        ath["groups"] = profile.get("groups", [])

        raw_trials = trials_by_test.get(tid, [])
        trials = []
        for t in raw_trials:
            metrics = process_trial(t, test_type=test.get("testType", ""))
            if metrics:  # only keep trials that have at least one portal metric
                trials.append({
                    "limb": t.get("limb", ""),
                    "metrics": metrics,
                })
                total_trials += 1

        if trials:
            ath["tests"].append({
                "testType": test.get("testType", ""),
                "date": test.get("recordedDateUtc", ""),
                "weight": test.get("weight"),
                "trials": trials,
            })

    # Sort each athlete's tests by date (newest first)
    for ath in athletes.values():
        ath["tests"].sort(key=lambda t: t["date"], reverse=True)

    return {
        "meta": {
            "syncDate": datetime.now(timezone.utc).isoformat(),
            "totalAthletes": len(athletes),
            "totalTests": len(tests),
            "totalTrials": total_trials,
        },
        "athletes": dict(athletes),
    }


def load_sync_state():
    try:
        with open(STATE_FILE) as f:
            return json.load(f).get("lastModifiedUtc", "2020-01-01T00:00:00Z")
    except (FileNotFoundError, json.JSONDecodeError):
        return "2020-01-01T00:00:00Z"


def save_sync_state(last_modified):
    with open(STATE_FILE, "w") as f:
        json.dump({"lastModifiedUtc": last_modified,
                    "lastSyncDate": datetime.now(timezone.utc).isoformat()}, f, indent=2)


def refresh_groups_only(profiles):
    """Carry VALD group/name edits into the store when NO new tests exist.

    Why this exists: the main sync returns early on "No new tests", and the
    group-refresh block lives downstream of that return inside the merge path.
    So before 2026-09-21 a VALD group change only reached the portal if the
    athlete happened to test in the same window -- Alannah Behler was added to
    High School on 2026-09-21 and stayed "Female Athletes only" in the portal
    through five consecutive syncs because she had not tested since 9/16.

    Deliberately narrow: touches only `groups` and `name` on athletes ALREADY
    in the store, never tests, never meta counts, and never removes a profile
    (a merged-away profileId must stay put -- see the Jose Pino dedupe). Writes
    only when something actually changed, so a quiet sync stays a no-op instead
    of churning a 2.4 MB commit every six hours.
    """
    if not os.path.exists(OUTPUT_FILE):
        return
    try:
        with _open_store("r") as f:
            data = json.load(f)
    except (json.JSONDecodeError, KeyError, OSError) as e:
        log(f"Group-only refresh skipped (could not read store: {e}).")
        return
    athletes = data.get("athletes", {})
    changed = []
    for pid, profile in profiles.items():
        ath = athletes.get(pid)
        if not ath:
            continue  # profile has no tests in the store; nothing to attach to
        new_groups = profile.get("groups", [])
        if new_groups and new_groups != ath.get("groups"):
            changed.append(f"{ath.get('name')}: {ath.get('groups')} -> {new_groups}")
            ath["groups"] = new_groups
        new_name = profile_name(profile)
        if new_name and new_name != ath.get("name"):
            changed.append(f"rename {ath.get('name')} -> {new_name}")
            ath["name"] = new_name
    if not changed:
        log("No new tests, no group/name changes. Done.")
        return
    data.setdefault("meta", {})["syncDate"] = datetime.now(timezone.utc).isoformat()
    with _open_store("w") as f:
        json.dump(data, f, separators=(',', ':'), default=str)
    log(f"No new tests, but {len(changed)} group/name change(s) written:")
    for c in changed:
        log(f"  {c}")


RECONCILE_REPORT = "reconcile_report.json"
# A real cleanup removes a handful of tests. Pruning more than this means the
# match is broken (date format drift, a truncated VALD page), not that half the
# facility's history was deleted -- so refuse and report instead.
RECONCILE_MAX_FRAC = 0.03
RECONCILE_MAX_ABS = 300
RECONCILE_MAX_TYPE_FRAC = 0.10   # abort if any one test type would lose >10%
# Apply is DISABLED until the 2026-09-27 squat-jump mismatch is understood:
# SJ/SLJ/DJ tests the store holds are not matching VALD's current list, so
# an apply would delete real data. Flip only after diagnosing that.
RECONCILE_APPLY_ENABLED = False


def _rkey(pid, date, test_type):
    # Whole-second precision: VALD drops trailing zeros from fractional seconds,
    # so the same test is stored as .92786Z in one sync and .927860Z in another.
    # A collision here can only KEEP a stale test, never drop a live one.
    return (pid, (date or "")[:19], test_type or "")


def reconcile(apply=False):
    """Remove tests deleted in VALD that the additive sync never drops.

    The incremental sync only ever appends, so a session deleted at source --
    e.g. Sebastian Ingram's 2026-08-28 CMJ, a 196-lb weigh-in against his usual
    207-212 that inflated jump height to 14.2 in -- stays in the portal forever.
    This lists VALD's CURRENT tests (metadata only, no per-test trial fetch, so
    it is cheap) and diffs the store against it.

    Dry run by default: writes reconcile_report.json and changes nothing. Only
    `--reconcile-apply` removes anything, and it refuses when the removal count
    looks like a matching bug rather than real deletions.
    """
    log("=" * 50)
    log(f"RECONCILE ({'APPLY' if apply else 'DRY RUN'}): store vs VALD current test list")
    log("=" * 50)
    if not os.path.exists(OUTPUT_FILE):
        log(f"ERROR: {OUTPUT_FILE} missing -- nothing to reconcile.")
        sys.exit(1)
    token = authenticate()
    vald = fetch_tests(token, "2020-01-01T00:00:00Z")
    if not vald:
        log("ABORT: VALD returned zero tests; never reconcile against an empty list.")
        sys.exit(1)
    live = {_rkey(t.get("profileId"), t.get("recordedDateUtc"), t.get("testType")) for t in vald}

    with _open_store("r") as f:
        data = json.load(f)
    athletes = data.get("athletes", {})
    total = sum(len(a.get("tests", [])) for a in athletes.values())
    stale = []
    for pid, ath in athletes.items():
        for t in ath.get("tests", []):
            if _rkey(pid, t.get("date"), t.get("testType")) in live:
                continue
            ms = [x.get("metrics", {}) for x in t.get("trials", [])]
            jh = max((m.get("jumpHeight") or 0) for m in ms) if ms else None
            stale.append({"athlete": ath.get("name"), "profileId": pid,
                          "date": t.get("date"), "testType": t.get("testType"),
                          "weightKg": t.get("weight"), "bestJumpHeight": jh,
                          "trials": len(t.get("trials", []))})
    stale.sort(key=lambda r: (r["athlete"] or "", r["date"] or ""))

    cap = min(RECONCILE_MAX_ABS, max(1, int(total * RECONCILE_MAX_FRAC)))
    # Per-type guard. The global cap alone missed the 2026-09-27 failure: 181 of
    # 209 squat jumps (87 percent) were flagged, but 223 total stayed under 300.
    # Real deletions are scattered; losing a large share of ONE test type is the
    # signature of a matching failure for that type.
    from collections import Counter as _C
    type_total = _C(t.get("testType") for a in athletes.values() for t in a.get("tests", []))
    type_stale = _C(r["testType"] for r in stale)
    wiped = {tp: f"{n}/{type_total[tp]}" for tp, n in type_stale.items()
             if type_total[tp] >= 10 and n / type_total[tp] > RECONCILE_MAX_TYPE_FRAC}
    aborted = len(stale) > cap or bool(wiped)
    report = {
        "generated": datetime.now(timezone.utc).isoformat(),
        "mode": "apply" if apply else "dry-run",
        "valdTests": len(vald), "storeTests": total,
        "staleCount": len(stale), "cap": cap,
        "aborted": aborted, "typeWipes": wiped,
        "applied": bool(apply and not aborted and RECONCILE_APPLY_ENABLED),
        "stale": stale,
    }
    with open(RECONCILE_REPORT, "w") as f:
        json.dump(report, f, indent=1, default=str)
    log(f"VALD lists {len(vald)} tests; store holds {total}; {len(stale)} not in VALD (cap {cap}).")
    for r in stale[:50]:
        log(f"  {r['athlete']} {str(r['date'])[:10]} {r['testType']} wt={r['weightKg']} jh={r['bestJumpHeight']}")
    if wiped:
        log(f"ABORT: per-type wipe {wiped} looks like a matching failure, not deletions.")
    if aborted:
        # Return 0 (not exit 1) so the workflow still commits the report and a
        # human can see why; the store itself is untouched.
        log(f"ABORT: {len(stale)} > cap {cap}. Looks like a matching bug, not real "
            "deletions. Store NOT modified; read reconcile_report.json.")
        return
    if not apply:
        log("DRY RUN complete. Store NOT modified.")
        return
    if not RECONCILE_APPLY_ENABLED:
        log("REFUSED: reconcile apply is disabled (RECONCILE_APPLY_ENABLED=False) "
            "pending the squat-jump matching fix. Store NOT modified.")
        return
    drop = {_rkey(r["profileId"], r["date"], r["testType"]) for r in stale}
    for pid, ath in athletes.items():
        ath["tests"] = [t for t in ath.get("tests", [])
                        if _rkey(pid, t.get("date"), t.get("testType")) not in drop]
    meta = data.setdefault("meta", {})
    meta["totalTests"] = sum(len(a.get("tests", [])) for a in athletes.values())
    meta["syncDate"] = datetime.now(timezone.utc).isoformat()
    with _open_store("w") as f:
        json.dump(data, f, separators=(',', ':'), default=str)
    log(f"APPLIED: removed {len(stale)} tests; store now {meta['totalTests']}.")


def main():
    if "--reconcile-apply" in sys.argv:
        return reconcile(apply=True)
    if "--reconcile" in sys.argv:
        return reconcile(apply=False)
    if "--sweep-cmj" in sys.argv:
        return sweep_cmj()
    if "--refresh-cmj" in sys.argv:
        return refresh_cmj()
    if "--refresh-hop" in sys.argv:
        return refresh_hop()
    full_sync = "--full" in sys.argv
    log("=" * 50)
    log("VALD ForceDecks → RPM Portal Sync")
    log("=" * 50)
    token = authenticate()
    profiles = fetch_profiles(token)
    groups = fetch_groups(token)
    attach_groups_to_profiles(token, profiles, groups)
    # Runs before the no-new-tests early return so convergence never waits on
    # unrelated test activity. Failure here must never sink the main sync.
    try:
        heal_legacy_ppu(token, profiles)
    except Exception as ex:
        log(f"PPU self-heal skipped ({ex}); will retry next sync.")
    modified_from = "2020-01-01T00:00:00Z" if full_sync else load_sync_state()
    if full_sync:
        log("Full sync requested.")
    else:
        log(f"Incremental sync from {modified_from[:10]}")
    tests = fetch_tests(token, modified_from)
    if not tests:
        # Group/name edits in VALD must still land even with zero test activity.
        refresh_groups_only(profiles)
        return
    # Load existing portal data to skip already-processed tests
    existing_test_ids = set()
    if os.path.exists(OUTPUT_FILE):
        try:
            with _open_store("r") as f:
                existing = json.load(f)
            for ath in existing.get("athletes", {}).values():
                for t in ath.get("tests", []):
                    for tr in t.get("trials", []):
                        existing_test_ids.add(t.get("date", ""))
        except Exception:
            pass

    # Only fetch trials for tests we haven't processed yet
    tests_needing_trials = [t for t in tests if t.get("testId") not in existing_test_ids]
    log(f"Fetching trials for {len(tests_needing_trials)} new tests (skipping {len(tests) - len(tests_needing_trials)} cached)...")
    trials_by_test = {}

    # For existing tests, try to reuse trial data from portal JSON
    if os.path.exists(OUTPUT_FILE):
        try:
            with _open_store("r") as f:
                existing = json.load(f)
            for ath in existing.get("athletes", {}).values():
                for t in ath.get("tests", []):
                    # Store existing trial data keyed by date+type as a fallback
                    pass
        except Exception:
            pass

    for i, test in enumerate(tests_needing_trials):
        trials = fetch_trials_for_test(token, test["testId"])
        trials_by_test[test["testId"]] = trials if isinstance(trials, list) else []
        if (i + 1) % 50 == 0:
            log(f"  Progress: {i + 1}/{len(tests_needing_trials)} tests")
    log(f"All {len(tests_needing_trials)} new tests processed.")

    # For tests we didn't fetch trials for, add empty trials
    for test in tests:
        if test["testId"] not in trials_by_test:
            trials_by_test[test["testId"]] = []
    log("Building portal data (8 metrics only)...")
    new_portal_data = build_portal_data(profiles, tests, trials_by_test)

    # Merge with existing data on incremental syncs
    if not full_sync and os.path.exists(OUTPUT_FILE):
        try:
            with _open_store("r") as f:
                existing = json.load(f)
            existing_athletes = existing.get("athletes", {})
            new_athletes = new_portal_data.get("athletes", {})
            log(f"Merging {len(new_athletes)} updated athletes into {len(existing_athletes)} existing...")
            for pid, ath in new_athletes.items():
                if pid in existing_athletes:
                    # Merge new tests into existing athlete
                    existing_dates = {t["date"] for t in existing_athletes[pid]["tests"]}
                    for t in ath["tests"]:
                        if t["date"] not in existing_dates:
                            existing_athletes[pid]["tests"].append(t)
                    existing_athletes[pid]["tests"].sort(key=lambda t: t["date"], reverse=True)
                    # Update name/DOB/groups in case they changed
                    existing_athletes[pid]["name"] = ath["name"]
                    existing_athletes[pid]["dateOfBirth"] = ath["dateOfBirth"]
                    existing_athletes[pid]["groups"] = ath["groups"]
                else:
                    existing_athletes[pid] = ath
            # Refresh groups for athletes who had no new tests this sync
            # (catches group changes in VALD even without test activity)
            for pid, profile in profiles.items():
                if pid in existing_athletes and pid not in new_athletes:
                    existing_athletes[pid]["groups"] = profile.get("groups", [])
                    existing_athletes[pid]["name"] = profile_name(profile) or existing_athletes[pid]["name"]
            total_tests = sum(len(a["tests"]) for a in existing_athletes.values())
            portal_data = {
                "meta": {
                    "syncDate": new_portal_data["meta"]["syncDate"],
                    "totalAthletes": len(existing_athletes),
                    "totalTests": total_tests,
                    "totalTrials": new_portal_data["meta"]["totalTrials"],
                },
                "athletes": existing_athletes,
            }
            log(f"Merged: {len(existing_athletes)} athletes, {total_tests} tests")
        except (json.JSONDecodeError, KeyError) as e:
            log(f"WARNING: Could not merge with existing data ({e}), using new data only")
            portal_data = new_portal_data
    else:
        portal_data = new_portal_data

    with _open_store("w") as f:
        json.dump(portal_data, f, separators=(',', ':'), default=str)
    file_size_mb = os.path.getsize(OUTPUT_FILE) / (1024 * 1024)
    log(f"Output: {OUTPUT_FILE} ({file_size_mb:.1f} MB)")
    if tests:
        save_sync_state(max(t.get("modifiedDateUtc", "") for t in tests))
    m = portal_data["meta"]
    log("=" * 50)
    log("SYNC COMPLETE!")
    log(f"  Athletes: {m['totalAthletes']}")
    log(f"  Tests:    {m['totalTests']}")
    log(f"  Trials:   {m['totalTrials']}")
    log(f"  Output:   {OUTPUT_FILE} ({file_size_mb:.1f} MB)")
    log("=" * 50)


if __name__ == "__main__":
    main()

# sync trigger 2026-07-15 — pull Sam Unger 5th session

# sync trigger 2026-07-15 15:45 — pull Pete Hansen / Cade Winquest CMJ

# sync trigger 2026-07-30 — pull new PPU + trunk rotation tests

# sync trigger 2026-07-30 pm — pull new VALD Hub data

# refresh-hop reproduce trigger 2026-08-02

# hop re-pull after source-verified deletions 2026-08-02

# slim cmj re-pull (drop stored limb variants) 2026-08-02

# hop re-pull after round-2 source deletions 2026-08-02

# cmj re-pull after rep-level Hub deletions (integrity sweep) 2026-08-02

# hop re-pull, round-3 isolated reps deleted 2026-08-02

# cmj re-pull, round-3 first-rep artifacts deleted 2026-08-02

# cmj re-pull, round-4 base-wide rep deletions 2026-08-11

# sync trigger 2026-08-18 — pull today's eval CMJs (Schroeder, Tineo, Corkery)

# sync trigger 2026-08-24 — pull Leland Daniels-Weeks eval CMJ if tested
