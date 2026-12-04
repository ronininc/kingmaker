#!/usr/bin/env python3
"""
kronos-relay.py — Ronin "Markets" relay.

Runs the Kronos financial foundation model (github.com/shiyu-coder/Kronos) LOCALLY
on your GPU/CPU box, forecasts a watchlist of crypto + stocks, and POSTs the
forecasts to the CRM's Markets room. The CRM only stores + displays them.

  DECISION-SUPPORT ONLY. This script forecasts. It does NOT place orders, move
  funds, or connect to any exchange trading API. You look at the wall and decide.

--------------------------------------------------------------------------------
SETUP (one time):
  1. Clone + install Kronos:
       git clone https://github.com/shiyu-coder/Kronos
       pip install -r Kronos/requirements.txt        # torch, einops, huggingface_hub, ...
       # make the Kronos package importable:  export PYTHONPATH=/path/to/Kronos:$PYTHONPATH
  2. Data feeds (either/both):
       pip install ccxt      # crypto OHLCV (Binance public, no key)
       pip install yfinance  # stock/ETF OHLCV
  3. Point it at the CRM:
       export RONIN_RELAY_TOKEN='<your ENRICH_RUNNER_TOKEN>'   # same token the other relays use
       export RONIN_BASE='https://www.ronininc.org'            # optional, this is the default
  4. Arm the Markets room: walk into Markets · Kronos in the HQ and press the green START button
     (ingestion is gated on that — red = the CRM ignores pushes).
  5. Run:  python3 kronos_relay.py

Weights auto-download from HuggingFace on first run (NeoQuasar/Kronos-*).

Windows are WALL-CLOCK HOURS, not candles. A stock prints ~7 hourly candles a session, so "400 candles"
was 57 sessions of stock history and "24 candles ahead" was 3.4 sessions ahead, labelled 24h. Kronos
pulls its forecast toward the mean of the window it is shown, so every stock that rallied over those 12
weeks came out "down" by its distance to that mean (NVDA −8% "24h" at 0.93, 2026-10-01). Crypto prints
24 candles a day, so its numbers are unchanged.

The model is NOT resident on a small Mac. Torch + MPS + Kronos held ~1.5 GB for the life of the process
(measured on the 8 GB M3, 2026-10-05) while a pass works for seconds every INTERVAL. At ≤ 8.5 GiB of RAM each
pass runs in a worker process that exits, so that memory goes back to macOS between passes; the poll loop
itself never imports torch, pandas or ccxt. KRONOS_RESIDENT=1 keeps the model loaded, =0 forces per-pass.
--------------------------------------------------------------------------------
"""
import os, time, json, sys, math, statistics, subprocess, urllib.request
from datetime import datetime, timedelta, time as dtime
from zoneinfo import ZoneInfo

RONIN_BASE  = os.environ.get("RONIN_BASE", "https://www.ronininc.org").rstrip("/")
TOKEN       = os.environ.get("RONIN_RELAY_TOKEN", "")
# Launch-agent mode: read the token from the login Keychain instead of a file/env,
# so the secret never sits in a plist. (Service name set by the agent.)
KEYCHAIN_SERVICE = os.environ.get("RONIN_TOKEN_KEYCHAIN_SERVICE", "")
if not TOKEN and KEYCHAIN_SERVICE:
    try:
        TOKEN = subprocess.run(["/usr/bin/security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"],
                               capture_output=True, text=True, timeout=10).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        TOKEN = ""
