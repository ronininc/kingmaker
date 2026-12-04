#!/usr/bin/env python3
"""EVERY STOCK FORECAST CAME OUT "DOWN" — AND SURE OF IT.

Production, 2026-10-01: 42 Kronos forecasts in 7 batches. Every NVDA, AAPL and TSLA
row said "down" (NVDA −6.7…−9.8% "24h" at 0.84–1.00 confidence); crypto sat near flat.
Not market signal. Two defects in the relay, both measurable on fixed candles:

1. Candles were counted as hours. LOOKBACK=400 and PRED_LEN=24 are 400h and 24h of
   crypto (24 candles a day) but 57 sessions and 3.4 sessions of a stock (7 a day),
   still labelled "24h". Kronos pulls its forecast toward the mean of the window it
   is shown (real model: mirror the NVDA series → the sign flips; cut the window
   400 → 120 candles → −8% becomes −0.3%), so a stock that rallied over those 12
   weeks is forecast back down to its 12-week mean.
2. The "confidence" was |move| / (high−low range of the predicted path). Kronos
   averages its samples before returning, so that path is smooth: a steady drift
   scores ~1.0 however much the samples disagree.

Tier 1 (stdlib, always): the fixed candles, windows, calendar and confidence, plus the
whole forecast run end to end through a stand-in model that has Kronos's one relevant
behaviour (it reverts to the window mean).
Tier 2 (pandas importable): the same, through the relay's real forecast_one glue and the
pre-fix forecast_one verbatim.
Tier 3 (--real, needs torch + Kronos on PYTHONPATH + cached weights): the real model on
the same fixed candles.
    ~/ronin-osint/.venv-kronos/bin/python tests/kronos-relay/run.py --real
"""

import json
import math
import os
import random
import resource
import subprocess
import sys
import tempfile
import threading
import time as time_mod
from datetime import date, datetime, time, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from statistics import fmean, stdev
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "server" / "kronos-relay"))

import kronos_relay as R  # noqa: E402

NY = ZoneInfo("America/New_York")
PASS = FAIL = 0


def check(name, ok, detail=""):
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"  ok   {name}")
    else:
        FAIL += 1
        print(f"  FAIL {name}  {detail}")


# ---------- fixed candles ----------
def stock_candles(sessions=60, last_day=date(2026, 10, 1), last_bar=time(13, 30), lo=200.0, hi=230.0):
    """NYSE 1h session candles (9:30 … 15:30 ET, Mon–Fri) ending Thursday 2026-10-01 13:30 ET, the audit's
    day, rising lo → hi with a fixed wiggle: the shape of NVDA's Jul–Sep run that every stock row sat on."""
    days, d = [], last_day
    while len(days) < sessions:
        if d.weekday() < 5:
            days.append(d)
        d -= timedelta(days=1)
    stamps = [datetime.combine(day, t, tzinfo=NY) for day in reversed(days) for t in R.SESSION_BARS
              if day != last_day or t <= last_bar]
    n = len(stamps)
    closes = [lo + (hi - lo) * i / (n - 1) + 0.8 * math.sin(i / 3.0) for i in range(n)]
    return stamps, closes


def crypto_candles(n=500, end=datetime(2026, 10, 1, 17, 0)):
    """24/7 1h candles, naive UTC like ccxt, flat around 84,000."""
    stamps = [end - timedelta(hours=n - 1 - i) for i in range(n)]
    return stamps, [84000.0 + 600.0 * math.sin(i / 9.0) for i in range(n)]


def mirror(closes):
    m = fmean(closes)
    return [2 * m - c for c in closes]


# ---------- stand-in for Kronos ----------
def reverting_paths(context, n_bars, samples, seed=7, pull=0.08, vol=0.0035):
    """`samples` close paths that drift toward the mean of `context` (pull per candle) plus hourly noise."""
    mean, rng, paths = fmean(context), random.Random(seed), []
    for _ in range(samples):
        c, path = context[-1], []
        for _ in range(n_bars):
            c += pull * (mean - c) + rng.gauss(0.0, vol * c)
            path.append(c)
        paths.append(path)
    return paths


