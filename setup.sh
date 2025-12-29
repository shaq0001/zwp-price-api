#!/bin/bash

# 1. Define Variables
KV_NAME="PRICES_KV"
CONFIG_FILE="wrangler.toml"

echo "🚀 Starting Cloudflare KV Setup for '$KV_NAME'..."

# 2. Check if logged in
if ! npx wrangler whoami > /dev/null 2>&1; then
    echo "❌ You are not logged in. Please run 'npx wrangler login' first."
    exit 1
fi

# 3. Create the Namespace and capture the ID
# We use grep/sed to extract just the ID from the output
echo "📦 Creating KV Namespace..."
OUTPUT=$(npx wrangler kv namespace create "$KV_NAME")
KV_ID=$(echo "$OUTPUT" | grep -o 'id = "[^"]*"' | cut -d '"' -f 2)

if [ -z "$KV_ID" ]; then
    echo "❌ Failed to create KV Namespace or retrieve ID."
    echo "$OUTPUT"
    exit 1
fi

echo "✅ Success! Generated KV ID: $KV_ID"

# 4. Check if wrangler.toml exists
if [ ! -f "$CONFIG_FILE" ]; then
    echo "⚠️  $CONFIG_FILE not found. Creating a basic one..."
    echo "name = \"crypto-price-fetcher\"" > "$CONFIG_FILE"
    echo "main = \"src/index.js\"" >> "$CONFIG_FILE"
    echo "compatibility_date = \"$(date +%Y-%m-%d)\"" >> "$CONFIG_FILE"
    echo "" >> "$CONFIG_FILE"
fi

# 5. Append/Update the Config
# This purely appends. For more complex updating, manual editing is safer.
echo "" >> "$CONFIG_FILE"
echo "# --- Automated KV Setup ---" >> "$CONFIG_FILE"
echo "[[kv_namespaces]]" >> "$CONFIG_FILE"
echo "binding = \"$KV_NAME\"" >> "$CONFIG_FILE"
echo "id = \"$KV_ID\"" >> "$CONFIG_FILE"

echo "🎉 Configuration updated in $CONFIG_FILE"
echo "👉 You can now run: npx wrangler deploy"
