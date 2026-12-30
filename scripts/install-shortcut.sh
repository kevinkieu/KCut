#!/usr/bin/env bash
# Install a user-level KCut desktop shortcut + icons for the unpacked build
# (no sudo required). Usage: scripts/install-shortcut.sh [path-to-kcut-binary]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="${1:-$ROOT/release/linux-unpacked/kcut}"
ICON_DIR="$ROOT/build/icons"

if [ ! -x "$APP" ]; then
  echo "KCut executable not found: $APP" >&2
  echo "Run 'npm run pack' first (or pass the binary path as an argument)." >&2
  exit 1
fi

APPS_DIR="$HOME/.local/share/applications"
ICONS_DIR="$HOME/.local/share/icons/hicolor"
mkdir -p "$APPS_DIR"

for size in 48 64 128 256 512; do
  src="$ICON_DIR/${size}x${size}.png"
  [ -f "$src" ] || continue
  dest_dir="$ICONS_DIR/${size}x${size}/apps"
  mkdir -p "$dest_dir"
  cp "$src" "$dest_dir/kcut.png"
done

cat > "$APPS_DIR/kcut.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=KCut
Comment=Dựng video gọn nhẹ cho Linux Mint
Exec=$APP %U
Icon=kcut
Terminal=false
Categories=AudioVideo;Video;GTK;
StartupNotify=true
StartupWMClass=kcut
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q "$HOME/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

echo "Installed $APPS_DIR/kcut.desktop -> $APP"
