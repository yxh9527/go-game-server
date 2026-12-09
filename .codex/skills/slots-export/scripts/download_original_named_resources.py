#!/usr/bin/env python3

import concurrent.futures as cf
import json
import os
import sys
import time
from pathlib import Path
from urllib.parse import urlparse, unquote
from urllib.request import Request, urlopen


def load_snapshot(snapshot_path: Path):
    raw = snapshot_path.read_text()
    if raw.startswith("Error:") or raw.startswith("TypeError:") or raw.startswith("ReferenceError:"):
        raise RuntimeError(f"Snapshot capture failed: {raw.splitlines()[0]}")
    obj = json.loads(raw)
    if isinstance(obj, str):
        obj = json.loads(obj)
    return obj


def prefer_versioned_urls(urls):
    selected = {}
    for url in urls:
      parsed = urlparse(url)
      key = parsed.netloc + "/" + unquote(parsed.path.lstrip("/"))
      prev = selected.get(key)
      if prev is None or (not urlparse(prev).query and parsed.query):
          selected[key] = url
    return selected


def guess_extension(content_type: str):
    content_type = (content_type or "").lower()
    if "html" in content_type:
        return ".html"
    if "json" in content_type:
        return ".json"
    if "javascript" in content_type:
        return ".js"
    if "css" in content_type:
        return ".css"
    if "png" in content_type:
        return ".png"
    if "jpeg" in content_type or "jpg" in content_type:
        return ".jpg"
    if "gif" in content_type:
        return ".gif"
    if "audio/mpeg" in content_type:
        return ".mp3"
    if "octet-stream" in content_type:
        return ".bin"
    return ".bin"


def build_destination(root: Path, url: str, content_type: str):
    parsed = urlparse(url)
    rel_path = unquote(parsed.path.lstrip("/"))
    ext = os.path.splitext(rel_path)[1]
    if not ext:
        rel_path = rel_path.rstrip("/") + guess_extension(content_type)
    return root / parsed.netloc / rel_path


def fetch_one(root: Path, url: str, attempts: int = 4):
    req = Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0",
            "Accept": "*/*",
            "Referer": "https://sk.buzhaoji.top/",
        },
    )
    dest = build_destination(root, url, "")
    if dest.exists():
        return {
            "url": url,
            "path": str(dest.relative_to(root.parent)),
            "ok": True,
            "skipped": True,
        }
    last_error = None
    for attempt in range(attempts):
        try:
            with urlopen(req, timeout=30) as resp:
                data = resp.read()
                content_type = resp.headers.get("Content-Type", "")
            if not data:
                raise RuntimeError("empty response body")
            dest = build_destination(root, url, content_type)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            return {
                "url": url,
                "path": str(dest.relative_to(root.parent)),
                "ok": True,
                "skipped": False,
                "content_type": content_type,
            }
        except Exception as error:
            last_error = error
            if attempt + 1 < attempts:
                time.sleep(0.4 * (attempt + 1))
    return {"url": url, "ok": False, "error": str(last_error)}


def main():
    if len(sys.argv) not in (3, 4):
        print("Usage: download_original_named_resources.py <snapshot-json> <output-dir> [summary-json]", file=sys.stderr)
        sys.exit(1)

    snapshot_path = Path(sys.argv[1]).resolve()
    output_dir = Path(sys.argv[2]).resolve()
    summary_path = Path(sys.argv[3]).resolve() if len(sys.argv) == 4 else (output_dir.parent / "cc-api-network-original-names-results.json")
    output_dir.mkdir(parents=True, exist_ok=True)

    snapshot = load_snapshot(snapshot_path)
    selected = prefer_versioned_urls(snapshot["resources"])
    # API/session endpoints and analytics are not game assets and reject GET.
    selected = {
        key: url
        for key, url in selected.items()
        if not urlparse(url).netloc.startswith(("api.", "www.googletagmanager.com"))
    }

    results = []
    with cf.ThreadPoolExecutor(max_workers=6) as executor:
        for result in executor.map(lambda url: fetch_one(output_dir, url), sorted(selected.values())):
            results.append(result)

    ok = [r for r in results if r["ok"]]
    skipped = [r for r in ok if r.get("skipped")]
    downloaded = [r for r in ok if not r.get("skipped")]
    fail = [r for r in results if not r["ok"]]
    summary = {
        "total_unique_paths": len(selected),
        "downloaded": len(downloaded),
        "skipped": len(skipped),
        "failed": len(fail),
        "failures": fail,
    }

    summary_path.write_text(
        json.dumps(summary, ensure_ascii=False, indent=2)
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
