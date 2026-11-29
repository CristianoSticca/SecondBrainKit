#!/usr/bin/env python3
"""Block personal data before it reaches the public repository.

Scans the files tracked by Git (or the paths given) for:
  - built-in patterns: e-mail addresses, home-folder paths with a user name, common token formats;
  - your own terms, one per line, in local/privacy-terms.txt (ignored by Git): names,
    company domains, project names you never want published.

Exit code 1 when something is found. Use it before every commit, and in CI.
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TERMS_FILE = ROOT / "local" / "privacy-terms.txt"
SKIP_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp4", ".ico", ".pdf", ".woff", ".woff2"}
SKIP_FILES = {"LICENSE", "package-lock.json"}
ALLOWED_EMAIL = re.compile(r"@(example\.(com|org)|users\.noreply\.github\.com|anthropic\.com)$", re.I)
PATTERNS = {
    "e-mail address": re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"),
    "home path with a user name": re.compile(r"(/Users/|/home/|C:\\\\Users\\\\)(?!<|\{|\$|user\b|runner\b|you\b)[A-Za-z0-9._-]+"),
    "GitHub token": re.compile(r"\b(ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}"),
    "API key": re.compile(r"\b(sk-[A-Za-z0-9-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})"),
    "private key": re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
}


def tracked_files() -> list[Path]:
    out = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                         cwd=ROOT, capture_output=True, check=True).stdout
    return [ROOT / p for p in out.decode().split("\0") if p]


def load_terms() -> list[str]:
    if not TERMS_FILE.exists():
        return []
    return [t.strip() for t in TERMS_FILE.read_text(encoding="utf-8").splitlines()
            if t.strip() and not t.startswith("#")]


def scan(paths: list[Path], terms: list[str]) -> list[str]:
    findings = []
    term_res = [(t, re.compile(r"(?<![A-Za-z0-9])" + re.escape(t) + r"(?![A-Za-z0-9])", re.I)) for t in terms]
    for path in paths:
        if path.suffix.lower() in SKIP_SUFFIXES or path.name in SKIP_FILES or not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        rel = path.relative_to(ROOT) if path.is_relative_to(ROOT) else path
        for n, line in enumerate(text.splitlines(), 1):
            for label, rx in PATTERNS.items():
                for m in rx.finditer(line):
                    if label == "e-mail address" and ALLOWED_EMAIL.search(m.group(0)):
                        continue
                    if "must_never_leak" in line:
                        continue  # deliberately fake secrets used by tests
                    findings.append(f"{rel}:{n}: {label}")
            for term, rx in term_res:
                if rx.search(line):
                    findings.append(f"{rel}:{n}: private term ({term[:2]}…)")
    return findings


def main(argv: list[str]) -> int:
    paths = [Path(a).resolve() for a in argv] if argv else tracked_files()
    terms = load_terms()
    findings = scan(paths, terms)
    for f in findings:
        print(f)
    note = f"{len(terms)} private terms" if terms else "no local/privacy-terms.txt, built-in patterns only"
    if findings:
        print(f"\n{len(findings)} finding(s) ({note}). Remove them before committing.")
        return 1
    print(f"Privacy check passed ({note}).")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
