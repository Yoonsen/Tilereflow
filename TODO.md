# Tilereflow — Handover, Arkitektur & Veikart (TODO)

## 1. Prosjektoversikt & Formål
**Tilereflow** er en klientbasert nettleserapplikasjon som gjør skannede bøker, dokumenter, mobilbilder av pocketbøker og IIIF-bilder lesbare på mobil og for svaksynte – **helt uten OCR**.

I stedet for tradisjonell panorering/zooming segmenterer appen tekstlinjer og enkeltord direkte fra pikslene, vektoriserer dem med sub-piksel Marching Squares + Chaikin-glatting, og flyter ordene om som responsive `<canvas>`-brikker (`flex-wrap`).

### Hovedmålgrupper
1. **Mobillesere av skannet tekst & IIIF-arkivmateriale (bl.a. Nasjonalbiblioteket / NB.no):** Slipper horisontal scrolling på smale skjermer.
2. **Svaksynte:** Kan forstørre ordene som skarpe vektorfigurer med justerbar blekkfylde, høykontrast (mørk modus) og valgfri linjeavstand uten pikselering.

---

## 2. Arkitektur & Kjerneflyt (`index.html`, `styles.css`, `app.js`, `version.json`)

### Innlasting & IIIF-integrasjon
- Støtter direkte bildeopplasting, innliming fra utklippstavle (`Ctrl/Cmd+V`), NB.no URN-er (`URN:NBN:no-nb_digibok_...`), IIIF Presentation-manifester og IIIF Image API-URLer.
- Spør NB.no Katalog API (`api.nb.no/catalog/v1/items`) om tilgang og henter sidemanifest.
- **RAM-cache & Prefetching:** `pageImageCache` (maks 14 sider) forhåndslaster neste 2 sider og forrige side i bakgrunnen for umiddelbar sideblading.
- **Tapsfri rotasjon (Deskew):** `rawMasterCanvas` holder på urotert originalbilde slik at manuell og automatisk oppretting (`autoDetectSkewAngle` via horisontal projeksjonsvarians) aldri forringer bildekvaliteten.

### Bildeanalyse & Segmentering (`runSegmentationAndRender`)
1. **Lokal adaptiv terskel via 2D Integral Image (Summed-Area Table) + Papir-forankret Otsu:**
   - Beregner en 2D Summed-Area Table (`state.integralGray`) over bildet på < 2 ms, slik at hver piksel sammenlignes med gjennomsnittlig lokal papirlysstyrke i et `35×35 px` vindu (`localMean`).
   - Dermed håndteres mørke skygger inn mot bokryggen (*gutter shadow* på pocketbøker) og ujevn mobilbelysning sømløst, samtidig som `state.normalizedGray` normaliserer bakgrunnen til jevn papirverdi før Marching Squares-tracing!
2. **Automatisk tekstblokk-deteksjon (`autoDetectTextBlockCrop`):**
   - Skreller automatisk bort svarte skannekanter / mørke bokrammer langs ytterkantene av bildet og finner tekstsatsens faktiske yttergrenser.
3. **Horisontal & Vertikal projeksjon:**
   - Finner sammenhengende tekstlinjer (`rowCounts`), beregner blekk-tyngdepunkt (`yCore`) for felles baseline, oppdager avsnittsskift og skiller kerning fra ordmellomrom.

### Vektor-tracing & Rendering (`drawWordTokenCanvas`)
- **4 visningsalgoritmer (`traceMode`):** `vector` (standard), `superres` (3× Bicubic Catmull-Rom), `raw` (1×), og `wireframe` (debug med kontrollpunkter).
- **Marching Squares + Chaikin Corner-Cutting:**
  - Polstrer hvert ord med 1 px papirverdi (255) for garantert lukkede konturer og bruker `ctx.fill("evenodd")` for indre hull (`o`, `e`, `a`, `b`, `d`, `g`).
  - Har sikkerhetsgrenser (`segments.length > 3600` reduserer Chaikin til 1 steg; `> 9000` avbryter) for å hindre frys på illustrasjoner/segl.
- **Smart Auto-Flow (`evaluateSmartLineFlow`):**
  - Måler 85-persentil originallinjebredde (`baseNaturalLineWordSum`). Hvis linjen får plass i vinduet, beholdes bokens originale linjeskift (`preserve-original-lines`). Ved zoom eller smal mobilskjerm bytter den sømløst til kontinuerlig flyt (`continuous-liquid-flow`).