INTERVAL    = int(os.environ.get("KRONOS_INTERVAL", "1800"))   # seconds between full watchlist passes (~30 min)
REQ_POLL    = int(os.environ.get("KRONOS_REQ_POLL", "45"))     # seconds between on-demand request polls (Solomon)
LOOKBACK_H  = int(os.environ.get("KRONOS_LOOKBACK_HOURS", "400"))  # wall-clock hours of history fed to the model
HORIZON_H   = int(os.environ.get("KRONOS_HORIZON_HOURS", "24"))    # wall-clock hours ahead; the horizon label says exactly this
MAX_CONTEXT = 512                                              # Kronos-small/base context limit (candles)
MIN_CONTEXT = int(os.environ.get("KRONOS_MIN_CONTEXT", "48"))  # fewer candles than this in the window → skip
SAMPLES     = int(os.environ.get("KRONOS_SAMPLES", "16"))      # independent sample paths; their spread is the confidence (8 swung SOL 0.34–0.92 by seed)
MODEL_TOK   = os.environ.get("KRONOS_TOKENIZER", "NeoQuasar/Kronos-Tokenizer-base")
MODEL_NAME  = os.environ.get("KRONOS_MODEL", "NeoQuasar/Kronos-small")
FLAT_PCT    = float(os.environ.get("KRONOS_FLAT_PCT", "0.5"))  # |move| under this % is 'flat'
WORKER_TIMEOUT = int(os.environ.get("KRONOS_WORKER_TIMEOUT", "1200"))  # seconds before a stuck per-pass worker is killed
NY          = ZoneInfo("America/New_York")
SESSION_BARS = [dtime(h, 30) for h in range(9, 16)]            # yfinance 1h stock candles open 9:30 … 15:30 ET, Mon–Fri
# Cloudflare bans the default "Python-urllib" signature (error 1010 → 403), like the other relays, name ourselves.
UA          = "RoninKronosRelay/1.0"

# Watchlist: (SYMBOL_SHOWN, asset_class, feed_symbol). Edit freely.
WATCHLIST = [
    ("BTC",  "crypto", "BTC/USDT"),
    ("ETH",  "crypto", "ETH/USDT"),
    ("SOL",  "crypto", "SOL/USDT"),
    ("NVDA", "stock",  "NVDA"),
    ("AAPL", "stock",  "AAPL"),
    ("TSLA", "stock",  "TSLA"),
]


def log(*a):
    print(time.strftime("[%H:%M:%S]"), *a, flush=True)


# ---------- data feeds -> pandas DataFrame with open/high/low/close/volume + timestamps ----------
# Binance answers 451 to US IPs, so fall through to US-reachable public feeds (no keys). USDT pairs map to USD there.
CRYPTO_FEEDS = [("binance", None), ("kraken", "USD"), ("coinbaseexchange", "USD")]


def fetch_crypto(feed_symbol):
    import ccxt, pandas as pd
    ohlcv, errors = None, []
    for ex_id, quote in CRYPTO_FEEDS:
        sym = feed_symbol if not quote else feed_symbol.split("/")[0] + "/" + quote
        try:
            ohlcv = getattr(ccxt, ex_id)().fetch_ohlcv(sym, timeframe="1h", limit=LOOKBACK_H)
            if ohlcv: break
        except Exception as e:
            errors.append(f"{ex_id}: {type(e).__name__}")
    if not ohlcv:
        raise RuntimeError("no crypto feed answered (" + "; ".join(errors) + ")")
    df = pd.DataFrame(ohlcv, columns=["ts", "open", "high", "low", "close", "volume"])
    df["timestamps"] = pd.to_datetime(df["ts"], unit="ms")
    return df[["timestamps", "open", "high", "low", "close", "volume"]]


def fetch_stock(feed_symbol):
    import yfinance as yf, pandas as pd
    hist = yf.Ticker(feed_symbol).history(period="60d", interval="1h")
    if hist is None or hist.empty:
        return None
    df = hist.reset_index().rename(columns={
        "Datetime": "timestamps", "Date": "timestamps",
        "Open": "open", "High": "high", "Low": "low", "Close": "close", "Volume": "volume",
    })
    return df[["timestamps", "open", "high", "low", "close", "volume"]]


def fetch(asset_class, feed_symbol):
    try:
        return fetch_crypto(feed_symbol) if asset_class == "crypto" else fetch_stock(feed_symbol)
    except Exception as e:
        log("  feed error", feed_symbol, repr(e)); return None


# ---------- Kronos ----------
def load_predictor():
    try:
        from model import Kronos, KronosTokenizer, KronosPredictor  # from the Kronos repo
    except Exception as e:
        log("Kronos not importable — did you `export PYTHONPATH=/path/to/Kronos`?", repr(e)); sys.exit(1)
    import torch
    device = "cuda" if torch.cuda.is_available() else ("mps" if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available() else "cpu")
    log("loading Kronos on", device, "...")
    tok = KronosTokenizer.from_pretrained(MODEL_TOK)
    mdl = Kronos.from_pretrained(MODEL_NAME)
    tok.eval(); mdl.eval()  # inference: no dropout (from_pretrained leaves training mode on, which also breaks MPS)
    predictor = KronosPredictor(mdl, tok, device=device, max_context=512)
    log("Kronos ready.")
    return predictor


