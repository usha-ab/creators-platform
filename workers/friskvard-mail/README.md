# usha-friskvard-mail

Tar emot ordermejlen från Benifex och Epassi (vidarebefordrade av Gmail) och
skickar dem oförändrade till plattformen. Helheten: `docs/friskvard-automatik.md`.

## Hemlighet

    npx wrangler secret put FRISKVARD_INBOUND_SECRET   # samma som i Vercel

## Deploy

    npm install && npm run typecheck && npm run deploy

Koppla sedan en adress till workern i Cloudflare: Email, Email Routing, Routing
rules, "Send to a Worker". Skriv inte adressen i repot.

## Gmails bekräftelsekod

När vidarebefordran läggs upp skickar Gmail en kod till adressen. Kör
`npx wrangler tail` innan; koden står i mejltexten som loggas.
