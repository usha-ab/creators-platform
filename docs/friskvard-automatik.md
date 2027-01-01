# Friskvårdsordrar: från köp till klippkort utan handpåläggning

Den som köper ett klippkort i Benifex (Benify) eller Epassi får kortet på mejl
av sig självt. Portalerna har inget API mot Usha; ordern kommer som mejl.

## Vägen

1. Portalen mejlar ordern till Ushas inkorg. Mejlet ligger kvar där.
2. Ett Gmail-filter vidarebefordrar det till en adress hos Cloudflare.
3. Workern `workers/friskvard-mail` skickar det oförändrat till
   `/api/internal/friskvard-order`. Svarar inte plattformen försöker Gmail igen.
4. Plattformen kontrollerar DKIM-signaturen, läser ordern, hittar kortet
   (antal klipp och exakt pris), utfärdar det och mejlar köparen.

Allt som inte stämmer på varje punkt utfärdas inte. Det visas på `/app/benify`
eller `/app/epassi` med orsak, och ägaren får en notis.

## Lägen: `FRISKVARD_AUTO` i Vercel

| Värde | Vad som händer |
| --- | --- |
| tomt eller `off` | Mejlen tas emot och slängs. Inget sparas. |
| `dry` | Mejlen läses och visas på sidorna med "hade utfärdats" eller orsaken. Inget kort, inget mejl. |
| `live` | Kort utfärdas och mejlas. |

Ett mejl som kom under `off` eller `dry` utfärdas inte av sig självt när läget
blir `live`. Utfärda det från sidan.

## Hemligheter och inställningar

| Namn | Var | Vad |
| --- | --- | --- |
| `FRISKVARD_INBOUND_SECRET` | Vercel och workern | Samma slumpvärde på båda. Saknas det svarar endpointen 401. |
| `FRISKVARD_AUTO` | Vercel | Läget ovan. |
| `FRISKVARD_ORDER_TO` | Vercel, valfri | Adressen portalerna skickar till. Byts den där måste den bytas här, annars räknas mejlen som ostyrkta. |
| `NOTIFY_OWNER_ID` | Vercel, finns | Kontot som äger korten och får notiserna. |

Mottagaradressen hos Cloudflare skrivs inte här: repot är publikt.

## Skydd

- **Falska mejl.** Portalens DKIM-signatur måste vara giltig och täcka
  avsändare, mottagare, ämne, datum och hela texten. En läckt hemlighet räcker
  alltså inte för att få ett kort.
- **Dubbletter.** En rad per order i `friskvard_orders` (unik nyckel) och ett
  unikt index på `bookings`. Samma mejl kan komma hur många gånger som helst.
- **Två köp.** Olika ordernummer ger två kort. Kunden ångrar själv ett köp som blev fel.
- **Ångerfrist, Epassi.** Räknas från när kortet utfärdas, inte från köpet, så att
  ett kort som utfärdas sent inte får en frist som redan gått ut.
- **Personuppgifter.** Köparens namn och adress nollas i `friskvard_orders` när
  ordern är hanterad. Avfärdade rader och provkörningar gallras efter 90 dagar.

## Det som inte syns av sig självt

- Slutar vidarebefordran fungera kommer inga ordrar fram, och inget larmar.
  Mejlen ligger kvar i inkorgen.
- En studs efter att mejltjänsten tagit emot kundens mejl syns inte. Hör köparen
  av sig: "Skicka mejlet igen" på sidan, där adressen också går att rätta.

## Prova ett mejl lokalt

    npx tsx scripts/friskvard/torrkor.ts <fil.eml>

Kontrollerar signaturen och läser ordern. Ingen databas, maskerad utskrift.
Lägg aldrig riktiga mejl i repot.