class Skip(Exception):
    """Nothing honest to forecast for this symbol right now (the reason is logged, nothing is pushed)."""


def context_start(stamps, lookback_hours=LOOKBACK_H, max_context=MAX_CONTEXT):
    """Index of the first candle inside the last `lookback_hours` of wall clock, capped at the model's context.
    Kronos normalises on this window and pulls toward its mean, so it must span the same TIME for every asset."""
    cutoff = stamps[-1] - timedelta(hours=lookback_hours)
    first = next(i for i, t in enumerate(stamps) if t > cutoff)
    return max(first, len(stamps) - max_context)


def future_bars(last, asset_class, horizon_hours=HORIZON_H):
    """Open times of the candles that will actually print within `horizon_hours` of wall clock after `last`.
    Crypto prints every hour. A stock prints only in the regular session, so overnight and weekend hours
    are not candles: Thursday 13:30 → 7 bars to Friday 13:30; Friday 15:30 → none (no forecast)."""
    if asset_class != "stock":
        return [last + timedelta(hours=h) for h in range(1, horizon_hours + 1)]
    local = last.astimezone(NY) if last.tzinfo else last.replace(tzinfo=NY)
    end, bars = local + timedelta(hours=horizon_hours), []
    for d in range(horizon_hours // 24 + 2):
        day = local.date() + timedelta(days=d)
        if day.weekday() < 5:
            bars += [b for b in (datetime.combine(day, t, tzinfo=NY) for t in SESSION_BARS) if local < b <= end]
    return bars


def summarize(close_now, final_closes, flat_pct=FLAT_PCT):
    """Forecast from independent sample paths' final closes. pct_move is their mean move in PERCENT;
    confidence is the chance the move's sign is right under the model's own spread, 2·Φ(|μ|/σ) − 1:
    samples that agree tightly → near 1, samples that straddle zero → near 0. One sample has no spread → 0."""
    if not close_now or close_now <= 0:
        raise Skip("no current price")
    moves = [(c - close_now) / close_now * 100.0 for c in final_closes]
    mu = statistics.fmean(moves)
    sd = statistics.stdev(moves) if len(moves) > 1 else None
    if sd is None:
        conf = 0.0
    elif sd == 0:
        conf = 1.0 if mu else 0.0
    else:
        conf = math.erf(abs(mu) / (sd * math.sqrt(2)))
    direction = "flat" if abs(mu) < flat_pct else ("up" if mu > 0 else "down")
    return dict(direction=direction, pct_move=round(mu, 2), confidence=round(conf, 2),
                close_now=round(close_now, 4), close_pred=round(statistics.fmean(final_closes), 4))


REVERSION_PULL = 0.8   # crypto pct_move ~= 0.92 - 0.80 * (close_now / 400h-mean - 1) * 100 (R^2 0.93, 1,680 rows, 2026-10-09)


def reversion_fields(stamps, closes, pct_move, lookback_hours=LOOKBACK_H):
    """The snap-back part of a forecast, for the CRM's /api/market/forecasts contract (both fields optional).
    Kronos-small mostly predicts the price returns ~80% of the way to the mean of the window it is shown, so:
      reversion_pct   = -0.8 * (close_now / mean(close over the last `lookback_hours` hours) - 1) * 100, same units as pct_move
      reversion_share = min(1, |reversion_pct| / max(|pct_move|, 0.01)) when both point the same way, else 0
    The window is wall-clock hours (400h, ~16.7 days), the same window context_start feeds the model: 400 hourly
    candles for crypto, the session candles inside those hours for a stock. History that does not reach back the
    full window (a feed that returned fewer candles) gives {} and the fields are left out, never guessed."""
    if not stamps or len(stamps) != len(closes):
        return {}
    last = stamps[-1]
    # An hourly candle opened at last - (lookback-1)h is the oldest one a full window holds.
    if stamps[0] > last - timedelta(hours=lookback_hours - 1):
        return {}
    cutoff = last - timedelta(hours=lookback_hours)
    window = [float(c) for t, c in zip(stamps, closes) if t > cutoff]
    if len(window) < MIN_CONTEXT or any(not math.isfinite(c) or c <= 0 for c in window):
        return {}
    close_now, mean = window[-1], statistics.fmean(window)
    rev = -REVERSION_PULL * (close_now / mean - 1) * 100.0
    move = float(pct_move)
    same_sign = (rev > 0 and move > 0) or (rev < 0 and move < 0)
    share = min(1.0, abs(rev) / max(abs(move), 0.01)) if same_sign else 0.0
    return dict(reversion_pct=round(rev, 2), reversion_share=round(share, 3))


def forecast_one(predictor, df, asset_class):
    import pandas as pd
    # Live forecast: feed the model everything up to the LATEST candle, so close_now is the price right now.
    # (Holding back the horizon is Kronos's backtest recipe; live it made close_now a day old,
    # and the copy desk fills paper trades at close_now.)
    stamps = list(df["timestamps"])
    fut = future_bars(stamps[-1], asset_class)
    if not fut:
        raise Skip(f"market shut for the next {HORIZON_H}h")
    hist = df.iloc[context_start(stamps):]
    if len(hist) < MIN_CONTEXT:
        raise Skip(f"{len(hist)} candles in the last {LOOKBACK_H}h, need {MIN_CONTEXT}")
    x = hist[["open", "high", "low", "close", "volume"]].reset_index(drop=True)
    x_ts = hist["timestamps"].reset_index(drop=True)
    y_ts = pd.Series(pd.DatetimeIndex(fut))
    # SAMPLES independent paths. predict(sample_count=N) averages them before returning, which throws away
    # the spread a confidence needs, so ask predict_batch for N copies at one sample each.
    preds = predictor.predict_batch([x] * SAMPLES, [x_ts] * SAMPLES, [y_ts] * SAMPLES, pred_len=len(fut),
                                    T=1.0, top_p=0.9, sample_count=1, verbose=False)
    out = summarize(float(x["close"].iloc[-1]), [float(p["close"].iloc[-1]) for p in preds])
    # Same history the model just saw (oldest-first); optional, left out when it is too short.
    out.update(reversion_fields(stamps, [float(c) for c in df["close"]], out["pct_move"]))
    return out


# ---------- push ----------
def push(forecasts):
    body = json.dumps({"forecasts": forecasts}).encode()
    req = urllib.request.Request(RONIN_BASE + "/api/market/forecasts", data=body, method="POST",
                                 headers={"content-type": "application/json", "authorization": "Bearer " + TOKEN, "user-agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            out = json.loads(r.read().decode())
            log("pushed", len(forecasts), "->", out); return out
    except Exception as e:
        log("push error", repr(e)); return None


# ---------- on-demand requests (Solomon drives Kronos) ----------
def claim_requests():
    """Claim any forecasts Solomon asked for via his MCP request_forecast tool."""
    req = urllib.request.Request(RONIN_BASE + "/api/market/requests/claim", data=b"{}", method="POST",
                                 headers={"content-type": "application/json", "authorization": "Bearer " + TOKEN, "user-agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            reqs = (json.loads(r.read().decode()) or {}).get("requests", [])
            if reqs:
                log("claimed", len(reqs), "on-demand:", ", ".join(x.get("symbol", "?") for x in reqs))
            return reqs
    except Exception as e:
        log("claim error", repr(e)); return []


def serve_requests(predictor, reqs):
    """Forecast the symbols Solomon asked for and push them back (which marks them done)."""
    batch = []
    for r in reqs:
        sym = (r.get("symbol") or "").upper()
        if not sym:
            continue
        ac = r.get("asset_class")
        # Resolve a feed: honor the class if given, else try crypto then stock.
        used_ac, df = ac, None
        if ac == "crypto":
            df = fetch("crypto", sym + "/USDT")
        elif ac == "stock":
            df = fetch("stock", sym)
        else:
            df, used_ac = fetch("crypto", sym + "/USDT"), "crypto"
            if df is None or len(df) < MIN_CONTEXT:
                df, used_ac = fetch("stock", sym), "stock"
        if df is None or len(df) < MIN_CONTEXT:
            log("  [req] skip", sym, "(no data on either feed)"); continue
        try:
            f = forecast_one(predictor, df, used_ac)
            # The label is the horizon actually forecast, never the one asked for.
            f.update(symbol=sym, asset_class=used_ac, horizon=f"{HORIZON_H}h", model="kronos")
            batch.append(f)
            log(f"  [req] {sym:6} {f['direction']:4} {f['pct_move']:+.2f}%  conf {f['confidence']:.2f}")
        except Skip as s:
            log("  [req] skip", sym, f"({s})")
        except Exception as e:
            log("  [req] forecast error", sym, repr(e))
    if batch:
        push(batch)  # posting a forecast marks its request done in the CRM


def run_watchlist(predictor):
    batch = []
    for shown, asset_class, feed_symbol in WATCHLIST:
        df = fetch(asset_class, feed_symbol)
        if df is None or df.empty:
            log("  skip", shown, "(no data)"); continue
        try:
            f = forecast_one(predictor, df, asset_class)
            f.update(symbol=shown, asset_class=asset_class, horizon=f"{HORIZON_H}h", model="kronos")
            batch.append(f)
            log(f"  {shown:6} {f['direction']:4} {f['pct_move']:+.2f}%  conf {f['confidence']:.2f}")
        except Skip as s:
            log("  skip", shown, f"({s})")
        except Exception as e:
            log("  forecast error", shown, repr(e))
    if batch:
        push(batch)   # ignored by the CRM unless the Markets room is armed (green button)


# ---------- resident model or one worker process per pass ----------
def physical_ram_bytes():
    try:
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (ValueError, OSError, AttributeError):
        return 0


def resident_wanted(env=None, ram_bytes=None):
    """Keep the model loaded between passes? KRONOS_RESIDENT=1/0 decides; else only above 8.5 GiB of RAM
    (unknown RAM → per-pass, the cheaper side)."""
    flag = (os.environ if env is None else env).get("KRONOS_RESIDENT", "").strip()
    if flag in ("0", "1"):
        return flag == "1"
    ram = physical_ram_bytes() if ram_bytes is None else ram_bytes
    return ram > 8.5 * 1024 ** 3


def run_pass(kind, reqs=None, runner=subprocess.run):
    """One pass in a worker process that exits when done, so its torch/MPS memory goes back to the OS.
    The token travels on stdin (never argv); the worker does not repeat the Keychain lookup.
    Returns the worker's exit code, or None when it was killed for running past WORKER_TIMEOUT."""
    env = {k: v for k, v in os.environ.items() if k not in ("RONIN_RELAY_TOKEN", "RONIN_TOKEN_KEYCHAIN_SERVICE")}
    payload = json.dumps({"token": TOKEN, "requests": reqs or []})
    try:
        done = runner([sys.executable, os.path.abspath(__file__), "--worker", kind],
                      input=payload, text=True, env=env, timeout=WORKER_TIMEOUT)
    except subprocess.TimeoutExpired:
        log("%s worker killed after %ds" % (kind, WORKER_TIMEOUT)); return None
    if done.returncode != 0:
        log("%s worker exited %d" % (kind, done.returncode))
    return done.returncode


def worker(kind):
    global TOKEN
    job = json.loads(sys.stdin.read() or "{}")
    TOKEN = job.get("token") or TOKEN
    reqs = job.get("requests") or []
    if kind == "requests" and not reqs:
        return
    predictor = load_predictor()
    if kind == "requests":
        serve_requests(predictor, reqs)
    else:
        run_watchlist(predictor)


def main():
    if not TOKEN:
        log("Set RONIN_RELAY_TOKEN (your ENRICH_RUNNER_TOKEN) or RONIN_TOKEN_KEYCHAIN_SERVICE. Exiting."); sys.exit(1)
    resident = resident_wanted()
    predictor = load_predictor() if resident else None
    last_watchlist = 0.0
    log("watchlist every %ds · on-demand poll every %ds · model %s" % (
        INTERVAL, REQ_POLL, "resident" if resident else "loaded per pass (worker exits after)"))
    while True:
        # 1) serve anything Solomon asked for right now (fast lane)
        try:
            reqs = claim_requests()
            if reqs:
                if resident:
                    serve_requests(predictor, reqs)
                else:
                    run_pass("requests", reqs)
        except Exception as e:
            log("request loop error", repr(e))
        # 2) refresh the full watchlist on the slow cadence
        if time.time() - last_watchlist >= INTERVAL:
            if resident:
                run_watchlist(predictor)
            else:
                run_pass("watchlist")
            last_watchlist = time.time()
        time.sleep(REQ_POLL)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--worker" and sys.argv[2] in ("watchlist", "requests"):
        worker(sys.argv[2])
    else:
        main()
