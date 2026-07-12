#!/bin/bash
# package-extension.sh — Creates a clean ZIP for Chrome Web Store submission

EXTENSION_NAME="nexbotx-leads-generator"
VERSION=$(node -p "require('./manifest.json').version")
OUTPUT="${EXTENSION_NAME}-v${VERSION}.zip"

# Remove old package
rm -f "$OUTPUT"

# Create ZIP excluding dev-only files
zip -r "$OUTPUT" . \
  -x ".git/*" \
  -x "node_modules/*" \
  -x ".env" \
  -x "*.map" \
  -x "package-extension.sh" \
  -x "CHROMEWEBSTORE.md" \
  -x "package.json" \
  -x "package-lock.json" \
  -x ".DS_Store" \
  -x "Thumbs.db" \
  -x "create-icons.js"

echo "Packaged successfully: $OUTPUT ($(du -h "$OUTPUT" | cut -f1))"
