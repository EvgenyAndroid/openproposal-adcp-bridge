#!/usr/bin/env python3
"""Fetch immutable review inputs only. Does not install or run upstream code."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys


def run(args: list[str], cwd: Path | None = None, allow_failure: bool = False) -> str:
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GIT_LFS_SKIP_SMUDGE="1")
    result = subprocess.run(args, cwd=cwd, env=env, text=True, capture_output=True)
    if result.returncode and not allow_failure:
        raise RuntimeError(f"Command failed ({result.returncode}): {' '.join(args)}\n{result.stderr.strip()}")
    return result.stdout.strip() if result.returncode == 0 else ""


def safe_relative(value: str) -> str:
    p = PurePosixPath(value)
    if not value or p.is_absolute() or ".." in p.parts or "\\" in value:
        raise ValueError(f"Unsafe relative path: {value!r}")
    return value


def validate_lock(lock: dict) -> None:
    if lock.get("format_version") != 1 or not isinstance(lock.get("sources"), list):
        raise ValueError("Unsupported or malformed sources.lock.json")
    ids: set[str] = set()
    for source in lock["sources"]:
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", source["id"]):
            raise ValueError("Invalid source id")
        if source["id"] in ids:
            raise ValueError("Duplicate source id")
        ids.add(source["id"])
        if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", source["repository"]):
            raise ValueError("Invalid GitHub repository")
        if source["url"] != f"https://github.com/{source['repository']}.git":
            raise ValueError("Source URL does not match repository")
        if not re.fullmatch(r"[0-9a-f]{40}", source["commit"]):
            raise ValueError("Source must use a full immutable commit SHA")
        for path in source.get("sparse_paths", []):
            safe_relative(path)
        for item in source["expected_files"]:
            safe_relative(item["path"])
            if not re.fullmatch(r"[0-9a-f]{64}", item["sha256"]):
                raise ValueError("Invalid file hash")


def verify(source: dict, target: Path) -> dict:
    head = run(["git", "rev-parse", "HEAD"], target)
    if head != source["commit"]:
        raise RuntimeError(f"{source['id']}: HEAD {head} differs from locked {source['commit']}")
    origin = run(["git", "remote", "get-url", "origin"], target)
    if origin.rstrip("/") != source["url"].rstrip("/"):
        raise RuntimeError(f"{source['id']}: origin differs from lock")
    dirty = run(["git", "status", "--porcelain", "--untracked-files=normal"], target)
    if dirty:
        raise RuntimeError(f"{source['id']}: source checkout has modifications/untracked files; preserve and inspect them")
    checked = []
    for item in source["expected_files"]:
        path = target / item["path"]
        if not path.is_file():
            raise RuntimeError(f"{source['id']}: required source file missing: {item['path']}")
        payload = path.read_bytes()
        digest = hashlib.sha256(payload).hexdigest()
        if digest != item["sha256"] or len(payload) != item["bytes"]:
            raise RuntimeError(f"{source['id']}: reviewed file changed: {item['path']}")
        checked.append(item["path"])
    return {"id": source["id"], "commit": head, "path": str(target),
            "key_files_verified": checked, "status": "verified"}


def fetch(source: dict, target: Path) -> dict:
    if target.is_symlink():
        raise RuntimeError(f"Refusing symlink target: {target}")
    if target.exists():
        if not (target / ".git").exists():
            raise RuntimeError(f"Refusing to overwrite a non-Git directory: {target}")
        origin = run(["git", "remote", "get-url", "origin"], target)
        if origin.rstrip("/") != source["url"].rstrip("/"):
            raise RuntimeError(f"{source['id']}: existing origin differs from lock")
        head = run(["git", "rev-parse", "--verify", "HEAD"], target, allow_failure=True)
        if head:
            return verify(source, target)
        if run(["git", "status", "--porcelain", "--untracked-files=normal"], target):
            raise RuntimeError(f"Refusing to modify a nonempty partial checkout: {target}")
    else:
        target.mkdir(parents=True)
        run(["git", "-c", "init.templateDir=", "init", "--quiet"], target)
        run(["git", "remote", "add", "origin", source["url"]], target)
    # Pin reference files independent of the caller's platform newline settings.
    run(["git", "config", "core.autocrlf", "false"], target)
    run(["git", "config", "core.safecrlf", "false"], target)
    run(["git", "config", "remote.origin.promisor", "true"], target)
    run(["git", "config", "remote.origin.partialclonefilter", "blob:none"], target)
    run(["git", "-c", "protocol.version=2", "fetch", "--no-tags", "--depth=1",
         "--filter=blob:none", "origin", source["commit"]], target)
    paths = source.get("sparse_paths", [])
    if paths:
        run(["git", "sparse-checkout", "init", "--cone"], target)
        run(["git", "sparse-checkout", "set", "--", *paths], target)
    run(["git", "-c", "advice.detachedHead=false", "checkout", "--detach", source["commit"]], target)
    return verify(source, target)


def main() -> int:
    package = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lock", type=Path, default=package / "sources.lock.json")
    parser.add_argument("--destination", type=Path, default=package / "reference_sources")
    parser.add_argument("--only", nargs="+", help="Source ids to process; default all seven")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--plan", action="store_true", help="Show locked sources without network/write actions")
    mode.add_argument("--verify", action="store_true", help="Verify existing Git checkouts, without fetch/update")
    args = parser.parse_args()
    lock = json.loads(args.lock.read_text(encoding="utf-8"))
    validate_lock(lock)
    sources = lock["sources"]
    if args.only:
        unknown = set(args.only) - {item["id"] for item in sources}
        if unknown:
            raise ValueError("Unknown source ids: " + ", ".join(sorted(unknown)))
        sources = [item for item in sources if item["id"] in args.only]
    destination = args.destination.resolve()
    if args.plan:
        print(json.dumps({"destination": str(destination), "sources": [
            {"id": item["id"], "url": item["url"], "commit": item["commit"],
             "role": item["role"], "sparse_paths": item["sparse_paths"]} for item in sources]}, indent=2))
        return 0
    run(["git", "--version"])
    results = []
    for source in sources:
        print(f"{'Verifying' if args.verify else 'Loading'} {source['id']} at {source['commit']}", flush=True)
        target = destination / source["id"]
        result = verify(source, target) if args.verify else fetch(source, target)
        results.append(result)
        print(f"Verified {len(result['key_files_verified'])} reviewed files", flush=True)
    destination.mkdir(parents=True, exist_ok=True)
    report = destination / "SOURCE_VERIFICATION.json"
    report.write_text(json.dumps({"lock_review_date": lock["review_date"], "results": results}, indent=2) + "\n", encoding="utf-8")
    print(f"Done. {len(results)} immutable source checkouts verified. Report: {report}")
    print("No dependencies installed; no upstream code or transactions executed.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError, KeyError) as error:
        print(f"Source preparation failed: {error}", file=sys.stderr)
        raise SystemExit(1)