---

## 3. Veikart & Status

### ✅ Fullført i v1.4 – v1.7
- [x] To-delt visning: **Bibliotek** (kuraterte bøker + direkte søk mot NB.no Public Domain) og **Fullskjerms leser** med tidsstyrte flytende HUD-piller (`← Bibliotek` og `Aa Utseende`).
- [x] Nytt **SVG-favicon** (piksler som flyter) (`favicon.svg`).
- [x] Smart linjebryting (`Auto`): Beholder original linjelengde når skjermen har plass, og går automatisk over i fri flyt ved forstørrelse.
- [x] Papir-forankret Otsu-terskel + kontur-sikring mot frys på tittelsider (som Amalie Skrams *Sommer*).
- [x] **Fase 1.1: Lokal adaptiv terskel (2D Integral Image / Summed-Area Table)** for bokrygg-skygger (*gutter shadow*) og ujevn belysning på pocketbøker.
- [x] **Fase 1.2: Automatisk tekstblokk-deteksjon (Auto-beskjæring)** som skreller bort mørke skannekanter og bokrygg-striper + egen `✨ Auto-beskjær`-knapp i utsnittspanelet.
- [x] **Fler-signals avsnittsgjenkjenning (v1.6.0):** Kombinerer 1) ekstra vertikal linjeavstand, 2) første-linjes innrykk i klassisk boksats (`> 0.65 × linjehøyde` fra venstremarg), og 3) kort avslutningslinje på foregående linje (`> 14 %` før høyremarg), med visuelt innrykk på nye avsnitt.
- [x] **Geometrisk orddeling og bindestrek-sammensying (v1.6.0 – v1.6.1):** Gjenkjenner bindestrek (`-` / `=`) ved linjeslutt via streng horisontal pikselgeometri (`inkH <= 24 %` av linjehøyden, `runW >= 1.3 × inkH`, sentrert rundt x-høyden `yCore`), trimmer bort bindestreken og syr sammen `Fyr-` + `direktøren` til ett udelelig ord (`Fyrdirektøren`) i fri flyt!
- [x] **Fase 1.3 – Per-ord Baseline- & Helnings-alignment («De-jagg» når linje $N$ møter linje $N+1$, v1.7.0):**
  - Beregner hvert ords eget x-høyde-tyngdepunkt og tilpasser en Gaussisk-vektet lokal lineær regresjon (LOESS) langs linjen for å finne ordets lokale grunnlinje `yCoreLocal` og lokale helning `localSlope`.
  - Klipper ut hvert ord sentrert rundt sin lokale `yCoreLocal` og retter opp ordets helning til $0^\circ$ med rask vertikal skjæring (*vertical shear* med bilineær vertikal interpolasjon) direkte i `extractWordScalarField` (< 0,3 ms per side). Dermed møtes siste ord på linje $N$ og første ord på linje $N+1$ snorrett i CSS Flexbox!
  - Viser den tilpassede lokale grunnlinjekurven som en stiplet gull-linje i `✂️ Utsnitt & Skjevhet`-inspektøren, og kan skrus av/på under `▸ LAB` (`Lokal grunnlinje & helning (De-jagg)`).

- [x] **v1.8.0 – Renere linjeskift og sikrere orddeling:**
  - Mørke sidekanter/bokrygg og støv i margen maskeres via vertikal projeksjon over hele siden (smale blekkblokker > 1,5 linjehøyder utenfor tekstsatsen), så de ikke blir egne «ord» (vertikale streker) ytterst på linjene.
  - Frittstående støvkorn (< 0,8 % av linjehøyden² i blekkpiksler) droppes.
  - Tynne bånd rett under en linje (avkuttede underlengder) slås sammen med linjen over i stedet for å bli en egen linje.
  - Bindestrek må ligge midt i x-høyden (målt over de siste ~6 linjehøydene av linjen); armen på «r» og øret på «g» avvises. Dobbel/skrå frakturbindestrek (⸗) gjenkjennes og fjernes helt.
  - Skjæringen (de-jagg) dreier rundt samme kolonne også når bindestreken er kuttet bort; leseren midtstiller ordbrikkene (`align-items: center`).
  - Testet på Sult s. 12–18, 40, 50, 51, 81, 120, 150, 151, 200, 250, 300 og de fire andre bøkene i biblioteket: alle sammensydde ord riktige, ingen falske.

