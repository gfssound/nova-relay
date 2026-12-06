#!/bin/bash
# Build the Windows app: out/Nova-Relay-<version>-Windows.zip (Dec 6, 2026; Ferris: "Windows app").
# Runs on GitHub's Windows machines (release.yml, job windows, Git Bash). The zip holds:
#   Nova Relay/                    Electron 33.2.1 renamed to Nova Relay.exe, with the app inside resources/app
#   READ ME FIRST.txt, Install shortcuts.bat, Nova Relay User Manual.pdf
# The window is the same one as the Linux AppImage (linuxbuild/desktop/main.js). Serial ports go through the
# serialport package (prebuilt for Windows, N-API, so Electron's own Node loads it; no compiler needed).
# Electron comes from its official GitHub releases, checked against the published checksums.
#   NOVA_APP_STAGE=pkg/app-<v> bash tools/build_windows.sh     (the signed app folder from the update zip)
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
STAGE="${NOVA_APP_STAGE:?set NOVA_APP_STAGE to the signed app folder}"
V="$(node -p "require('./$STAGE/package.json').version")"
EV="33.2.1"
DL="$ROOT/winbuild/dl"; mkdir -p "$DL"
EB="https://github.com/electron/electron/releases/download/v$EV"
ZIP="electron-v$EV-win32-x64.zip"
[ -f "$DL/SHASUMS256-$EV.txt" ] || curl -fsSL "$EB/SHASUMS256.txt" -o "$DL/SHASUMS256-$EV.txt"
[ -f "$DL/$ZIP" ] || curl -fsSL "$EB/$ZIP" -o "$DL/$ZIP"
want="$(grep " \*\?$ZIP\$" "$DL/SHASUMS256-$EV.txt" | cut -d' ' -f1)"; got="$(sha256sum "$DL/$ZIP" | cut -d' ' -f1)"
[ -n "$want" ] && [ "$want" = "$got" ] || { echo "$ZIP doesn't match Electron's checksum"; rm -f "$DL/$ZIP"; exit 1; }

B="$ROOT/winbuild/build"; rm -rf "$B"; mkdir -p "$B/Nova Relay"
AD="$B/Nova Relay"
(cd "$AD" && 7z x -bso0 -bsp0 -y "$DL/$ZIP")
rm -f "$AD/resources/default_app.asar"
mv "$AD/electron.exe" "$AD/Nova Relay.exe"
APP="$AD/resources/app"; mkdir -p "$APP/server"
cp linuxbuild/desktop/main.js "$APP/"
printf '{\n  "name": "nova-relay-desktop",\n  "productName": "Nova Relay",\n  "version": "%s",\n  "main": "main.js"\n}\n' "$V" > "$APP/package.json"
cp "$STAGE/public/icon-512.png" "$APP/icon.png"
cp -R "$STAGE/." "$APP/server/"
cp winbuild/nova-remote.ico "$AD/nova-remote.ico"

# The serial-port library, beside the server (the app's own copy finds it there; updates find it through
# NOVA_NODE_MODULES, set by main.js). --ignore-scripts: its install step would only look for the prebuilt files.
(cd "$APP/server" && npm install --no-save --no-package-lock --no-audit --no-fund --ignore-scripts --omit=dev serialport@12)
[ -d "$APP/server/node_modules/@serialport/bindings-cpp/prebuilds/win32-x64" ] || { echo "serialport has no Windows build"; exit 1; }

# Icon and name on the .exe (Explorer, taskbar, Task Manager).
mkdir -p "$B/tools"
(cd "$B/tools" && npm install --no-save --no-package-lock --no-audit --no-fund rcedit@4 >/dev/null)
(cd "$AD" && node -e '
const m = require(process.argv[1]); const rcedit = m.rcedit || m.default || m; const v = process.argv[2];
rcedit("Nova Relay.exe", { icon: "nova-remote.ico", "file-version": v, "product-version": v,
  "version-string": { ProductName: "Nova Relay", FileDescription: "Nova Relay", CompanyName: "gfssound", OriginalFilename: "Nova Relay.exe", InternalName: "Nova Relay" } })
  .then(() => console.log("exe: icon and name set"), e => { console.error(e); process.exit(1); });' "$(cygpath -w "$B/tools/node_modules/rcedit")" "$V")

# Check on this machine: Electron's Node loads the serial library and the server answers.
(cd "$AD" && ELECTRON_RUN_AS_NODE=1 "./Nova Relay.exe" -e '
const { SerialPort } = require("./resources/app/server/node_modules/serialport");
SerialPort.list().then(l => console.log("serialport loads; ports here:", l.length), e => { console.error(e); process.exit(1); });')
DATA="$B/check-data"; mkdir -p "$DATA"
(cd "$APP/server" && ELECTRON_RUN_AS_NODE=1 NOVA_NODE_MODULES="$(cygpath -w "$APP/server/node_modules")" "$AD/Nova Relay.exe" server.js --port 8099 --no-open --local --no-auto --data "$(cygpath -w "$DATA")" > "$B/check.log" 2>&1) &
ok=""
for i in $(seq 1 40); do sleep 0.5; if s="$(curl -fsS http://127.0.0.1:8099/api/status 2>/dev/null)"; then ok=1; break; fi; done
taskkill //F //IM "Nova Relay.exe" >/dev/null 2>&1 || true
cat "$B/check.log"
[ -n "$ok" ] || { echo "The server didn't answer"; exit 1; }
echo "$s" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const j=JSON.parse(d);console.log("server answers: version",j.version);if(j.version!==process.argv[1])process.exit(1);})' "$V"
rm -rf "$DATA" "$B/check.log"

cp "winbuild/READ ME FIRST.txt" "winbuild/Install shortcuts.bat" "$B/"
sed -i 's/\r*$/\r/' "$B/READ ME FIRST.txt" "$B/Install shortcuts.bat"   # Windows line endings (a .bat needs them)
PARTS=("Nova Relay" "READ ME FIRST.txt" "Install shortcuts.bat")
if [ -f "$STAGE/public/manual.pdf" ]; then cp "$STAGE/public/manual.pdf" "$B/Nova Relay User Manual.pdf"; PARTS+=("Nova Relay User Manual.pdf"); fi
mkdir -p "$ROOT/out"; OUT="$ROOT/out/Nova-Relay-$V-Windows.zip"; rm -f "$OUT"
(cd "$B" && 7z a -tzip -mx=7 -bso0 -bsp0 "$OUT" "${PARTS[@]}")
echo "$(basename "$OUT")  $(du -h "$OUT" | cut -f1)"
