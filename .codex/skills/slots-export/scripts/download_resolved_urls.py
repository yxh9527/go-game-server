#!/usr/bin/env python3
"""Download the URL inventory produced by collect_shell_urls.js.

Each file is written under <output-dir>/<host>/<path>, so the tree can be served or diffed
directly. Unlike a network-trace exporter this list comes from the game's manifest closure, so
resources belonging to screens the player never opened are still included.

HTTP 200 without a complete body is recorded as a failure: a truncated payload is not a download.

Usage:
    python3 download_resolved_urls.py <shell-urls.json> <output-dir> [--concurrency N]
"""

import argparse
import concurrent.futures as futures
import json
import os
import sys
import re
import threading
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlparse
from urllib.request import Request, urlopen

USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0 Safari/537.36"
RETRY_STATUSES = {408, 425, 429, 500, 502, 503, 504}


def destination(root: Path, url: str) -> Path:
    parsed = urlparse(url)
    rel = unquote(parsed.path.lstrip("/"))
    if not rel:
        rel = "index.html"
    return root / parsed.netloc / rel


def fetch(url: str, target: Path, retries: int, timeout: float):
    """Returns (status, bytes, attempt_count). Never raises for HTTP-level outcomes."""
    headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
    parsed = urlparse(url)
    origin = f"{parsed.scheme}://{parsed.netloc}/"
    if origin != url:
        headers["Referer"] = origin
    attempt = 0
    while True:
        attempt += 1
        try:
            request = Request(url, headers=headers)
            with urlopen(request, timeout=timeout) as response:
                payload = response.read()
                expected = response.headers.get("Content-Length")
                if expected is not None and expected.isdigit() and int(expected) != len(payload):
                    raise URLError(f"short body: {len(payload)} of {expected} bytes")
                target.parent.mkdir(parents=True, exist_ok=True)
                partial = target.with_suffix(target.suffix + ".part")
                partial.write_bytes(payload)
                os.replace(partial, target)
                return response.status, len(payload), attempt
        except HTTPError as error:
            if error.code in RETRY_STATUSES and attempt <= retries:
                time.sleep(min(2.0 * attempt, 8.0))
                continue
            return error.code, 0, attempt
        except (URLError, TimeoutError, OSError) as error:
            # A transport failure is not a 404. Only classify it as absent after retries give up.
            if attempt <= retries:
                time.sleep(min(2.0 * attempt, 8.0))
                continue
            return 0, 0, attempt
        except Exception as error:  # noqa: BLE001 - recorded per-URL, never fatal
            return 0, 0, attempt
# Locale directories the manifest lists for every supported language. Most are two-letter ISO
# codes; the loader also ships regional and themed variants. Any of these appearing in a key means
# the server only publishes the file for the language the player actually selected.
KNOWN_LOCALES = frozenset({
    "en_tcb", "en_social", "en_stkus", "pt_br", "pt-br", "zh-cn", "zh_tw", "zh_cn", "land-mobile",
})

LOCALE_SEGMENT = re.compile(r"^(?:[a-z]{2}|[a-z]{2}[-_][a-z]{2,5}|[a-z]{2}_[a-z]+)$")


def locale_segments(key) -> list:
    if not key:
        return []
    return [
        segment for segment in str(key).split("/")
        if segment in KNOWN_LOCALES or LOCALE_SEGMENT.fullmatch(segment)
    ]


def classify_miss(key, current_locale: str) -> str:
    """distinguishes a wrong URL from a file the server never published for this language."""
    segments = locale_segments(key)
    if not segments:
        return "unpublished"
    if current_locale and current_locale in segments:
        return "currentLocale"
    return "otherLocale"