def legacy_pipeline(closes):
    """The pre-fix relay's arithmetic: last 400 candles in, 24 candles out, samples averaged (as Kronos's
    predict does), confidence = |move| / range of that averaged path (high/low ≈ close ± 0.2%)."""
    ctx = closes[-400:]
    paths = reverting_paths(ctx, 24, 5)
    avg = [fmean(p[i] for p in paths) for i in range(24)]
    now, pred = ctx[-1], avg[-1]
    pct = (pred - now) / now * 100.0
    rng = max(avg) * 1.002 - min(avg) * 0.998
    conf = max(0.0, min(1.0, abs(pred - now) / rng))
    return dict(direction="flat" if abs(pct) < R.FLAT_PCT else ("up" if pct > 0 else "down"),
                pct_move=round(pct, 2), confidence=round(conf, 2))


def fixed_pipeline(stamps, closes, asset_class):
    """forecast_one's steps without pandas: wall-clock window, real candle calendar, sample-spread confidence."""
    fut = R.future_bars(stamps[-1], asset_class)
    start = R.context_start(stamps)
    paths = reverting_paths(closes[start:], len(fut), R.SAMPLES)
    return R.summarize(closes[-1], [p[-1] for p in paths]), start, fut


# ---------- tier 1 ----------
def tier1():
    s_ts, s_px = stock_candles()
    c_ts, c_px = crypto_candles()
    last = s_ts[-1]

    print("the defect: candles counted as hours")
    span = (s_ts[-1] - s_ts[-400]).total_seconds() / 3600
    sessions = len({t.date() for t in s_ts[-400:]})
    check("400 stock candles reached back 57+ sessions (~1,900h), not 400h", sessions >= 57 and span > 1800, f"{sessions} sessions, {span:.0f}h")
    check("400 crypto candles are 400h (crypto was never affected)", (c_ts[-1] - c_ts[-400]) == timedelta(hours=399))
    the_24th = [t for t in (datetime.combine(last.date() + timedelta(days=d), b, tzinfo=NY) for d in range(8)
                            for b in R.SESSION_BARS) if t > last and t.weekday() < 5][23]
    check("the old '24h' stock forecast was the candle 5 days out (Wed 09:30)",
          the_24th == datetime(2026, 10, 7, 9, 30, tzinfo=NY), str(the_24th))

    print("reproduction on the fixed candles (stand-in reverts to the window mean, as Kronos does)")
    old = legacy_pipeline(s_px)
    check("old relay: uptrending stock → 'down' ≥ 4% at ≥ 0.9 confidence (the production signature)",
          old["direction"] == "down" and old["pct_move"] <= -4.0 and old["confidence"] >= 0.9, str(old))
    flipped = legacy_pipeline(mirror(s_px))
    check("same relay on the mirrored series → 'up': mean reversion, not a sign bug",
          flipped["direction"] == "up" and flipped["pct_move"] >= 4.0, str(flipped))
    new, start, fut = fixed_pipeline(s_ts, s_px, "stock")
    check("fixed relay: the pull shrinks to under a quarter of the old move",
          abs(new["pct_move"]) <= abs(old["pct_move"]) / 4, f"old {old['pct_move']} new {new['pct_move']}")
    check("fixed relay: confidence no longer pinned near 1", new["confidence"] < 0.9, str(new))

    print("fix: windows are wall-clock hours")
    check("stock window spans ≤ 400h of wall clock", (last - s_ts[start]).total_seconds() / 3600 <= R.LOOKBACK_H)
    check("stock window still has enough candles for the model", len(s_ts) - start >= R.MIN_CONTEXT, str(len(s_ts) - start))
    c_start = R.context_start(c_ts)
    check("crypto window unchanged: exactly 400 candles", len(c_ts) - c_start == 400, str(len(c_ts) - c_start))
    long_ts = [c_ts[0] - timedelta(hours=h) for h in range(1000, 0, -1)] + c_ts
    check("context never exceeds the model's 512 candles", len(long_ts) - R.context_start(long_ts, lookback_hours=5000) == 512)

    print("fix: the horizon is the candles that print in the next 24h")
    want = [datetime(2026, 10, 1, 14, 30, tzinfo=NY), datetime(2026, 10, 1, 15, 30, tzinfo=NY)] + \
           [datetime(2026, 10, 2, h, 30, tzinfo=NY) for h in range(9, 14)]
    check("Thursday 13:30 → 7 candles, the last Friday 13:30", fut == want, str(fut))
    check("every horizon candle within 24h", all(timedelta(0) < b - last <= timedelta(hours=24) for b in fut))
    fri_close = datetime(2026, 10, 2, 15, 30, tzinfo=NY)
    check("Friday 15:30 → no candle in the next 24h → nothing to forecast", R.future_bars(fri_close, "stock") == [])
    check("Friday 14:30 → just the 15:30 candle", R.future_bars(fri_close - timedelta(hours=1), "stock") == [fri_close])
    check("a naive stock timestamp is read as ET", R.future_bars(datetime(2026, 10, 1, 13, 30), "stock") == want)
    utc = last.astimezone(ZoneInfo("UTC"))
    check("a UTC stock timestamp lands on the same ET candles", R.future_bars(utc, "stock") == want)
    c_fut = R.future_bars(c_ts[-1], "crypto")
    check("crypto horizon unchanged: 24 hourly candles", len(c_fut) == 24 and c_fut[-1] - c_ts[-1] == timedelta(hours=24))

    print("fix: confidence is the samples' agreement")
    f = R.summarize(100.0, [101.0] * 4 + [101.2] * 4)
    check("pct_move is PERCENT, not a fraction", f["pct_move"] == 1.1 and f["direction"] == "up", str(f))
    check("tight agreement → confidence ≥ 0.95", f["confidence"] >= 0.95, str(f))
    d = R.summarize(100.0, [99.0, 98.8, 99.1, 98.9])
    check("lower finals → 'down' with a negative move (sign)", d["direction"] == "down" and d["pct_move"] < 0, str(d))
    straddle = [103.0, 97.0, 103.5, 98.0, 102.0, 98.5, 102.5, 101.0]  # 5 up, 3 down, mean +0.69%
    s = R.summarize(100.0, straddle)
    check("samples split 5 up / 3 down → confidence < 0.35", s["direction"] == "up" and s["confidence"] < 0.35, str(s))
    check("close_pred is the samples' mean close", s["close_pred"] == round(fmean(straddle), 4), str(s))
    check("one sample has no spread → confidence 0", R.summarize(100.0, [105.0])["confidence"] == 0.0)
    try:
        R.summarize(0.0, [1.0, 2.0]); ok = False
    except R.Skip:
        ok = True
    check("no current price → skipped, never a forecast", ok)
    # The old formula on those same straddling samples: average them (as Kronos's predict does) and divide
    # the move by the averaged path's range. Each sample walks 100 → its final close in 24 steps.
    paths = [[100.0 + (c - 100.0) * (i + 1) / 24 for i in range(24)] for c in straddle]
    avg = [fmean(p[i] for p in paths) for i in range(24)]
    old_conf = abs(avg[-1] - 100.0) / (max(avg) * 1.002 - min(avg) * 0.998)
    check("old formula scored those split samples ≥ 0.6 — enough for the desk to open a paper long",
          old_conf >= 0.6, f"old {old_conf:.2f} new {s['confidence']}")


