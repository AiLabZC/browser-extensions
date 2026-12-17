#!/usr/bin/env python3
"""Build the local native panel and a stable-ID unpacked extension."""
import base64
import hashlib
import json
import pathlib
import plistlib
import shutil
import subprocess
import tempfile
import platform
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
BUILD = ROOT / "build"
BUILD.mkdir(parents=True, exist_ok=True)
# Documents may be managed by File Provider, which reattaches FinderInfo during
# signing. Build the app in the local cache so signatures remain reproducible.
APP = pathlib.Path.home() / "Library/Caches/Ego Centered Search/Build/Ego Search.app"
CONTENTS = APP / "Contents"
for directory in (CONTENTS / "MacOS", CONTENTS / "Resources"):
    directory.mkdir(parents=True, exist_ok=True)

manifest_path = ROOT / "extension/manifest.json"
manifest = json.loads(manifest_path.read_text())
if "key" not in manifest:
    with tempfile.TemporaryDirectory() as temporary:
        key_file = pathlib.Path(temporary) / "key.pem"
        subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", str(key_file)], check=True, capture_output=True)
        public = subprocess.check_output(["openssl", "pkey", "-in", str(key_file), "-pubout", "-outform", "DER"])
    manifest["key"] = base64.b64encode(public).decode()
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
extension_id = "".join(chr(ord("a") + int(n, 16)) for n in hashlib.sha256(base64.b64decode(manifest["key"])).hexdigest()[:32])
(BUILD / "extension-id").write_text(extension_id + "\n")

info = {"CFBundleIdentifier": "com.egolite.centered-search.panel", "CFBundleName": "Ego Search",
        "CFBundleDisplayName": "Ego 居中搜索栏", "CFBundleExecutable": "EgoSearch",
        "CFBundlePackageType": "APPL", "CFBundleShortVersionString": manifest["version"],
        "LSUIElement": True, "NSHighResolutionCapable": True,
        "LSMinimumSystemVersion": "13.0"}
with (CONTENTS / "Info.plist").open("wb") as stream:
    plistlib.dump(info, stream)
shutil.copyfile(ROOT / "native/Panel.html", CONTENTS / "Resources/Panel.html")
shutil.copyfile(ROOT / "extension/input-model.js", CONTENTS / "Resources/input-model.js")
shutil.copyfile(ROOT / "extension/candidates.js", CONTENTS / "Resources/candidates.js")
shutil.copytree(ROOT / "native/icons", CONTENTS / "Resources/icons", dirs_exist_ok=True)
if (ROOT / "native/fonts").exists():
    shutil.copytree(ROOT / "native/fonts", CONTENTS / "Resources/fonts", dirs_exist_ok=True)
shutil.copyfile(ROOT / "native/chat-view.js", CONTENTS / "Resources/chat-view.js")
shutil.copyfile(ROOT / "node_modules/morphdom/dist/morphdom-umd.min.js", CONTENTS / "Resources/morphdom.min.js")
shutil.copyfile(ROOT / "node_modules/morphdom/LICENSE", CONTENTS / "Resources/morphdom-LICENSE.txt")
shutil.copyfile(ROOT / "node_modules/dompurify/dist/purify.min.js", CONTENTS / "Resources/purify.min.js")
shutil.copyfile(ROOT / "node_modules/dompurify/LICENSE", CONTENTS / "Resources/DOMPurify-LICENSE.txt")
if "--resources-only" not in sys.argv or not (CONTENTS / "MacOS/EgoSearch").exists():
    subprocess.run(["xcrun", "swiftc", "-swift-version", "5", "-target", f"{platform.machine()}-apple-macosx13.0", "-O", "-whole-module-optimization", "-framework", "AppKit", "-framework", "WebKit", "-framework", "SystemConfiguration",
                    str(ROOT / "native/main.swift"), "-o", str(CONTENTS / "MacOS/EgoSearch")], check=True)
subprocess.run(["xattr", "-cr", str(APP)], check=True)
subprocess.run(["codesign", "--force", "--sign", "-", str(APP)], check=True)
subprocess.run(["codesign", "--verify", "--deep", "--strict", str(APP)], check=True)
(BUILD / "native-app-path").write_text(str(APP) + "\n")
host = {"name": "com.egolite.centered_search", "description": "Ego Lite 居中搜索栏",
        "path": str(CONTENTS / "MacOS/EgoSearch"), "type": "stdio",
        "allowed_origins": [f"chrome-extension://{extension_id}/"]}
(BUILD / "com.egolite.centered_search.json").write_text(json.dumps(host, indent=2, ensure_ascii=False) + "\n")
print(f"Built: {APP}\nExtension ID: {extension_id}")
