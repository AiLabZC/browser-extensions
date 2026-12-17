#!/usr/bin/env python3
"""Register only this extension's local host; do not modify browser preferences."""
import pathlib
import shutil
import json
import tempfile
import subprocess

root = pathlib.Path(__file__).resolve().parents[1]
installation = pathlib.Path.home() / "Library/Application Support/Ego Centered Search"
installation.mkdir(parents=True, exist_ok=True)
app_source = pathlib.Path((root / "build/native-app-path").read_text().strip())
subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app_source)], check=True)
with tempfile.TemporaryDirectory(prefix=".update-", dir=installation) as temporary:
    staged = pathlib.Path(temporary) / "Ego Search.app"
    shutil.copytree(app_source, staged)
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(staged)], check=True)
    existing = installation / "Ego Search.app"
    if existing.exists():
        existing.rename(pathlib.Path(temporary) / "previous.app")
    staged.rename(existing)
shutil.copytree(root / "extension", installation / "extension", dirs_exist_ok=True)
source = root / "build/com.egolite.centered_search.json"
host = json.loads(source.read_text())
host["path"] = str(installation / "Ego Search.app/Contents/MacOS/EgoSearch")
for relative in ("Google/Chrome/NativeMessagingHosts",):
    destination = pathlib.Path.home() / "Library/Application Support" / relative
    destination.mkdir(parents=True, exist_ok=True)
    target = destination / source.name
    target.write_text(json.dumps(host, indent=2, ensure_ascii=False) + "\n")
    print(f"Registered: {target}")
# Remove only registrations created by earlier versions of this installer.
for relative in ("Citro Labs/ego lite/NativeMessagingHosts", "Chromium/NativeMessagingHosts"):
    previous = pathlib.Path.home() / "Library/Application Support" / relative / source.name
    if previous.exists():
        previous_host = json.loads(previous.read_text())
        if previous_host.get("allowed_origins") == host["allowed_origins"] and previous_host.get("name") == host["name"]:
            previous.unlink()
print(f"Load extension: {installation / 'extension'}")