# ---------- residency: the model is not held between passes on a small Mac ----------
GIB = 1024 ** 3


def residency():
    print("residency: per-pass worker on ≤ 8.5 GiB, resident above, KRONOS_RESIDENT overrides")
    check("8 GiB Mac → per-pass (model not resident)", R.resident_wanted({}, 8 * GIB) is False)
    check("16 GiB host → resident", R.resident_wanted({}, 16 * GIB) is True)
    check("unknown RAM → per-pass", R.resident_wanted({}, 0) is False)
    check("KRONOS_RESIDENT=1 keeps it resident on 8 GiB; =0 forces per-pass on 64 GiB",
          R.resident_wanted({"KRONOS_RESIDENT": "1"}, 8 * GIB) is True and R.resident_wanted({"KRONOS_RESIDENT": "0"}, 64 * GIB) is False)

    seen = {}

    def fake(argv, **kw):
        seen.update(argv=argv, **kw)
        return subprocess.CompletedProcess(argv, 3)

    saved = R.TOKEN, {k: os.environ.get(k) for k in ("RONIN_RELAY_TOKEN", "RONIN_TOKEN_KEYCHAIN_SERVICE")}
    R.TOKEN = "tok-123"
    os.environ.update(RONIN_RELAY_TOKEN="tok-123", RONIN_TOKEN_KEYCHAIN_SERVICE="ronin-enrich-runner")
    try:
        code = R.run_pass("requests", [{"symbol": "BTC"}], runner=fake)
    finally:
        R.TOKEN = saved[0]
        for k, v in saved[1].items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
    job = json.loads(seen.get("input") or "{}")
    check("run_pass: this script in --worker mode, the job (token + requests) on stdin",
          seen["argv"][-3:] == [os.path.abspath(R.__file__), "--worker", "requests"]
          and job == {"token": "tok-123", "requests": [{"symbol": "BTC"}]}, str(seen.get("argv")))
    check("run_pass: token never in argv or the worker's env, no second Keychain lookup",
          "tok-123" not in " ".join(seen["argv"]) and "RONIN_RELAY_TOKEN" not in seen["env"]
          and "RONIN_TOKEN_KEYCHAIN_SERVICE" not in seen["env"])
    check("run_pass: bounded (timeout) and returns the worker's exit code", seen.get("timeout") == R.WORKER_TIMEOUT and code == 3)

    def hung(argv, **kw):
        raise subprocess.TimeoutExpired(argv, kw.get("timeout"))
    check("run_pass: a worker past WORKER_TIMEOUT is reported, never hangs the poll loop", R.run_pass("watchlist", runner=hung) is None)

    relay_dir = str(Path(R.__file__).parent)
    probe = subprocess.run([sys.executable, "-c", "import sys; sys.path.insert(0, sys.argv[1]); import kronos_relay; "
                            "print(sorted(m for m in ('torch', 'pandas', 'ccxt', 'numpy') if m in sys.modules))", relay_dir],
                           capture_output=True, text=True, timeout=60)
    check("the poll loop's process never imports torch / pandas / ccxt / numpy", probe.stdout.strip() == "[]", probe.stdout + probe.stderr)

    with tempfile.TemporaryDirectory() as cwd:
        env_keep = {k: os.environ.get(k) for k in ("PYTHONPATH", "RONIN_BASE")}
        os.environ.update(PYTHONPATH="", RONIN_BASE="http://127.0.0.1:9")
        try:
            run = lambda argv, **kw: subprocess.run(argv, cwd=cwd, capture_output=True, **kw)  # noqa: E731
            empty = R.run_pass("requests", [], runner=run)
            outs = []
            broken = R.run_pass("watchlist", runner=lambda argv, **kw: outs.append(run(argv, **kw)) or outs[-1])
        finally:
            for k, v in env_keep.items():
                os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
    check("real worker, nothing requested → exits 0 without loading the model", empty == 0)
    check("real worker that cannot load Kronos → its exit code reaches the poll loop",
          broken == 1 and "Kronos not importable" in (outs[0].stdout if outs else ""), str(outs[0].stdout[-300:] if outs else ""))


