#!/usr/bin/env python
"""Publish app/ to https://samaa.selpha.com:  python deploy/publish.py [--dry-run]

Standard library only; it drives the AWS CLI (`aws`), which must be installed and signed in to
the account that owns the site. Three steps:

  1. upload every file under app/ to the site bucket, each with a pinned Content-Type and
     Cache-Control (see RULES), except the LIVE_FILES the site already has: the copies in the repository
     are only empty starting points, and .github/workflows/live-data.yml keeps the real ones fresh;
  2. delete objects in the bucket that no longer exist under app/, except under tiles/, which holds the
     image tiles uploaded by .github/workflows/rubin-tiles.yml and webb-tiles.yml, not by this script;
  3. invalidate the CloudFront cache so the new files are served straight away.

Content types are pinned here rather than left to the AWS CLI for the same reason serve.py pins
them: on Windows the registry can map .js to text/plain, and the site sends
`X-Content-Type-Options: nosniff`, so a module served as text/plain would not run at all.

The bucket name and distribution id are read from the outputs of the `samaa-selpha`
CloudFormation stack (eu-west-2), so nothing is hard-coded here.
"""
import json
import subprocess
import sys
from pathlib import Path

APP = Path(__file__).resolve().parent.parent / "app"
STACK = "samaa-selpha"
REGION = "eu-west-2"
KEPT_PREFIXES = ("tiles/",)  # written by tools/rubin_tiles.py and webb_tiles.py; never deleted here
LIVE_FILES = ("data/sky/satellites.json", "data/sky/craft.json")  # written by tools/live/upload.py; never replaced here

# extension -> (Content-Type, Cache-Control)
# The page and its modules are not fingerprinted, so they are kept fresh: the HTML is revalidated
# on every visit and the CSS / JS / preset data for five minutes at most. Fonts and images change
# rarely and may be kept for 30 days.
SHORT = "public, max-age=300"
LONG = "public, max-age=2592000"
RULES = {
    ".html": ("text/html; charset=utf-8", "no-cache"),
    ".css": ("text/css; charset=utf-8", SHORT),
    ".js": ("text/javascript; charset=utf-8", SHORT),
    ".json": ("application/json", SHORT),
    ".txt": ("text/plain; charset=utf-8", SHORT),
    ".svg": ("image/svg+xml", LONG),
    ".png": ("image/png", LONG),
    ".jpg": ("image/jpeg", LONG),
    ".woff2": ("font/woff2", LONG),
}


def aws(*args: str, capture: bool = False) -> str:
    done = subprocess.run(["aws", *args], check=True, text=True, capture_output=capture)
    return done.stdout if capture else ""


def plan() -> list[tuple[Path, str, str, str]]:
    """(file, key, content type, cache control) for every file under app/; stops on an unknown type."""
    files = []
    for path in sorted(p for p in APP.rglob("*") if p.is_file()):
        if path.suffix not in RULES:
            sys.exit(f"{path}: no Content-Type rule for '{path.suffix}' - add it to RULES in {Path(__file__).name}")
        files.append((path, path.relative_to(APP).as_posix(), *RULES[path.suffix]))
    return files


def main(argv: list[str]) -> int:
    dry_run = "--dry-run" in argv[1:]
    files = plan()
    if dry_run:
        for _, key, content_type, cache in files:
            print(f"{key:44} {content_type:32} {cache}")
        print(f"{len(files)} files; nothing uploaded (--dry-run)")
        return 0

    outputs = json.loads(aws("cloudformation", "describe-stacks", "--stack-name", STACK, "--region", REGION,
                             "--query", "Stacks[0].Outputs", "--output", "json", capture=True))
    out = {o["OutputKey"]: o["OutputValue"] for o in outputs}
    bucket, distribution = out["BucketName"], out["DistributionId"]

    listed = json.loads(aws("s3api", "list-objects-v2", "--bucket", bucket, "--query", "Contents[].Key",
                            "--output", "json", capture=True) or "null") or []
    if any(key.startswith(KEPT_PREFIXES) for _, key, _, _ in files):
        sys.exit(f"app/ must not hold files under {KEPT_PREFIXES}: that part of the bucket belongs to the tiling workflow")

    for path, key, content_type, cache in files:
        if key in LIVE_FILES and key in listed:
            print(f"kept     {key} (the scheduled job's copy)")
            continue
        aws("s3", "cp", str(path), f"s3://{bucket}/{key}", "--content-type", content_type,
            "--cache-control", cache, "--only-show-errors")
        print(f"uploaded {key}")

    listed = [key for key in listed if not key.startswith(KEPT_PREFIXES) and key not in LIVE_FILES]
    for stale in sorted(set(listed) - {key for _, key, _, _ in files}):
        aws("s3", "rm", f"s3://{bucket}/{stale}", "--only-show-errors")
        print(f"removed  {stale}")

    aws("cloudfront", "create-invalidation", "--distribution-id", distribution, "--paths", "/*",
        "--query", "Invalidation.Id", "--output", "text")
    print(f"published {len(files)} files and invalidated the CloudFront cache")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