- [x] **v1.9.0 – Utklipp etter målt grunnlinje:** Grunnlinjen (underkanten av x-høyden, persentilmetoden) måles i overlappende vinduer på ~4 linjehøyder langs hver linje; avvikende vinduer forkastes, og en lokal vektet rett linje gir grunnlinje og helning per ord. Utklippene legges etter denne i stedet for ordets eget blekktyngdepunkt (som er reserve). Målt med `D.measure()` på 17 sider i fem bøker: ordpar med ≥ 3 px avvik ved linjeskift 18,4 % → 10,9 % (innenfor linjene uendret ~14 %, som er målestøyen). Inspektørens stiplede kurve viser nå selve grunnlinjen.

- [x] **v1.10.0 – Forenklet Aa-meny:** Tekststørrelse, én glider «Boksiden ↔ Renset tekst», fire fargevalg (Papir/Hvit/Sepia/Natt), strektykkelse, kant skarp ↔ myk og linjeavstand. Linjebryting, ordskille og LAB under «Flere valg». Hvert ord er to canvas oppå hverandre (`.word-orig` + `.word-ink`); glideren og kantmykheten er bare CSS-variabler (`--orig-opacity`, `--ink-opacity`, `--ink-blur`) og reagerer umiddelbart. Originalen lyses opp og multipliseres (natt: grå + invertert + screen), så utklippene smelter inn i bakgrunnen. Valgene lagres i `localStorage` (`tilereflow_appearance`).

- [x] **v1.10.1 – WCAG 1.4.10 Reflow:** Ordbrikker får aldri bli bredere enn leseflaten (`max-width: 100%`, høyden følger sideforholdet). Bredden settes uavrundet, så høyden er eksakt h × skala (avrundet bredde ga opptil flere px feil i høyden på smale ord). Testet: ingen sideveis skrolling i 320 px bredde ved 100 % og 350 % (Sult s. 12, 15, 40).

- [x] **v1.11.0 – Tilpassbar app, spalter og oppslag:**
  - `config.js`: appnavn, startbok, standardutseende, NB-søk av/på og bokhyller (kilder: NB-URN, IIIF-manifest v2/v3, bilde, innebygd demo). Bibliotekssiden bygges fra konfigurasjonen.
  - IIIF Presentation 3 og andre leverandører: språkkart-etiketter, `default.jpg` for Image API 2/3 (NB/Image API 1 beholder `native.jpg`).
  - `detectTextBlocks`: vertikal projeksjon over siden (rader som i hovedsak er mørke hoppes over) finner tekstblokker skilt av tomme renner eller mørke striper; skygge (mørkere rått papir) og skarpe kantstreker trimmes; blokkene utvides litt i tomme marger. Første nivå av XY-cut: rader med blekk i spaltemellomrommet blir blokker i full bredde. `segmentRegion` kjøres per blokk, og linjene settes sammen i lesrekkefølge. Ingen av 23 testede NB-boksider deles.
  - `bandsFromLinePitch`: når radene aldri blir tomme (håndskrift), finnes linjeavstanden med autokorrelasjon og linjene deles i dalene.
  - Originalutklipp: hvitbalanse per fargekanal (SVG-filter) fra papirfargen målt i ordutklippene, så flekket/gulnet papir ikke gir synlige rektangler.
  - Eksempel i biblioteket: Wellcome «Receipt Book, 18th century» (Public Domain Mark), oppslag med to håndskrevne sider.

- [x] **v1.11.1 – NB-søk med Bokhylla:** søket bruker `contentClasses:(publicdomain OR public OR bokhylla)`; treff som bare kan leses på NB (`accessAllowedFrom: NB`) filtreres bort, og resultatene merkes «Fri» / «Bokhylla». Tilgangen avgjøres uansett av NB sine servere.

- [x] **v1.12.0 – PDF-støtte:** PDF-er åpnes fra fil, lenke eller `config.js` (`source.pdf`). pdf.js 4.10.38 (Mozilla, Apache-2.0) lastes ved behov fra jsDelivr; sidene tegnes i 1500 px bredde, caches (8 sider) og neste side forhåndstegnes. Blokkdeteksjon justert for født-digitale PDF-er: kantstrek krever langt loddrett løp (tett venstremarg i PDF ble før trimmet bort), rader over spaltene kan være lave (undertittel) og utvides til hele tekstlinjen, rader som berører sidekanten ignoreres, og tynne spalteskiver droppes. Testet med `dev/make-test-pdf.py`, Wellcome-oppslaget (52 linjer), spaltedemoen og NB-sider (ingen deles).

