#!/bin/sh
set -eu

# This image is specific to the Paris staging app and its linked PostgreSQL add-on.
if [ "${APP_ID:-}" != app_cab76311-7860-480f-b5dd-d825f638108a ]; then
  echo "Cette image exige l'application Clever Cloud de préproduction." >&2
  exit 1
fi
: "${POSTGRESQL_ADDON_URI:?PostgreSQL de recette absent}"
: "${APP_KEYS:?Clés de préproduction absentes}"
: "${JWT_SECRET:?JWT_SECRET absent}"
: "${ADMIN_JWT_SECRET:?ADMIN_JWT_SECRET absent}"
: "${API_TOKEN_SALT:?API_TOKEN_SALT absent}"
: "${TRANSFER_TOKEN_SALT:?TRANSFER_TOKEN_SALT absent}"
: "${ENCRYPTION_KEY:?ENCRYPTION_KEY absent}"
export DATABASE_CLIENT=postgres DATABASE_URL="$POSTGRESQL_ADDON_URI" MBC_SITES_DATABASE_URL="$POSTGRESQL_ADDON_URI"
export DATABASE_POOL_MIN=0 DATABASE_POOL_MAX=3
export CRON_ENABLED=false MBC_PREPROD=true MBC_SITES_TRUST_PROXY=true MBC_SITES_PUSH_ENABLED=false
export MBC_SITES_ORIGIN=https://app-cab76311-7860-480f-b5dd-d825f638108a.cleverapps.io
if [ -n "${PROCONNECT_CLIENT_ID:-}" ]; then
  # Integration ProConnect client: the editor signs in through the app's callback on this staging host.
  : "${PROCONNECT_CLIENT_SECRET:?Secret ProConnect absent}"
  export PROCONNECT_DOMAIN="${PROCONNECT_DOMAIN:-fca.integ01.dev-agentconnect.fr}"
  export PROCONNECT_REDIRECT_URI_HTTPS="$MBC_SITES_ORIGIN/api/auth/proconnect/callback"
else
  export PROCONNECT_DOMAIN="${MBC_SITES_ISSUER:-https://identity.invalid}"
fi
export MBC_SITES_ENABLED=true MBC_SITES_STRAPI_MOBILE=true
if [ -n "${MBC_SITES_CLIENT_ID:-}${MBC_SITES_CLIENT_SECRET:-}${MBC_SITES_ISSUER:-}" ]; then
  : "${MBC_SITES_CLIENT_ID:?Client ProConnect incomplet}"
  : "${MBC_SITES_CLIENT_SECRET:?Client ProConnect incomplet}"
  : "${MBC_SITES_ISSUER:?Client ProConnect incomplet}"
fi
node multisite/provision.cjs init
exec node node_modules/@strapi/strapi/bin/strapi.js start