def per_pass_real():
    """One real per-pass forecast (real model, real public candles) pushed to a local stub CRM; the parent stays
    free of torch while the worker's peak RSS is the cost that now leaves memory after every pass."""
    print("tier 3: one real per-pass forecast through a worker, pushed to a local stub CRM")
    pushed = []

    class Stub(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers.get("content-length") or 0))
            if self.path == "/api/market/forecasts":
                pushed.append((self.headers.get("authorization"), json.loads(body)))
            self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers()
            self.wfile.write(b'{"ok": true}')

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    keep = os.environ.get("RONIN_BASE"), R.TOKEN
    os.environ["RONIN_BASE"] = f"http://127.0.0.1:{srv.server_address[1]}"
    R.TOKEN = "stub-token"
    try:
        t0 = time_mod.monotonic()
        code = R.run_pass("requests", [{"symbol": "BTC", "asset_class": "crypto"}])
        took = time_mod.monotonic() - t0
    finally:
        srv.shutdown()
        R.TOKEN = keep[1]
        os.environ.pop("RONIN_BASE", None) if keep[0] is None else os.environ.__setitem__("RONIN_BASE", keep[0])
    unit = 1 if sys.platform == "darwin" else 1024  # ru_maxrss: bytes on macOS, KiB on Linux
    worker_mb = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss * unit / 2 ** 20
    parent_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * unit / 2 ** 20
    print(f"   worker peak RSS {worker_mb:.0f} MB (returned when it exits) · parent peak RSS {parent_mb:.0f} MB · pass {took:.1f}s")
    fc = pushed[0][1]["forecasts"] if pushed else []
    check("real per-pass worker: forecast pushed with the stdin token, worker exited 0",
          code == 0 and pushed and pushed[0][0] == "Bearer stub-token" and fc and fc[0]["symbol"] == "BTC", str(pushed)[:300])
    check("parent never loaded torch for that pass", "torch" not in sys.modules)