- [x] **v1.12.1 – Spøkelsesavsnitt og spalter på førstesider:**
  - «Auto»-linjebryting regner nødvendig bredde for hver originallinje (ordbredder, mellomrom, 2 px marg per brikke, innrykk) og bruker den bredeste. Før ble 85-persentilen brukt, og de bredeste linjene ble brutt så siste ord sto alene. 16 px slark for rullefelt i både beslutning og CSS.
  - Avsnitt fra linjeavstand måles grunnlinje-til-grunnlinje (median av ordenes `baselineLocal`), ikke mellom linjebånd (som varierer med opp-/nedstreker). P06 s. 2: 45 → 32 avsnittsstarter av 93 linjer; resten er innrykk, viste formler og overskrifter.
  - Spalterenner finnes også når en midtstilt tittel/forfatterliste krysser dem: kolonner som er tomme i ≥ 70 % av 24 vannrette striper og har lav tetthet regnes som renne. Blokker utvides til midten av rennen / 2,5 % ut i ytre marg (ujevn høyremarg ble kuttet), og smale løp inntil en blokk slås sammen med den.
  - `dev/debug-console.js`: `regression()` kjører hele testsettet; feilsøkingskroken har `openUrl()` og `openItem()`.
  - Testet: P06 (4 sider, alle 25 sammensydde ord på s. 3 ekte), test-PDF (4 sammenføyninger), Wellcome (52 linjer), NB-sider (ingen deles).

- [x] **v1.12.2 – Sammendrag, referanser og formler:**
  - Avsnittssignalene sammenligner med nabolinjene: innrykk teller bare når linjen står lenger inn enn både linjen før og etter (eller selv er kort); hengende innrykk (referanser) gir nytt avsnitt der en linje ved margen stikker ut og neste står inn igjen; «forrige linje kort» gjelder bare når linjen selv starter ved margen eller har første-linje-innrykk, og høyrekant-referansen begrenses til blokkens typiske høyremarg (støvkorn langt ute til høyre ga falske avsnitt i frakturboken). Viste linjer (formel, midtstilt overskrift) må stå minst 2,5 × innrykk / 8 % av linjebredden inne.
  - Tett påfølgende viste bånd (brøk, formel over flere linjer) slås sammen til ett høyt bånd. Høye linjer (sammenslått formel, eller ≤ 4 ord med bånd > 1,6 × linjehøyde) får utklipp som dekker hele båndet i stedet for fast høyde rundt grunnlinjen.
  - P06: sammendrag og referanser flyter som hele avsnitt; s. 1: 47 → 21 avsnittsstarter, s. 4: 23 → 11. NB-sider uendret (én bok, …608001 s. 60, fikk to midtstilte linjer slått sammen).

