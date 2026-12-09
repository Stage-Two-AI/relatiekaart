# Relatiekaart

Een kaart met je relaties die je kunt doorzoeken en aanvullen: per locatie de gegevens, de
bezoekverslagen en de actiepunten, voor meerdere gebruikers met één beheerder. Gemaakt tijdens
de AI-training van Stage Two bij Decorum op 3 december 2026.

- Zoeken op bedrijfsnaam, segment, adres en contactgegevens.
- Gegevens uit Google My Maps inlezen (KML) en weer exporteren, zodat de kaart in Google Maps
  dezelfde informatie kan houden.
- Inloggen met gebruikersnaam en wachtwoord; de eerste gebruiker wordt beheerder.

## Hoe het in elkaar zit

| Deel | Wat |
|---|---|
| `public/` | de pagina in de browser (HTML, CSS en JavaScript, met de kaart van Leaflet) |
| `src/index.js` | de servercode: een Cloudflare Worker met alles onder `/api` |
| `schema.sql`, `migrations-address.sql` | de tabellen in de database (Cloudflare D1) |
| `wrangler.jsonc` | de instellingen voor Cloudflare |

Er staan geen gegevens in deze repo: de relaties, verslagen en gebruikers staan in de database.

## In gebruik nemen

Wil je de app zelf in gebruik nemen of verder laten bouwen? Neem contact op met Stage Two:
info@stagetwo.nl.