# ---------- tier 2 ----------
def legacy_forecast_one(predictor, df, LOOKBACK=400, PRED_LEN=24, SAMPLES=5, FLAT_PCT=0.5):
    """The relay's forecast_one before this fix, verbatim (constants inlined)."""
    import pandas as pd
    hist = df.tail(LOOKBACK)
    x = hist[["open", "high", "low", "close", "volume"]].reset_index(drop=True)
    x_ts = hist["timestamps"].reset_index(drop=True)
    last = pd.to_datetime(x_ts.iloc[-1])
    y_ts = pd.Series([last + pd.Timedelta(hours=i + 1) for i in range(PRED_LEN)])
    preds = predictor.predict(df=x, x_timestamp=x_ts, y_timestamp=y_ts,
                              pred_len=PRED_LEN, T=1.0, top_p=0.9, sample_count=SAMPLES, verbose=False)
    close_now = float(x["close"].iloc[-1])
    close_pred = float(preds["close"].iloc[-1])
    pct = (close_pred - close_now) / close_now * 100.0 if close_now else 0.0
    rng = float(preds["high"].max() - preds["low"].min())
    conf = max(0.0, min(1.0, abs(close_pred - close_now) / rng)) if rng else 0.5
    direction = "flat" if abs(pct) < FLAT_PCT else ("up" if pct > 0 else "down")
    return dict(direction=direction, pct_move=round(pct, 2), confidence=round(conf, 2),
                close_now=round(close_now, 4), close_pred=round(close_pred, 4))


def frame(stamps, closes):
    import pandas as pd
    return pd.DataFrame({"timestamps": pd.DatetimeIndex(stamps), "open": closes, "high": [c * 1.002 for c in closes],
                         "low": [c * 0.998 for c in closes], "close": closes, "volume": [1e6] * len(closes)})


class RevertingPredictor:
    """KronosPredictor's two entry points over the stand-in. predict() averages its samples like the real one."""

    def __init__(self):
        self.calls = []

    def _paths(self, x, pred_len, n, seed):
        return reverting_paths(list(x["close"]), pred_len, n, seed=seed)

    def _frame(self, path, y_ts):
        import pandas as pd
        return pd.DataFrame({"open": path, "high": [c * 1.002 for c in path], "low": [c * 0.998 for c in path],
                             "close": path}, index=y_ts)

    def predict(self, df, x_timestamp, y_timestamp, pred_len, sample_count=1, **_):
        paths = self._paths(df, pred_len, sample_count, 7)
        return self._frame([fmean(p[i] for p in paths) for i in range(pred_len)], y_timestamp)

    def predict_batch(self, df_list, x_timestamp_list, y_timestamp_list, pred_len, sample_count=1, **_):
        self.calls.append(dict(n=len(df_list), ctx=len(df_list[0]), pred_len=pred_len, y=list(y_timestamp_list[0]),
                               x0=x_timestamp_list[0].iloc[0], sample_count=sample_count))
        paths = reverting_paths(list(df_list[0]["close"]), pred_len, len(df_list), seed=7)
        return [self._frame(p, y_timestamp_list[0]) for p in paths]


