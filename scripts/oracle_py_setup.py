"""Set up the unchanged IAB buyer-agent DealsClient as an independent contract-test client (Phase 4).

Creates the gitignored virtual environment .oracle-py/ and installs exact pins (published before 2026-10-11) as binary
wheels only, with no dependency resolution: no build scripts run and nothing unpinned is fetched. The buyer-agent and
iab-agentic-primitives code itself is read from the hash-verified checkouts under handoff/reference_sources; it is
never installed. Run: python -I scripts/oracle_py_setup.py
"""

import json
import subprocess
import sys
import venv
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / ".oracle-py"
PINS = [
    "pydantic==2.14.1", "pydantic-core==2.50.1", "typing-extensions==4.16.0", "annotated-types==0.8.0", "typing-inspection==0.4.4",
    "httpx==0.28.1", "httpcore==1.0.9", "anyio==4.15.1", "idna==3.20", "certifi==2026.7.22", "h11==0.16.0", "sniffio==1.3.1",
]

venv.EnvBuilder(with_pip=True, clear=True).create(OUT)
python = OUT / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
subprocess.run([str(python), "-I", "-m", "pip", "install", "--disable-pip-version-check", "--only-binary", ":all:", "--no-deps", *PINS], check=True)
# Verify: the unchanged client and its models load from the pinned checkouts. Only then is the setup marked verified;
# the contract test fails (not skips) on a setup that exists without this marker (R2-12).
check = subprocess.run([str(python), "-I", str(ROOT / "tests" / "oracle" / "iab_buyer_driver.py"), str(ROOT), "--check"], capture_output=True, text=True)
if check.returncode != 0 or check.stdout.strip() != "ok":
    sys.exit(f"buyer contract client setup FAILED: {(check.stderr or check.stdout).strip()[-2000:]}")
(OUT / "VERIFIED.json").write_text(json.dumps({"pins": PINS}), encoding="utf-8")
print(f"buyer contract client ready and verified: {python}")