- [x] **v1.13.0 – Ryddigere forside og farger:** tre kompakte felt (søk i nettbiblioteket, lim inn lenke, egen fil), hyllene delt i Bøker / Håndskrift / Testsider med kortere tekster, to bokkort i bredden på mobil. Blekkblå `--brand` (#284a7e / #9dbbe8 i mørk modus) i stedet for Tailwind-blå, også i ikonet og Aa-pillen; grønn `.done-btn` for «Ferdig» i Aa-menyen og utsnittsvinduet. Lenkefeltet fylles ikke lenger med adressen til siden som er åpen.

- [x] **v1.14.0 – Bla ved å dra forbi slutten:** boksiden er den aktive enheten. Inne i siden rulles det fritt; et nytt drag forbi bunnen (toppen) blar til neste (forrige) side når det passerer en terskel (110 px berøring, 260 akkumulert deltaY for styreflate/hjul). Treghet fra en rulling som startet midt på siden blar aldri om (ny bevegelse krever en pause på 260 ms), og resten av bevegelsen etter et sideskift svelges. Indikator med fremdriftsstrek («Dra/Rull videre …» → «Slipp …»), liten gummistrikk-effekt (ikke ved redusert bevegelse), sidetall vises og annonseres etter sideskift. Bakover ved å dra forbi toppen starter nederst på forrige side. Sideveis to-finger-sveip på styreflate, mellomrom/PageDown/PageUp. Ordmarkeringen vises bare når tracing-laben er åpen.

- [x] **v1.15.0 – Ny forside og leseliste:** tre knapper (Søk i biblioteket, Åpne lenke, Åpne fil). Søk og lenke åpner hvert sitt `<dialog>`; på mobil fyller søkevinduet skjermen, så treffene ikke havner utenfor (før lå de under bretten). «Åpne fil» åpner filvelgeren direkte; filer kan også slippes på siden eller limes inn. Leselisten (`tilereflow_reading_list` i localStorage, maks 30) erstatter «Fortsett å lese»: sist leste øverst med fremdrift, resten som rader. Hver oppføring husker side og utseende (innstillinger per bok); en ny bok starter med sist brukte utseende. Lokale filer ≤ 50 MB lagres i IndexedDB (`tilereflow`/`files`) og kan åpnes igjen; større filer må velges på nytt (samme navn og størrelse gjenbruker oppføringen). Samme NB-bok gjenkjennes fra hylle, søk og lenke (`nb:<URN>`). Lenker uten «manifest» i adressen (f.eks. Wellcome `…/presentation/v3/…`) tolkes nå som IIIF-manifest. Testet på 375 px og 1200 px: søk → åpne → bytt utseende → annen bok → tilbake (side og fargevalg gjenopprettet), PDF fra fil gjenåpnet etter omlasting.

- [x] **v1.15.1 – Blanke sider og kortere hylle:** sider uten ord viser «Blank side» (andel mørke piksler ≤ 1 % i midten av siden) eller selve siden som bilde (illustrasjon), begge med «Neste side →». Ingen automatisk bladning, så leseren vet hvor hen er. Hyllene med `hidden: true` vises ikke, men elementene kan fortsatt åpnes med id (regression bruker Wellcome og spaltedemoen). Synlig hylle: Sult, Constance Ring, Norsk Landmandsbog.
- [x] **v1.16.0 – Deling av leselisten:** «↗ Del eller lagre» gir en lenke med hele listen i URL-fragmentet (`#list=`, JSON komprimert med `CompressionStream` deflate-raw, base64url) og lagring/innlesing som `.json` (`format: "tilereflow-list"`, samme `source` som i `config.js`). «↗ Del» i leseren lenker til én side (`#open=nb:URN…&page=41`, sidetall fra 1). Bare offentlige kilder (NB-URN, http(s)-adresser) deles; lokale filer, testsider og utseende ikke. Mottak viser listen først og fletter inn uten å overskrive egne sider eller innstillinger.
- [x] **v1.16.3 – Lerretsminne:** Det rensede laget tegnes i skala × skjermtetthet (1–4×, `inkRenderScale`) i stedet for fast 4×, og tegnes på nytt når skalaen endres. Sult s. 15 (203 ord, 65 %, tetthet 2): 97 MB → 14 MB. Gamle ordlerreter nullstilles ved sideskift, fordi Safari på iPhone frigjør lerretsminne sent og hang etter noen sideskift.
- [x] **v1.16.4 – Overskrifter kuttes ikke:** Når blekket i linjebåndet rekker utenfor den faste høyden rundt grunnlinjen (versaler, store initialer), utvides alle ordene på linjen like mye over og under (leseren midtstiller), nabolinjenes blekk blankes ut (`bandY0`/`bandY1`), og luften trekkes inn med negativ marg (`collapseY`) så brødteksten beholder linjeavstanden. `splitMultiLineBand` deler ikke når stammer går tvers gjennom dalen (`strokesCrossRow`). Sult s. 8 («SULT»), 10 («FØRSTE STYKKE»), 12 (initial) og titler/seksjonsoverskrifter i en PDF er hele; klippede ord på 15 testsider 68 → 37, grunnlinjeavvik ≥ 3 px uendret (11,5 %). `measure()` i `dev/` regner nå grunnlinjen fra midten av utklippet.
- [x] **v1.17.0 – Figurer og tabeller som bildebrikker:** `detectFigures` finner tabeller fra to eller flere lange, tynne vannrette streker med minst én loddrett renne mellom kolonnene, og figurer fra blekk som ingen tekstord dekker (ord i bånd over 2,2 linjehøyder og linjer med hull over 3 linjehøyder regnes ikke som tekst). Ordene inni tas ut av flyten, og bildet settes inn etter siste linje over (`placeFiguresInLines`). Trykk åpner `#figure-viewer` med tilpass/±, dobbeltklikk, Ctrl+hjul og knip. Ingen falske funn på 18 boksider, spaltedemoen og Wellcome; tabellene i en tospalters PDF og vignetten i Sult s. 8 blir bildebrikker.
- [x] **v1.17.1 – Ordskille ved smale tegn:** To regler i ordskillet (`state.useMonoPitch`): (1) fast tegnbredde – tomrommet slås sammen når tegnavstanden (midtpunkt til midtpunkt) er jevn over minst fire tegn, også på andre siden av et smalt tegn (URL-er i Courier); (2) et tomrom ved et smalt tegn under 60 % av linjens typiske mellomrom (25-persentilen) er ikke et ordskille («0.1»). Støvkorn limes aldri på (bindestrek i Sult s. 15). Tospalters PDF: URL-er og «0.1» hele; testbøkene: ord 2851 → 2827, mest skilletegn med mellomrom foran; grunnlinje, klipping og sammensying (41) uendret. Kjent feil: «til Hovedet,» slås sammen (Sult).
- [x] **v1.18.0 – XY-cut i flere nivåer og bildefigurer:** `refineTextRegions` deler hver blokk videre (loddrett ved tomme renner gjennom hele høyden når hver del har minst tre linjer; vannrett bare når det gjør en loddrett deling mulig), høyst tre nivåer (`state.useXYRefine`). `detectFigures` regner også ruter med farget trykk eller fotografiske mellomtoner (relativt til papirlysheten) som bilde, så tette fargeillustrasjoner og fotografier fanges selv om linjesøket har funnet «ord» i dem; nesten berørende fargefigurer slås sammen. Tidsskriftartikkel i tre spalter: figur over to spalter ved siden av tredje spalte leses riktig, omslag og foto blir hele bildebrikker. Ingen boksider deles, og ingen falske figurer på testsidene.
- [x] **v1.18.1 – Fotnoter som bildebrikke:** `detectFigures` finner en kort, tynn strek i nedre del av siden (alene på raden, luft over, notene begynner der streken begynner, streken under 75 % av tekstbredden) og viser alt fra streken ned til siste tekst i spalten som én brikke («Fotnoter»). Før skjedde det bare tilfeldig via tabellregelen. Fjernet regelen som regnet linjer med store hull mellom ordene som tegning: den gjorde innholdsfortegnelser og navnelister i spalter til bilder. Testbok `URN:NBN:no-nb_digibok_2008071704056`: fotnoter på 12 sider (24–40), innholdsfortegnelsen (8–16) flyter som tekst, strektegningen s. 36 er figur.
- [x] **v1.23.1 – Spalten krymper ikke til en stripe:** `--natural-column-width` (spaltebredden ved «behold originale linjer») er én verdi for hele leseren og ble satt fra den bredeste linjen på siden som sist ble analysert. I kontinuerlig rulling er det ofte neste, usynlige side; var den en planside med kort bildetekst, en tittelside eller en side med bilde over få linjer, ble siden man leste klemt til en smal stripe, og plansjer ble tegnet like smalt (*Under tropenes himmel* `…2014092208013`: indeks 5–9 ga 289–400 px, indeks 31 med to figurer 343 px, mot ca. 530 px ellers). Nå husker `updateDocumentMeasure` bokens vanlige satsbredde (80-persentilen av linjebreddene på sider med minst 8 linjer, størst hittil, nøklet på bokens identitet så den overlever ny manifestlasting), og spalten blir aldri smalere enn den eller enn den bredeste linjen på noen side som ligger i rullen (`pageWidest`; frosne sider beholder sine linjeskift). *Under tropenes himmel* side 25 (0031, indeks 32) under plansjen: før 343 px og 34 av 37 linjer brukket når plansjesiden lastes over, nå 540 px og ingen. Enkeltbilder bruker bare sin egen side. Forsatsen før første fullside er fortsatt smal (ingenting å måle mot).
- [x] **v1.23.0 – Legg i leselisten med lenke:** `#add=<nøkkel>[,<nøkkel>…]` (samme nøkler som `#open=`: `nb:<URN>`, `manifest:<url>` osv.; komma skiller bare der neste nøkkel begynner, høyst `SHARE_MAX_ITEMS`) legger bøkene øverst i leselisten uten å åpne dem, henter tittel, forfatter og omslag fra NBs katalog-API (manifest: etiketten), viser biblioteket og bekrefter («Lagt til i leselisten: …», «Står allerede i leselisten: …»). Fragmentet fjernes, så omlasting ikke legger til på nytt. Laget for «Legg i leselisten» i neo-dhlab, som åpner lenken i ny fane fordi lagringen i en iframe er skilt fra Tilereflow. Testet med én, flere (blandet ny/eksisterende/duplikat og et Wellcome-manifest), ugyldig nøkkel og fersk fane.
- [x] **v1.22.0 – Treff fra tekstsøk i delingslenken:** `#open=nb:<URN>&page=<n>&q=<ord eller "frase">` kaller bokens IIIF Content Search (service i manifestet) og merker ordbrikker med midtpunktet i en treffboks (`#xywh` i canvas-piksler, skalert med `sourceCanvas.width / canvas.width`, 15 % slingring) med gul bakgrunn, også på frosne sider og i nattmodus. Treffpillen nederst viser «treff n av N» og blar mellom treff (blar side ved behov). Delingsknappen tar med `q` mens søket er aktivt. Prøvd på *Sult* (`…2015051929001`, «min Hat» s. 72, 210, 264, 332; «Hat»), mobilbredde og natt; manifest uten søketjeneste gir bare en melding. Merk: `page` er 1-basert indeks i manifestet, ikke NB-sidetallet (indeks 71 har bilde `_0070`).
- [x] **v1.21.0 – Installerbar app med «Åpne med»:** `manifest.webmanifest` med ikoner (PNG laget fra `favicon.svg`) og `file_handlers` for PDF, JPEG, PNG og WebP; filen tas imot med `launchQueue` og åpnes som en lokal fil (JSON-lister importeres). Ingen service worker. Virker i Chrome/Edge på datamaskin etter installasjon; Android-deling (`share_target`) krever service worker og er ikke gjort; iOS støtter det ikke. Bare manifest, ikoner og oppstart med `?launch=file` er testet lokalt; selve «Åpne med» må prøves i en installert app.
- [x] **v1.20.2 – Hylle «Andre skriftsystemer»:** Huayan jing fra John Rylands Library, Manchester (IIIF, CC BY-NC 4.0), åpner på index 2; omslaget er et IIIF-utsnitt av spaltene.
- [x] **v1.20.1 – Kontinuerlig rulling som standard:** `scrollMode` i `config.js` (standard `"continuous"`); leserens eget valg (lagret i nettleseren) går foran.
- [x] **v1.20.0 – Loddrett skrift (kinesisk o.l.):** `segmentVerticalPage` kjøres før den vannrette segmenteringen. Spalter finnes med loddrett projeksjon (tomme mellomrom, rammestreker og rader med lange vannrette løp holdes utenfor), tegnene ved et rutenett der tegnavstanden finnes med autokorrelasjon over alle spaltene og fasen legges der det er minst blekk. Små skilletegn følger tegnet foran; tomme ruter blir mellomrom (vers), og spalter med vers får mellomrom ved spalteskiftet i fri flyt. Spalter som slutter tidlig eller begynner lavt, gir nytt avsnitt. Krav for automatisk gjenkjenning: minst fire spalter, tomt papir mellom dem, kvadratiske ruter (spaltebredde / tegnavstand 0,6–1,5). Testet på Huayan jing (Manchester, PR-CHCR-00459) index 1, 2, 7, 13, og ingen av 39 sider i NB-bøker og PDF-er ble tolket som loddrett.
- [x] **v1.19.0 – Kontinuerlig rulling (valg):** Aa → Flere valg → «Bla: Kontinuerlig». Bare én side er analysert om gangen; når leseren nærmer seg slutten (to skjermhøyder) eller dras forbi toppen, analyseres neste/forrige side og legges inn med et sideskille, mens de andre «fryses» (ferdig tegnede brikker som ikke tegnes om). Sider mer enn to skjermhøyder over eller fire under fjernes (minst tre beholdes), ca. 60 MB lerret ved 375 px. Sidetall, leseliste og bladknapper følger siden som vises. Ny opptegning etter en innstilling analyserer siden leseren ser på. Testet på Sult (sideindeks 2–22, begge retninger, 375 px) og en PDF på ni sider med figurer.
- [x] **v1.18.2 – Bladning med musehjul:** Et musehjul sender ett hakk om gangen med pauser over 260 ms, så hvert hakk startet bladningen på null og man måtte snurre fort. Hakk forbi kanten i samme retning innen 900 ms legges nå sammen (`WHEEL_NOTCH_KEEP_MS`), og terskelen er senket fra 260 til 160 (ca. to hakk). Treghet fra rulling midt på siden blar fortsatt ikke om.

### 🚧 Pågår
_(Ingenting akkurat nå. Skriv mål, hva som er prøvd, testsider og neste steg her når du starter på noe.)_

Mulig neste steg: behandle hvert avsnitt som én sammenhengende sekvens når grunnlinjen glattes (siste ord på linje N og første på N+1 som naboer), og se om det slår v1.9.0 på `D.measure()`.

Kjente svakheter å se på:
- Håndskrift med skrå/bøyde linjer gir fragmenter (linjer søkes vannrett i hele blokken). Mulig løsning: linjesøk i vertikale striper som kobles sammen, eller skjevhet per blokk.
- XY-cut: overskrift over to spalter deles hvis ordmellomrommet i overskriften faller i spaltemellomrommet (f.eks. «Norsk Folkeblad»-demoen, tittelsiden i en tidsskriftartikkel der sammendraget står i egen ramme). Tekst som brekker rundt en ramme (ikke rektangulær) kan ikke deles med XY-cut.
- Orddeling sys ikke sammen på tvers av spalter/sider.
- PDF: formler i løpende tekst (ikke viste) med høye tegn kan fortsatt klippes litt.
- Ordskille: tall med tankestrek («1900–1950») og kode som «(returnCorpus).» kan fortsatt deles; en sjelden gang slås to ord sammen ved et smalt tegn.
- Figurer og tabeller (v1.17.0): tabeller uten vannrette streker flyter fortsatt som ord. En tabell som fortsetter på neste side, fanges bare når overskriftsraden står nederst. Figurgjenkjenningen er prøvd på en syntetisk tegning og vignetten i Sult s. 8, ikke på ekte illustrerte bøker. Fotnoter uten skillestrek og løpende topptekst behandles som vanlig tekst.
- I `continuous-liquid-flow` får sammensydde ord fra kursiv småsats av og til et lite mellomrom før andre del (f.eks. «theater historie», bok …300044 s. 100).

### 🔜 Neste steg (Fase 1.4 & Fase 2)
1. **Fase 1.4 – Typografisk marg-justering (Blokkjustering & Midtstilte overskrifter):**
   - Gruppere ordene per avsnitt i `<div class="liquid-paragraph">` med `display: inline-block` og CSS `text-align: justify; text-align-last: left;` (samt `text-align: center` for korte, symmetriske overskrifter).
3. **Fase 1.5 – Ytelsesoptimalisering på svært lange sider:**
   - Vurdere `IntersectionObserver` (lazy-rendering av ord-canvases under bretten) dersom sider med > 600 ord (f.eks. store avissider) oppleves tunge på eldre telefoner.
4. **Fase 2.1 – Automatisk kolonnedeteksjon (Flerspalters bøker og aviser):**
   - Oppdage vertikale hvite renner (*column gutters*) automatisk og lese spalte for spalte ovenfra og ned uten at brukeren trenger å markere én spalte manuelt.
5. **Fase 2.2 – Filtrering av dekorative skillelinjer:**
   - Filtrere ut lange horisontale/vertikale spaltelinjer og tabellstreker i aviser slik at de ikke slår sammen ord.

---

## 4. Tekniske føringer
- **Ingen eksterne byggsteg:** Ren, statisk HTML/CSS/Vanilla JS for direkte hosting på GitHub Pages (inkl. `version.json` oppdateringssjekk).
- **Ingen OCR:** All tekstbehandling er ren piksel- og vektorbasert datasyn.
- **Beskytt mot frys på illustrasjoner:** Alle kontur- og bildesøk-algoritmer skal ha øvre grenser for beregningsmengde.
- **Språk:** All UI-tekst, kommentarer i koden og oppdateringsmeldinger (`APP_RELEASE_SUMMARY`) skrives på norsk.