def tier2():
    try:
        import pandas  # noqa: F401
    except ImportError:
        print("tier 2 SKIP — pandas not importable (run under the relay's venv to include it)")
        return
    print("tier 2: the relay's forecast_one glue, and the pre-fix forecast_one verbatim")
    s_ts, s_px = stock_candles()
    df = frame(s_ts, s_px)
    P = RevertingPredictor()
    old = legacy_forecast_one(P, df)
    check("verbatim old forecast_one: 'down' ≥ 4% at ≥ 0.9 on the fixed stock candles",
          old["direction"] == "down" and old["pct_move"] <= -4.0 and old["confidence"] >= 0.9, str(old))
    new = R.forecast_one(P, df, "stock")
    call = P.calls[-1]
    check("forecast_one asks for SAMPLES independent paths (predict_batch, one sample each)",
          call["n"] == R.SAMPLES and call["sample_count"] == 1, str(call))
    check("forecast_one feeds ≤ 400h of candles and forecasts the 7 that print in 24h",
          call["pred_len"] == 7 and last_hours(call["x0"], s_ts[-1]) <= R.LOOKBACK_H, str(call))
    check("forecast_one's future timestamps are the real ET session candles",
          [t.to_pydatetime() for t in call["y"]] == R.future_bars(s_ts[-1], "stock"))
    check("forecast_one through the glue matches the stdlib run", new == fixed_pipeline(s_ts, s_px, "stock")[0], f"{new}")
    try:
        R.forecast_one(P, frame(*stock_candles(last_day=date(2026, 10, 2), last_bar=time(15, 30))), "stock"); ok = False
    except R.Skip:
        ok = True
    check("forecast_one on Friday's last candle → Skip, nothing pushed", ok)
    c_ts, c_px = crypto_candles()
    R.forecast_one(P, frame(c_ts, c_px), "crypto")
    check("crypto through the glue: 400 candles in, 24 out (unchanged)", P.calls[-1]["ctx"] == 400 and P.calls[-1]["pred_len"] == 24)


def last_hours(first, last):
    return (last - first.to_pydatetime()).total_seconds() / 3600


# ---------- tier 3 ----------
def tier3():
    print("tier 3: the real Kronos model on the same fixed candles")
    try:
        import torch
        from model import Kronos, KronosPredictor, KronosTokenizer
    except Exception as e:  # noqa: BLE001
        print(f"tier 3 SKIP — Kronos not importable ({type(e).__name__}); export PYTHONPATH=/path/to/Kronos")
        return
    tok = KronosTokenizer.from_pretrained(R.MODEL_TOK)
    mdl = Kronos.from_pretrained(R.MODEL_NAME)
    tok.eval(); mdl.eval()
    P = KronosPredictor(mdl, tok, device="cpu", max_context=R.MAX_CONTEXT)
    s_ts, s_px = stock_candles()
    df = frame(s_ts, s_px)
    olds, news = [], []
    for seed in (0, 1, 2):
        torch.manual_seed(seed)
        olds.append(legacy_forecast_one(P, df))
        torch.manual_seed(seed)
        news.append(R.forecast_one(P, df, "stock"))
    print("   old:", [(o["pct_move"], o["confidence"]) for o in olds])
    print("   new:", [(n["pct_move"], n["confidence"]) for n in news])
    old_mu, new_mu = fmean(o["pct_move"] for o in olds), fmean(n["pct_move"] for n in news)
    check("real Kronos, old relay: every seed 'down' ≥ 3% at ≥ 0.7 confidence",
          all(o["direction"] == "down" and o["pct_move"] <= -3.0 and o["confidence"] >= 0.7 for o in olds))
    check("real Kronos, fixed relay: mean move under a quarter of the old one", abs(new_mu) <= abs(old_mu) / 4,
          f"old {old_mu:.2f} new {new_mu:.2f}")


if __name__ == "__main__":
    tier1()
    residency()
    if "--real" in sys.argv:
        per_pass_real()  # before tier 2/3 import pandas/torch into this process
    tier2()
    if "--real" in sys.argv:
        tier3()
    print(f"\n{PASS} passed, {FAIL} failed")
    sys.exit(1 if FAIL else 0)
