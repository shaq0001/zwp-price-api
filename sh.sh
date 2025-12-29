# 1. Create a folder
mkdir crypto-price-api
cd crypto-price-api

# 2. Initialize a new generic project
npm init -y

# 3. Install Cloudflare Wrangler CLI locally
npm install wrangler --save-dev

wait -5

npx wrangler login

npx wrangler kv:namespace create PRICES_KV

npx wrangler deploy