def is_cocos_path(url: str) -> bool:
    path = urlparse(url).path
    return "/assets/" in path or "/builtins/" in path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("inventory", help="shell-urls.json from collect_shell_urls.js")
    parser.add_argument("output_dir")
    parser.add_argument("--concurrency", type=int, default=16)
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument("--force", action="store_true", help="re-download files that already exist")
    args = parser.parse_args()

    inventory = json.loads(Path(args.inventory).read_text())
    items = list(inventory.get("urls") or [])
    cache_urls = list(inventory.get("cacheUrls") or [])
    if not items and not cache_urls:
        print("Inventory contains no URLs", file=sys.stderr)
        return 2

    # Module entry points (`<base>/index.js`) and their manifests (`<name>.<hash>.json`) are built
    # by the obfuscated loader and never listed in `md5Map`. Page startup always fetches them, so
    # CacheStorage is their authoritative source; `md5Map` is the authoritative source for payload.
    seen = {item["url"] for item in items}
    for url in cache_urls:
        if url not in seen:
            items.append({"url": url, "source": "cache"})
            seen.add(url)

    root = Path(args.output_dir)
    root.mkdir(parents=True, exist_ok=True)
    results = []
    lock = threading.Lock()
    done = [0]

    def work(item):
        url = item["url"]
        target = destination(root, url)
        if target.exists() and target.stat().st_size > 0 and not args.force:
            return {"url": url, "path": str(target.relative_to(root)), "status": "cached",
                    "bytes": target.stat().st_size, "key": item.get("key"), "source": item.get("source")}
        status, size, attempts = fetch(url, target, args.retries, args.timeout)
        record = {
            "url": url,
            "path": str(target.relative_to(root)),
            "status": status,
            "bytes": size,
            "attempts": attempts,
            "module": item.get("module"),
            "key": item.get("key"),
            "source": item.get("source") or "manifest",
        }
        with lock:
            done[0] += 1
            if done[0] % 100 == 0:
                print(f"  {done[0]}/{len(items)}", file=sys.stderr)
        return record

    with futures.ThreadPoolExecutor(max_workers=args.concurrency) as pool:
        for record in pool.map(work, items):
            results.append(record)

    ok = [r for r in results if isinstance(r["status"], int) and 200 <= r["status"] < 300]
    absent = [r for r in results if r["status"] == 404]
    other = [r for r in results if r["status"] != "cached" and r not in ok and r not in absent]
    cached = [r for r in results if r["status"] == "cached"]
    total_bytes = sum(r["bytes"] for r in ok) + sum(r["bytes"] for r in cached)

    # A 404 never proves the exporter built the URL wrongly, because the manifest lists keys the
    # server only publishes conditionally. Record the three kinds and judge failure by the cache
    # sample below instead: those URLs are the ones the page actually loaded.
    current_locale = inventory.get("locale") or ""
    classified = {id(r): classify_miss(r.get("key"), current_locale) for r in absent}
    other_locale_404 = [r for r in absent if classified[id(r)] == "otherLocale"]
    current_locale_404 = [r for r in absent if classified[id(r)] == "currentLocale"]
    no_locale_404 = [r for r in absent if classified[id(r)] == "unpublished"]

    # Every URL the page itself cached is proof the server published it. Misses are split because
    # the Cocos bundles under `<game>/assets/` and `shared/*/builtins/` belong to the Cocos
    # exporter, not to this one.
    shell_cached, cc_cached = [], []
    for url in cache_urls:
        (cc_cached if is_cocos_path(url) else shell_cached).append(url)

    def missing(urls):
        gaps = []
        for url in urls:
            target = destination(root, url)
            if not target.exists() or target.stat().st_size == 0:
                gaps.append(url)
        return gaps

    shell_missing = missing(shell_cached)
    cc_missing = missing(cc_cached)

    summary = {
        "inventory": args.inventory,
        "outputDir": str(root),
        "capturedAt": inventory.get("capturedAt"),
        "counts": {
            "requested": len(items),
            "downloaded": len(ok),
            "alreadyPresent": len(cached),
            "notFound404": len(absent),
            "notFoundOtherLocale": len(other_locale_404),
            "notFoundCurrentLocale": len(current_locale_404),
            "notFoundNoLocale": len(no_locale_404),
            "failed": len(other),
            "bytes": total_bytes,
            "shellCacheSample": len(shell_cached),
            "shellCacheMissing": len(shell_missing),
            "ccCacheSample": len(cc_cached),
            "ccCacheMissing": len(cc_missing),
        },
        "failed": other[:200],
        "notFoundCurrentLocale": [{"url": r["url"], "key": r.get("key")} for r in current_locale_404],
        "notFoundNoLocale": [{"url": r["url"], "key": r.get("key")} for r in no_locale_404],
        "shellCacheMissing": shell_missing[:200],
        "ccCacheMissing": cc_missing[:200],
        "files": results,
    }
    (root.parent / "download-summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False))

    print(json.dumps(summary["counts"], indent=2))
    if shell_missing:
        print(f"shell cache gaps: {len(shell_missing)} (export incomplete)", file=sys.stderr)
    if current_locale_404:
        print(f"404 on the selected language: {len(current_locale_404)} (inspect first)", file=sys.stderr)
    # Failure is a transport error or a gap in the page's own cache sample. A 404 is not failure:
    # the cache sample already proves every URL the running page really loaded, and the rest are
    # keys the server publishes conditionally.
    return 0 if not other and not shell_missing else 1


if __name__ == "__main__":
    sys.exit(main())
