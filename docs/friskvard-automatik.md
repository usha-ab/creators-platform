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
  ett kort som utfärdas sent inte får en frist som redan gått ut. Det gäller även
  kort som bekräftas för hand på `/app/epassi`. `bookings.created_at` är därför
  utfärdandedagen för Epassi-kort. Köpdagen finns i `friskvard_orders.purchased_at`
  (bara automatiken) och hos Epassi.
- **Bekräftelsemejlet.** Bär pris, säljare, ångerrätt och reklamation enligt
  juristens texter, i båda vägarna. Svenska när köparens språk är okänt.
- **Personuppgifter.** Köparens namn och adress nollas i `friskvard_orders` när
  ordern är hanterad. Alla rader som inte blev ett kort (avfärdade, provkörda,
  väntande och fastnade) raderas 90 dagar efter senaste ändring.

## Larm om ordermejlen slutar komma fram

Det kan gå veckor mellan köpen, så tystnad säger ingenting. I stället skickar
plattformen ett eget kontrollmejl samma väg som ordrarna, varje morgon kl. 7.
Kl. 9 kontrolleras att det kom fram. Annars mejlar `usha-cron` sitt vanliga
larm ("Cron: 1 jobb misslyckades"), och upprepar det varje morgon tills det är
lagat. Ett avbrott märks alltså inom ungefär ett dygn.

Larmet sätts på i den här ordningen:

1. Deploya båda workerna: `workers/friskvard-mail` och `workers/cron`.
2. Lägg kontrollmejlet i **samma** Gmail-filter som vidarebefordrar ordrarna,
   inte i ett eget. Då märks det också om filtret försvinner. Fältet "Har orden":

       {from:fps@benify.com (from:noreply@epassi.se -subject:verifikationskod) (from:noreply@usha.se subject:Friskvardskontroll)}

   Välj Vidarebefordra och "Skicka aldrig till skräppost".
3. Valfritt: ett andra filter på `subject:Friskvardskontroll` som arkiverar
   kontrollmejlet och markerar det som läst.
4. Nästa dag efter kl. 9 ska `/api/cron/friskvard-heartbeat?task=check` svara
   `"state":"ok"`. I provläge svarar den `not_set_up`, utan larm, tills det
   första mejlet kommit. I skarpt läge larmar den även då.

| Fångas | Fångas inte |
| --- | --- |
| Vidarebefordran avstängd eller filtret borttaget | En portal byter avsändaradress eller slutar mejla |
| Cloudflare-adressen eller workern trasig | Portalernas del av filtret ändrad, men inte kontrollmejlets |
| Fel hemlighet, plattformen eller databasen nere | En enskild order som fastnar i skräpposten |
| Resend skickar inte | `usha-cron` själv nere: då går inga larm alls |

Ändrar en portal mejlets innehåll eller signatur kommer mejlet fram men stannar
på sidan med orsak, och ägaren får en notis som vanligt.

Vid larm: titta i Gmail att filtret och vidarebefordran finns kvar, sedan i
loggen för `usha-friskvard-mail`. Ordrarna ligger kvar i inkorgen och kan
utfärdas för hand under tiden.

## Före skarpt läge

- Telefonnumret saknas. Det skrivs in på ett ställe, `COMPANY_PHONE` i
  `src/lib/company.ts`, och hamnar då i säljarraden i båda mejlen på alla språk.
  Tills dess visas ingenting. Distansavtalslagen 2 kap. 2 § kräver det.
- Kontrollmejlet ska ha kommit fram minst en gång (ovan).
- Epassis svar om hur ett köp krediteras efter dag 7, och att Cloudflare-kontot
  står på Usha AB.

## Det som inte syns av sig självt

- En order som väntar på en människa raderas efter 90 dagar, även om ingen rört
  den. Notisen går bara en gång.
- En studs efter att mejltjänsten tagit emot kundens mejl syns inte. Hör köparen
  av sig: "Skicka mejlet igen" på sidan, där adressen också går att rätta.

## Prova ett mejl lokalt

    npx tsx scripts/friskvard/torrkor.ts <fil.eml>

Kontrollerar signaturen och läser ordern. Ingen databas, maskerad utskrift.
Lägg aldrig riktiga mejl i repot.
