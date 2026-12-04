/**
 * Lokal tilpasning av Tilereflow.
 *
 * Dette er filen du (eller agenten din) endrer for å lage en egen variant av appen:
 * navn, startbok, standardutseende og hvilke bøker/manuskripter som vises i biblioteket.
 * Alt her er vanlige data; app.js leser dem ved oppstart. Felt som utelates får standardverdier.
 * En hylle med `hidden: true` vises ikke i biblioteket, men elementene kan fortsatt åpnes med id
 * (startItem, feilsøkingsverktøyene i dev/).
 *
 * Kilder (`source`) for et hylleelement – bruk ett av disse:
 *   { nbUrn: "URN:NBN:no-nb_digibok_..." }   Nasjonalbiblioteket (katalog-API + IIIF)
 *   { manifest: "https://.../manifest" }     IIIF Presentation-manifest, versjon 2 eller 3
 *   { image: "https://.../default.jpg" }     ett enkelt bilde (eller IIIF Image-URL)
 *   { pdf: "https://.../artikkel.pdf" }      PDF (pdf.js lastes ved behov; serveren må tillate CORS)
 *   { synthetic: "synthetic-gothic" }        innebygd testside (synthetic-gothic | synthetic-mobile | synthetic-twocol)
 *
 * Bilder fra andre institusjoner må kunne hentes fra nettleseren (CORS). De fleste IIIF-tjenester
 * tillater det. Sjekk lisensen for materialet før du legger det inn.
 */
window.PIXEL_REFLOW_CONFIG = {
  app: {
    title: "Tilereflow",
    subtitle: "Skannede sider som flytende tekst – uten OCR",
  },

  // id-en til hylleelementet som forhåndslastes ved første besøk, før leselisten har noe i seg
  // (null = ingen bok lastes automatisk)
  startItem: "nb-sult",

  // Søkefeltet mot Nasjonalbibliotekets åpne bøker
  nbSearch: true,

  // Bladning for nye lesere: "continuous" (neste side legges inn under, én lang rull) eller
  // "pages" (én side om gangen, dra forbi slutten for å bla). Leserens eget valg går foran.
  scrollMode: "continuous",

  // Standard utseende for nye lesere (lagrede valg i nettleseren går foran)
  appearance: {
    scale: 0.65, // 0.35–3.5
    cleanMix: 1, // 0 = originalt utklipp av boksiden … 1 = renset tekst
    palette: "paper", // "paper" | "white" | "sepia" | "night"
    strokeOffset: 9, // -15–18
    edgeSoftness: 0, // 0 = skarp … 1 = myk kant
    lineGap: 1.35, // 1.0–2.4
  },

  shelves: [
    {
      title: "Prøv en bok",
      items: [
        {
          id: "nb-sult",
          title: "Sult",
          author: "Knut Hamsun",
          tag: "IIIF • 1890",
          note: "Førsteutgave, København 1890 (353 s.)",
          source: { nbUrn: "URN:NBN:no-nb_digibok_2015051929001" },
          startPage: 12, // 0-basert sideindeks i manifestet
          cover: "https://www.nb.no/services/image/resolver/URN:NBN:no-nb_digibok_2015051929001_0007/full/0,220/0/native.jpg",
        },
        {
          id: "nb-constance-ring",
          title: "Constance Ring",
          author: "Amalie Skram",
          tag: "IIIF • 1885",
          note: "Roman, Kristiania 1885 (519 s.)",
          source: { nbUrn: "URN:NBN:no-nb_digibok_2013082608001" },
          startPage: 8,
          cover: "https://www.nb.no/services/image/resolver/URN:NBN:no-nb_digibok_2013082608001_0005/full/0,220/0/native.jpg",
        },
        {
          id: "nb-landmandsbog",
          title: "Norsk Landmandsbog",
          author: "P. Chr. Asbjørnsen",
          tag: "Fraktur • 1869",
          note: "Gotisk fraktursats, 1869 (213 s.)",
          source: { nbUrn: "URN:NBN:no-nb_digibok_2017112348049" },
          startPage: 10,
          cover: "https://www.nb.no/services/image/resolver/URN:NBN:no-nb_digibok_2017112348049_0003/full/0,220/0/native.jpg",
        },
      ],
    },
    {
      title: "Andre skriftsystemer",
      hint: "Fra John Rylands Library, Manchester, via IIIF",
      items: [
        {
          id: "manchester-huayan-jing",
          title: "Huayan jing 華嚴經",
          author: "John Rylands Library, Manchester",
          tag: "Kinesisk • loddrett",
          note: "Buddhistisk sutra, tresnitt på rull, Ming/Qing (CC BY-NC 4.0)",
          source: { manifest: "https://www.digitalcollections.manchester.ac.uk/iiif/PR-CHCR-00459" },
          startPage: 2,
          cover:
            "https://image.digitalcollections.manchester.ac.uk/iiif/PR-CHCR-00459-000-00003.jp2/4400,250,2000,3150/,220/0/default.jpg",
        },
      ],
    },
    {
      title: "Håndskrift",
      hidden: true, // brukes av dev/debug-console.js (regression); sett til false for å vise hylla
      hint: "Fra Wellcome Collection via IIIF",
      items: [
        {
          id: "wellcome-receipt-book",
          title: "Receipt Book, 18th century",
          author: "Wellcome Collection",
          tag: "1700-tallet",
          note: "Håndskrevet oppskriftsbok (Public Domain Mark)",
          source: { manifest: "https://iiif.wellcomecollection.org/presentation/v3/b19336378" },
          startPage: 4,
          glyph: "✒",
        },
      ],
    },
    {
      title: "Testsider",
      hidden: true, // brukes av dev/debug-console.js (regression); sett til false for å vise hylla
      hint: "Innebygd, virker uten nett",
      items: [
        {
          id: "demo-gothic",
          title: "Christiania Intelligentssedler",
          author: "Avissats, 1890",
          tag: "Demo",
          note: "Fraktur på papir",
          source: { synthetic: "synthetic-gothic" },
          glyph: "𝔉",
        },
        {
          id: "demo-mobile",
          title: "Brev i småskrift",
          author: "Skjermbilde",
          tag: "Demo",
          note: "Tett tekst på liten flate",
          source: { synthetic: "synthetic-mobile" },
          glyph: "📱",
        },
        {
          id: "demo-twocol",
          title: "Norsk Folkeblad",
          author: "Avisside",
          tag: "Demo",
          note: "To spalter",
          source: { synthetic: "synthetic-twocol" },
          glyph: "📰",
        },
      ],
    },
    {
      title: "Flere bøker",
      hidden: true,
      items: [
        {
          id: "nb-sommer",
          title: "Sommer : smaa fortællinger",
          author: "Amalie Skram",
          tag: "IIIF • 1899",
          note: "København 1899 (165 s.)",
          source: { nbUrn: "URN:NBN:no-nb_digibok_2009042312002" },
          startPage: 10,
          cover: "https://www.nb.no/services/image/resolver/URN:NBN:no-nb_digibok_2009042312002_0007/full/0,220/0/native.jpg",
        },
        {
          id: "nb-ibsen-jaeger",
          title: "Henrik Ibsen og hans Værker",
          author: "Henrik Jæger",
          tag: "IIIF • 1892",
          note: "København 1892 (473 s.)",
          source: { nbUrn: "URN:NBN:no-nb_digibok_2006082300044" },
          startPage: 12,
          cover: "https://www.nb.no/services/image/resolver/URN:NBN:no-nb_digibok_2006082300044_0005/full/0,220/0/native.jpg",
        },
      ],
    },
  ],
};
