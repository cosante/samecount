#!/usr/bin/env python3
"""Public SOL trade data of three venues, merged into one record per second.

    python3 -I maker/data/fetch.py 2026-12-10 2026-12-23

Sources (public files, plain download, no account):
  binance  data.binance.vision 1 s klines, SOLUSDT   (UTC days)
  bybit    public.bybit.com spot trades, SOLUSDT     (UTC days)
  okx      static.okx.com trade records, SOL-USDT    (UTC+8 days, so the next file is read too)

Output, one file per UTC day: 86,400 records of ten little-endian u32:
  unix second, then for binance, bybit, okx: last price (micro-USDT, 0 = no trade in that second),
  taker buy volume and taker sell volume (thousandths of a SOL).
"""
import array
import csv
import datetime
import gzip
import hashlib
import io
import sys
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
RAW = HERE / "raw"


def get(url, name):
    target = RAW / name
    if not target.exists():
        with urllib.request.urlopen(url, timeout=60) as response:
            target.write_bytes(response.read())
    return target


def unzipped(path):
    with zipfile.ZipFile(path) as z:
        yield from csv.reader(io.TextIOWrapper(z.open(z.namelist()[0]), "utf-8"))


def binance(day):
    path = get(f"https://data.binance.vision/data/spot/daily/klines/SOLUSDT/1s/SOLUSDT-1s-{day}.zip",
               f"binance-{day}.zip")
    for row in unzipped(path):
        volume, buy = float(row[5]), float(row[9])
        if volume > 0:
            stamp = int(row[0])
            second = stamp // 1_000_000 if stamp > 10**14 else stamp // 1000
            yield second, float(row[4]), buy, volume - buy


def bybit(day):
    path = get(f"https://public.bybit.com/spot/SOLUSDT/SOLUSDT_{day}.csv.gz", f"bybit-{day}.csv.gz")
    with gzip.open(path, "rt") as f:
        for row in csv.DictReader(f):
            size = float(row["volume"])
            buy = row["side"] == "buy"
            yield int(row["timestamp"]) // 1000, float(row["price"]), size if buy else 0.0, 0.0 if buy else size


def okx(day):
    following = day + datetime.timedelta(days=1)
    for d in (day, following):
        name = f"okx-{d}.zip"
        path = get(f"https://static.okx.com/cdn/okex/traderecords/trades/daily/{d:%Y%m%d}/SOL-USDT-trades-{d}.zip", name)
        rows = unzipped(path)
        next(rows)
        for row in rows:
            size = float(row[4])
            buy = row[2] == "buy"
            yield int(row[5]) // 1000, float(row[3]), size if buy else 0.0, 0.0 if buy else size


def day_file(day):
    start = int(datetime.datetime(day.year, day.month, day.day, tzinfo=datetime.timezone.utc).timestamp())
    record = array.array("I", bytes(4 * 10 * 86_400))
    for i in range(86_400):
        record[i * 10] = start + i
    for venue, feed in enumerate((binance, bybit, okx)):
        buys, sells = [0.0] * 86_400, [0.0] * 86_400
        seen = 0
        for second, price, buy, sell in feed(day):
            i = second - start
            if 0 <= i < 86_400:
                record[i * 10 + 1 + venue * 3] = round(price * 1_000_000)  # the file is in time order
                buys[i] += buy
                sells[i] += sell
                seen += 1
        if not seen:
            sys.exit(f"{feed.__name__} {day}: no trades")
        for i in range(86_400):
            record[i * 10 + 2 + venue * 3] = round(buys[i] * 1000)
            record[i * 10 + 3 + venue * 3] = round(sells[i] * 1000)
    if sys.byteorder == "big":
        record.byteswap()
    return record.tobytes()


def main():
    first, last = (datetime.date.fromisoformat(a) for a in sys.argv[1:3])
    RAW.mkdir(exist_ok=True)
    day = first
    while day <= last:
        out = HERE / f"sol-{day}.bin"
        data = day_file(day)
        out.write_bytes(data)
        print(f"{hashlib.sha256(data).hexdigest()}  {out.name}", flush=True)
        day += datetime.timedelta(days=1)


if __name__ == "__main__":
    main()
