/**
 * Tilereflow — Tekstlinje- og ordsegmentering på pikselnivå uten OCR.
 *
 * Algoritme-oversikt:
 * 1. Konverterer kildeutsnittet (eller hele bildet) til gråtoner og beregner
 *    lokal/adaptiv terskel (Otsu + bruker-offset) for å skille blekk fra papir.
 * 2. Horisontal projeksjonsprofil: finner sammenhengende tekstlinjer, filtrerer
 *    vekk mikroskopiske støyprikker, og normaliserer linjehøyde rundt linjens
 *    tetteste blekk-sentrum (x-høyde / baseline) slik at over- og underlengder
 *    (h, k, g, j, p) står på rett linje når ordene brytes på ny.
 * 3. Vertikal projeksjonsprofil per linje: finner alle horisontale gap. Små gap
 *    er bokstavmellomrom (kerning), mens gap over en adaptiv terskel (skalert
 *    med linjehøyde + brukerens følsomhets-slider) tolkes som ordskille (space).
 * 4. Hvert ord tegnes som et eget lite <canvas>-token i en flex-wrap container
 *    som skalerer fritt med brukerens zoom-slider og tilpasser seg mobil/viewport.
 */

(() => {
  // DOM-referanser
  const sourceCanvas = document.getElementById("source-canvas");
  const sourceCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  const overlayCanvas = document.getElementById("overlay-canvas");
  const overlayCtx = overlayCanvas.getContext("2d");
  const canvasWrapper = document.getElementById("canvas-wrapper");

  const liquidReader = document.getElementById("liquid-reader");
  const statsBar = document.getElementById("stats-bar");

  const presetSelect = document.getElementById("preset-select");
  const fileInput = document.getElementById("file-input");
  const toggleIiifBtn = document.getElementById("toggle-iiif-btn");
  const iiifDrawer = document.getElementById("iiif-drawer");
  const iiifForm = document.getElementById("iiif-form");
  const iiifUrlInput = document.getElementById("iiif-url-input");

  const iiifBookBar = document.getElementById("iiif-book-bar");
  const bookTitleLabel = document.getElementById("book-title-label");
  const bookAccessLabel = document.getElementById("book-access-label");
  const prevPageBtn = document.getElementById("prev-page-btn");
  const nextPageBtn = document.getElementById("next-page-btn");
  const pageSelect = document.getElementById("page-select");

  const showBoxesToggle = document.getElementById("show-boxes-toggle");
  const resetCropBtn = document.getElementById("reset-crop-btn");
  const autoCropBtn = document.getElementById("auto-crop-btn");
  const deskewSlider = document.getElementById("deskew-slider");
  const deskewOutput = document.getElementById("deskew-output");
  const autoDeskewBtn = document.getElementById("auto-deskew-btn");
  const adaptiveShadowToggle = document.getElementById("adaptive-shadow-toggle");
  const mergeHyphensToggle = document.getElementById("merge-hyphens-toggle");
  const dejaggBaselineToggle = document.getElementById("dejagg-baseline-toggle");

  const zenToggleBtn = document.getElementById("zen-toggle-btn");
  const zenFloatingBar = document.getElementById("zen-floating-bar");
  const zenPageIndicator = document.getElementById("zen-page-indicator");
  const zenRestoreBtn = document.getElementById("zen-restore-btn");
  const zenPrevBtn = document.getElementById("zen-prev-btn");
  const zenNextBtn = document.getElementById("zen-next-btn");
  const zenSplitBtn = document.getElementById("zen-split-btn");
  const cacheStatusPill = document.getElementById("cache-status-pill");
  const bookProgressLabel = document.getElementById("book-progress-label");

  const scaleSlider = document.getElementById("scale-slider");
  const scaleOutput = document.getElementById("scale-output");
  const spaceSlider = document.getElementById("space-slider");
  const spaceOutput = document.getElementById("space-output");
  const contrastSlider = document.getElementById("contrast-slider");
  const contrastOutput = document.getElementById("contrast-output");
  const lineGapSlider = document.getElementById("line-gap-slider");
  const lineGapOutput = document.getElementById("line-gap-output");

  const paletteButtons = document.querySelectorAll("[data-palette]");
  const cleanMixSlider = document.getElementById("clean-mix-slider");
  const edgeSoftnessSlider = document.getElementById("edge-softness-slider");
  const flowModeButtons = document.querySelectorAll("[data-flow-mode]");
  const traceModeButtons = document.querySelectorAll("[data-trace-mode]");
  const activeAlgoPill = document.getElementById("active-algo-pill");
  const tracePerfPill = document.getElementById("trace-perf-pill");
  const smoothIterSlider = document.getElementById("smooth-iter-slider");
  const smoothIterOutput = document.getElementById("smooth-iter-output");
  const preblurSlider = document.getElementById("preblur-slider");
  const preblurOutput = document.getElementById("preblur-output");
  const strokeWeightSlider = document.getElementById("stroke-weight-slider");
  const strokeWeightOutput = document.getElementById("stroke-weight-output");
  const toggleLoupe = document.getElementById("toggle-loupe");
  const wordLoupePanel = document.getElementById("word-loupe-panel");
  const loupeRawCanvas = document.getElementById("loupe-raw-canvas");
  const loupeTracedCanvas = document.getElementById("loupe-traced-canvas");
  const loupeWireCanvas = document.getElementById("loupe-wire-canvas");
  const loupeTracedTitle = document.getElementById("loupe-traced-title");

  const mobileTabButtons = document.querySelectorAll("[data-view-target]");
  const workspaceGrid = document.getElementById("workspace-grid");

  // Offscreen original-canvas (urotert) slik at Deskew/rotasjon aldri taper skarphet
  const rawMasterCanvas = document.createElement("canvas");
  const rawMasterCtx = rawMasterCanvas.getContext("2d", { willReadFrequently: true });

  // Applikasjonstilstand (optimaliserte standardverdier: Renset blekk på papirtone, høy glatting, lav pre-blur, god blekkfylde)
  const state = {
    docMeasure: null,      // Bokens vanlige satsbredde: { id, metric, pageWidest } (updateDocumentMeasure)
    search: null,          // Tekstsøk fra delingslenken (#open=…&q=…), se del 8c
    sourceImageData: null, // Full ImageData fra sourceCanvas (etter ev. deskew)
    gray: null,            // Uint8Array gråtoner for hele bildet
    otsuThreshold: 140,    // Automatisk beregnet terskel
    sampledPaperHex: "#f6efe0", // Automatisk målt papirfarge fra originalen
    deskewAngle: 0,        // Rotasjonsvinkel i grader (-7 .. +7)
    cropRect: null,        // { x, y, w, h } i bildepiksler, eller null for hele bildet
    savedCropRatio: null,  // Husker brukerens relative utsnitt { rx, ry, rw, rh } mellom bok-sider
    detectedLines: [],     // [{ yTop, yBottom, yCore, isParagraphStart, words: [...] }]
    detectedWords: [],     // Flatt liste med alle ord-objekter
    hoveredWordId: null,
    selectedWord: null,
    palette: "paper",      // 'paper' (målt papirtone) | 'white' | 'sepia' | 'night'
    cleanMix: 1,           // 0 = originalt utklipp av boksiden … 1 = renset (vektorisert) tekst
    edgeSoftness: 0,       // 0 = skarp vektorkant … 1 = myk kant
    medianLineHeight: 24,  // Median linjehøyde på siden (kildepiksler), brukes til kant-mykheten
    flowMode: "auto",      // 'auto' (Original bredde når plass -> fri flyt ved zoom) | 'liquid' | 'lines'
    lineWidthMetrics: [],  // Per linje: { wordSum (uskalert), count, indent } for «Auto»-linjebrytingen
    paperMedianLum: 220,   // Målt papirluminans (forhindrer at papir-korn tolkes som blekk på tittelsider)
    useAdaptiveShadow: true, // 2D Integral Image lokal skyggefjerning (fjerner bokrygg-skygge / ujevnt lys)
    mergeHyphens: true,    // Limer sammen orddeling ved linjeslutt (bok- + bad -> bokbad) i fri flyt
    useDejaggBaseline: true, // Lokal grunnlinjekurve y(x) + vertikal shear dy/dx per ord (De-jagg)
    useMonoPitch: true,
    useXYRefine: true,       // XY-cut i flere nivåer (refineTextRegions)      // Ikke del ord ved jevn tegnavstand (sifre, skrift med fast bredde)
    detectedParagraphCount: 0,
    detectedHyphenJoinCount: 0,
    traceMode: "vector",   // 'raw' | 'superres' | 'vector' | 'wireframe'
    smoothIterations: 3,   // 3 Chaikin-iterasjoner (høy kurve-glatting)
    preblurRadius: 0.0,    // 0.0 px sub-piksel utjevning (lav pre-blur bevarer skarpe detaljer)
    strokeOffset: 9,       // +9 blekkfylde-offset (fyldigere, mer lesbar strek)
    scaleFactor: 0.65,     // 65% kompakt startskala (matcher normal brødtekststørrelse, så flyten står i sentrum)
    spaceSensitivity: 1.0,
    contrastOffset: 0,
    lineGapMultiplier: 1.35,
    iiifBook: null, // { title, pages: [{ label, serviceId }], currentIndex }
  };

  const APP_VERSION = "1.23.1";
  const APP_RELEASE_SUMMARY =
    "Spalten i leseren krymper ikke lenger til en smal stripe når neste side er en planside, en tittelside eller har bilde over kort tekst; den holder bokens vanlige satsbredde.";

  // Hurtigminne (RAM-cache) for ferdig nedlastede IIIF-boksider (URL -> HTMLImageElement)
  const pageImageCache = new Map();
  const inflightImageLoads = new Map();
  const MAX_CACHED_PAGES = 14;

  // =========================================================================
  // 1. SYNTETISKE EKSEMPELSIDER & ÅPNE IIIF-KILDER (Nasjonalbiblioteket)
  // =========================================================================

  const HAMSUN_SULT_URN = "URN:NBN:no-nb_digibok_2015051929001";

  // PDF: pdf.js (Mozilla, Apache-2.0) lastes først når en PDF åpnes, fra jsDelivr med fast versjon.
  const PDFJS_VERSION = "4.10.38";
  const PDFJS_BASE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build`;
  const PDF_RENDER_WIDTH = 1500; // samme arbeidsbredde som bilder (applyLoadedImageToCanvases)
  const MAX_CACHED_PDF_PAGES = 8;
  // Søket i NB tar med fritt tilgjengelige bøker (publicdomain, public) og Bokhylla (norsk IP).
  // Tilgangen avgjøres uansett av NB sine servere; bøker som bare kan leses på NB holdes utenfor.
  const NB_OPEN_CONTENT_FILTER = encodeURIComponent("contentClasses:(publicdomain OR public OR bokhylla)");
  const HAMSUN_SULT_DEFAULT_PAGE_INDEX = 12; // _0011 (Første kapittel: "Det var i den Tid, jeg gik omkring og sulted i Kristiania...")

  /**
   * Genererer et realistisk skannet dokument med gulnet papir, støy,
   * kornete trykksværte og autentisk typografi direkte på sourceCanvas.
   */
  function generateSyntheticScan(kind) {
    const width = 940;
    const height = kind === "synthetic-twocol" ? 780 : 720;
    sourceCanvas.width = width;
    sourceCanvas.height = height;
    overlayCanvas.width = width;
    overlayCanvas.height = height;

    // 1. Tegn papirbakgrunn med varm gulnet tone og vignettering
    const bgGrad = sourceCtx.createRadialGradient(
      width * 0.5,
      height * 0.45,
      60,
      width * 0.5,
      height * 0.5,
      width * 0.75
    );

    if (kind === "synthetic-mobile") {
      bgGrad.addColorStop(0, "#f9fafb");
      bgGrad.addColorStop(1, "#e5e7eb");
    } else {
      bgGrad.addColorStop(0, "#f5eedc");
      bgGrad.addColorStop(0.75, "#eadec3");
      bgGrad.addColorStop(1, "#d9c8a5");
    }
    sourceCtx.fillStyle = bgGrad;
    sourceCtx.fillRect(0, 0, width, height);

    // 2. Legg på lett papirstruktur / skannestøy før tekst
    addPaperGrain(sourceCtx, width, height, kind === "synthetic-mobile" ? 6 : 16);

    // 3. Tegn tekstinnhold basert på valgt preset
    sourceCtx.fillStyle = kind === "synthetic-mobile" ? "#1e293b" : "#231e18";
    sourceCtx.textBaseline = "alphabetic";

    if (kind === "synthetic-gothic") {
      sourceCtx.font = "bold 36px Georgia, 'Times New Roman', serif";
      sourceCtx.fillText("Christiania Intelligentssedler.", 75, 82);

      sourceCtx.font = "italic 21px Georgia, 'Times New Roman', serif";
      sourceCtx.fillText("No. 214. — Mandagen den 14de November 1890.", 75, 122);

      // Dekorativ skillelinje som ikke skal ødelegge ordflyten
      const paragraphs = [
        [
          "Det er en gammel Erfaring, at trykte Bøger og Aviser",
          "ofte er vanskelige at læse paa smaa Skjærme, naar Siden",
          "kun forstørres som et stivt Billede. Man tvinges da til",
          "at skyve Siden frem og tilbage for hver eneste Linje.",
        ],
        [
          "Ved at gjenkjende Linjer og Mellemrom direkte i",
          "Billedets Piksler — helt uden Brug af feilbarlig OCR —",
          "kan hvert enkelt Ord klippes ud og flyde frit som",
          "moderne Tekst. Saaledes bevares den originale Typografi,",
          "mens Læseren selv bestemmer Tekstens Størrelse.",
        ],
        [
          "Prøv at trække i Skyderen for Tekststørrelse til høire,",
          "eller marker et Udsnitt med Musen her i Originalbilledet!",
        ],
      ];

      sourceCtx.font = "25px Georgia, 'Times New Roman', serif";
      let y = 182;
      paragraphs.forEach((lines) => {
        lines.forEach((line) => {
          drawSlightlyAgedLine(sourceCtx, line, 75, y);
          y += 42;
        });
        y += 22; // Ekstra avsnittsavstand
      });
    } else if (kind === "synthetic-mobile") {
      sourceCtx.font = "bold 24px system-ui, -apple-system, sans-serif";
      sourceCtx.fillText("Vedtak om universell utforming — Sak 42/2026", 55, 70);

      const paragraphs = [
        [
          "Mange mottar skjermbilder av brev, tabeller eller skannede",
          "dokumenter på mobilen der skriften er altfor liten til å leses",
          "uten konstant horisontal panorering og klype-zooming.",
        ],
        [
          "Med Tilereflow deles skjermbildet opp i ord-brikker",
          "som automatisk tilpasser seg mobilskjermens bredde.",
          "Du trenger ikke vente på språkmodeller eller risikere at",
          "tall, navn og spesialtegn blir feiltolket av OCR.",
        ],
        [
          "Tips: Du kan lime inn et hvilket som helst skjermbilde",
          "med Ctrl+V / Cmd+V eller laste opp fra kamerarullen.",
        ],
      ];

      sourceCtx.font = "21px system-ui, -apple-system, sans-serif";
      let y = 128;
      paragraphs.forEach((lines) => {
        lines.forEach((line) => {
          sourceCtx.fillText(line, 55, y);
          y += 36;
        });
        y += 20;
      });
    } else if (kind === "synthetic-twocol") {
      sourceCtx.font = "bold 32px Georgia, serif";
      sourceCtx.fillText("Norsk Folkeblad — To-spalters Sats", 70, 74);

      sourceCtx.font = "19px Georgia, serif";
      sourceCtx.fillText(
        "Tips: Dra en markeringsboks rundt Spalte 1 eller Spalte 2 for å lese én spalte om gangen!",
        70,
        110
      );

      const col1 = [
        "Spalte 1: Naar en Avis eller",
        "Bog er sat op i to eller flere",
        "Spalter ved Siden af hinanden,",
        "vil en vanlig horisontal",
        "Linjeskanning kunne blande",
        "Ordene fra venstre og høire",
        "Spalte sammen paa samme Linje.",
        "",
        "Derfor har vi bygget ind et",
        "hurtigt Udsnits-værktøi:",
        "Træk blot Musen eller Fingeren",
        "over denne venstre Spalte,",
        "saa flyder kun disse Ord",
        "over i læseren!",
      ];

      const col2 = [
        "Spalte 2: Her i den høire",
        "Spalte fortsætter Teksten",
        "uafhængigt af venstre Side.",
        "Naar du er færdig med første",
        "Spalte, kan du trække en ny",
        "Boks herover, eller klikke",
        "paa Knappen 'Hele siden'.",
        "",
        "Dette fungerer ogsaa",
        "udmerket paa Fotografier",
        "af Bogsider hvor Marger",
        "eller Billedtekster ellers",
        "ville forstyrre Læseflyten.",
      ];

      sourceCtx.font = "22px Georgia, 'Times New Roman', serif";
      let y1 = 175;
      col1.forEach((line) => {
        if (line === "") {
          y1 += 22;
        } else {
          drawSlightlyAgedLine(sourceCtx, line, 70, y1);
          y1 += 36;
        }
      });

      let y2 = 175;
      col2.forEach((line) => {
        if (line === "") {
          y2 += 22;
        } else {
          drawSlightlyAgedLine(sourceCtx, line, 505, y2);
          y2 += 36;
        }
      });
    }

    // 4. Litt avsluttende trykksværte-ujevnhet
    addInkTexture(sourceCtx, width, height);

    // Lagre urotert master-kopi for deskew
    rawMasterCanvas.width = width;
    rawMasterCanvas.height = height;
    rawMasterCtx.drawImage(sourceCanvas, 0, 0);
    state.deskewAngle = 0;
    if (deskewSlider) {
      deskewSlider.value = "0";
      deskewOutput.textContent = "0.0°";
    }

    state.iiifBook = null;
    iiifBookBar.setAttribute("hidden", "");

    // Spaltedemoen bruker nå automatisk spaltedeteksjon (detectTextBlocks), ikke et forhåndsvalgt utsnitt
    state.cropRect = null;
    resetCropBtn.disabled = !state.cropRect;

    ingestCanvasSource();
    onDocumentPageRendered();
  }

  function drawSlightlyAgedLine(ctx, text, x, y) {
    // Tegn ord for ord med ørsmå naturlige variasjoner i trykksværte
    const words = text.split(" ");
    let cursorX = x;
    const spaceWidth = ctx.measureText(" ").width * 1.15;
    words.forEach((w, idx) => {
      const jitterY = ((idx * 17) % 3) - 1; // -1, 0 eller +1 px
      ctx.fillText(w, cursorX, y + jitterY * 0.4);
      cursorX += ctx.measureText(w).width + spaceWidth;
    });
  }

  function addPaperGrain(ctx, w, h, amplitude) {
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    let seed = 1337;
    for (let i = 0; i < d.length; i += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = ((seed & 0xff) / 255 - 0.5) * amplitude;
      d[i] = Math.min(255, Math.max(0, d[i] + noise));
      d[i + 1] = Math.min(255, Math.max(0, d[i + 1] + noise));
      d[i + 2] = Math.min(255, Math.max(0, d[i + 2] + noise));
    }
    ctx.putImageData(imgData, 0, 0);
  }

  function addInkTexture(ctx, w, h) {
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    let seed = 4242;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] < 110) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const delta = ((seed & 0x1f) - 12);
        d[i] = Math.min(255, Math.max(0, d[i] + delta));
        d[i + 1] = Math.min(255, Math.max(0, d[i + 1] + delta));
        d[i + 2] = Math.min(255, Math.max(0, d[i + 2] + delta));
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  // =========================================================================
  // 2. INNLASTING FRA FIL, UTKLIPPSTAVLE OG IIIF (NASJONALBIBLIOTEKET)
  // =========================================================================

  function storeInImageCache(url, img) {
    if (!url || url.startsWith("blob:")) return;
    if (pageImageCache.has(url)) {
      pageImageCache.delete(url);
    }
    pageImageCache.set(url, img);
    if (pageImageCache.size > MAX_CACHED_PAGES) {
      const oldestKey = pageImageCache.keys().next().value;
      pageImageCache.delete(oldestKey);
    }
  }

  function fetchOrGetCachedImage(url) {
    if (pageImageCache.has(url)) {
      const cached = pageImageCache.get(url);
      if (cached.complete && cached.naturalWidth > 0) {
        return Promise.resolve({ img: cached, fromCache: true });
      }
    }
    if (inflightImageLoads.has(url)) {
      return inflightImageLoads.get(url);
    }

    const promise = new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        inflightImageLoads.delete(url);
        storeInImageCache(url, img);
        resolve({ img, fromCache: false });
      };
      img.onerror = (err) => {
        inflightImageLoads.delete(url);
        reject(err);
      };
      img.src = url;
    });

    inflightImageLoads.set(url, promise);
    return promise;
  }

  function applyLoadedImageToCanvases(img) {
    // Skaler ned svært store bilder til en hensiktsmessig arbeidsoppløsning (maks 1500px bredde)
    const maxDim = 1500;
    let targetW = img.naturalWidth || img.width;
    let targetH = img.naturalHeight || img.height;
    if (targetW > maxDim) {
      const ratio = maxDim / targetW;
      targetW = Math.round(targetW * ratio);
      targetH = Math.round(targetH * ratio);
    }

    sourceCanvas.width = targetW;
    sourceCanvas.height = targetH;
    overlayCanvas.width = targetW;
    overlayCanvas.height = targetH;

    sourceCtx.fillStyle = "#ffffff";
    sourceCtx.fillRect(0, 0, targetW, targetH);
    sourceCtx.drawImage(img, 0, 0, targetW, targetH);

    // Lagre urotert master-kopi for tapsfri deskew
    rawMasterCanvas.width = targetW;
    rawMasterCanvas.height = targetH;
    rawMasterCtx.drawImage(sourceCanvas, 0, 0);
    state.deskewAngle = 0;
    if (deskewSlider) {
      deskewSlider.value = "0";
      deskewOutput.textContent = "0.0°";
    }

    // Hvis brukeren selv har trukket opp et manuelt utsnitt i boken (state.savedCropRatio),
    // behold det mellom sidene. Ellers la state.cropRect være null slik at hele siden
    // (med automatisk 3–4 px skannerstripe-filter) brukes og ord nær kanten som "Virgil." aldri kuttes!
    if (state.iiifBook && state.savedCropRatio) {
      state.cropRect = {
        x: Math.round(targetW * state.savedCropRatio.rx),
        y: Math.round(targetH * state.savedCropRatio.ry),
        w: Math.round(targetW * state.savedCropRatio.rw),
        h: Math.round(targetH * state.savedCropRatio.rh),
      };
      resetCropBtn.disabled = false;
    } else {
      state.cropRect = null;
      resetCropBtn.disabled = true;
    }
    ingestCanvasSource();
    onDocumentPageRendered();
    // Kontinuerlig rulling: siden ble lagt til over/under, eller leseposisjonen er gjenopprettet
    if (state.keepScrollOnRender) state.keepScrollOnRender = false;
    else liquidReader.scrollTop = 0;
    if (state.scrollToEndOnNextPage) {
      // Blad bakover ved å dra forbi toppen: start nederst på forrige side, som i en lang rull
      state.scrollToEndOnNextPage = false;
      requestAnimationFrame(() => {
        liquidReader.scrollTop = liquidReader.scrollHeight;
      });
    }
  }

  function loadExternalImageUrl(url, fallbackNotice, onReadyCallback = null) {
    const isCached = pageImageCache.has(url);
    if (!isCached) {
      statsBar.innerHTML = `<span class="stat-chip">Henter bilde fra åpen kilde...</span>`;
    }

    fetchOrGetCachedImage(url)
      .then(({ img }) => {
        applyLoadedImageToCanvases(img);
        if (typeof onReadyCallback === "function") {
          onReadyCallback();
        }
      })
      .catch(() => {
        statsBar.innerHTML = `
          <span class="stat-chip" style="color: var(--accent-warm)">
            Kunne ikke hente IIIF-bildet direkte (nettverk eller CORS). Viser innebygd skanning i stedet.
          </span>
        `;
        if (fallbackNotice) {
          generateSyntheticScan("synthetic-gothic");
        }
      });
  }

  // --- PDF (pdf.js) ---
  let pdfjsLibPromise = null;
  let pdfDocument = null;
  let pdfSourceLabel = "";
  const pdfPageCache = new Map(); // sidenummer -> ferdig tegnet canvas
  const pdfInflightRenders = new Map();

  function loadPdfJs() {
    if (!pdfjsLibPromise) {
      pdfjsLibPromise = import(`${PDFJS_BASE}/pdf.min.mjs`).then((lib) => {
        lib.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE}/pdf.worker.min.mjs`;
        return lib;
      });
      pdfjsLibPromise.catch(() => {
        pdfjsLibPromise = null;
      });
    }
    return pdfjsLibPromise;
  }

  function isPdfUrl(url) {
    return /\.pdf($|[?#])/i.test(url) || /^data:application\/pdf/i.test(url);
  }

  /**
   * Åpner en PDF (fra URL eller ArrayBuffer) som en «bok» med sidevelger og bla-knapper.
   * Sidene tegnes av pdf.js og går så gjennom samme analyse som skannede sider.
   */
  async function openPdfDocument(source, fallbackTitle = "PDF-dokument", startIndex = null) {
    statsBar.innerHTML = `<span class="stat-chip">Laster PDF-leser og dokument...</span>`;
    try {
      const lib = await loadPdfJs();
      const params = source.data ? { data: source.data } : { url: source.url };
      const doc = await lib.getDocument(params).promise;
      if (pdfDocument && pdfDocument !== doc) pdfDocument.destroy().catch(() => {});
      pdfDocument = doc;
      pdfPageCache.clear();
      pdfInflightRenders.clear();
      pdfSourceLabel = source.url || fallbackTitle;

      let title = fallbackTitle;
      try {
        const meta = await doc.getMetadata();
        const metaTitle = String(meta?.info?.Title || "").trim();
        if (metaTitle) title = metaTitle;
      } catch (err) {
        // Uten metadata brukes filnavnet / tittelen fra biblioteket
      }

      const pages = Array.from({ length: doc.numPages }, (_, i) => ({
        index: i,
        label: `Side ${i + 1}`,
        tailId: String(i + 1),
        pdfPage: i + 1,
      }));
      const startIdx =
        typeof startIndex === "number" && startIndex >= 0 && startIndex < pages.length ? startIndex : 0;

      state.savedCropRatio = null;
      state.cropRect = null;
      state.iiifBook = {
        title,
        accessText: "PDF",
        pages,
        currentIndex: startIdx,
        isPdf: true,
      };
      renderIiifBookNavigator();
      loadCurrentIiifBookPage();
    } catch (err) {
      statsBar.innerHTML = `
        <span class="stat-chip" style="color: var(--accent-warm)">
          Kunne ikke åpne PDF-en (${err?.message || err}). Ved PDF fra en lenke må serveren tillate henting
          fra nettleseren (CORS); last den heller ned og åpne den som fil.
        </span>
      `;
    }
  }

  /** Tegner én PDF-side til et canvas på arbeidsbredden (med enkel cache). */
  function renderPdfPage(pageNumber) {
    if (!pdfDocument) return Promise.reject(new Error("Ingen PDF åpen"));
    if (pdfPageCache.has(pageNumber)) return Promise.resolve(pdfPageCache.get(pageNumber));
    if (pdfInflightRenders.has(pageNumber)) return pdfInflightRenders.get(pageNumber);
    const doc = pdfDocument;
    const promise = (async () => {
      const page = await doc.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: PDF_RENDER_WIDTH / base.width });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      if (doc === pdfDocument) {
        pdfPageCache.set(pageNumber, canvas);
        if (pdfPageCache.size > MAX_CACHED_PDF_PAGES) {
          pdfPageCache.delete(pdfPageCache.keys().next().value);
        }
      }
      return canvas;
    })();
    pdfInflightRenders.set(pageNumber, promise);
    promise.finally(() => pdfInflightRenders.delete(pageNumber)).catch(() => {});
    return promise;
  }

  /**
   * Håndterer NB.no-lenker (urn.nb.no/..., nb.no/items/...), bare URN-er,
   * IIIF Presentation-manifester og direkte IIIF Image-URLer.
   * Tilgangskontrollen avgjøres 100 % av Nasjonalbibliotekets egne servere
   * (accessInfo.viewability / HTTP-status fra IIIF-endepunktet).
   */
  async function handleIiifInput(rawInput, initialPageIndex = null) {
    const trimmed = rawInput.trim();
    if (!trimmed) return;

    // PDF-lenke
    if (isPdfUrl(trimmed)) {
      const name = decodeURIComponent(trimmed.split(/[?#]/)[0].split("/").pop() || "PDF-dokument");
      await openPdfDocument({ url: trimmed }, name, initialPageIndex);
      return;
    }

    // Dersom URL-en har ?page=11 (1-basert sidetall fra NB.no-viseren), bruk page - 1 som startside
    if (initialPageIndex === null) {
      const pageParamMatch = trimmed.match(/[?&]page=([0-9]+)/i);
      if (pageParamMatch) {
        initialPageIndex = Math.max(0, Number(pageParamMatch[1]) - 1);
      }
    }

    // 1. Sjekk om input inneholder en URN (f.eks. https://urn.nb.no/URN:NBN:no-nb_digibok_2015051929001)
    const urnMatch = trimmed.match(/(URN:NBN:no-nb_[A-Za-z0-9_-]+)/i);
    if (urnMatch && !trimmed.includes("/services/image/resolver/")) {
      const extractedUrn = urnMatch[1];
      // Hvis brukeren limte inn en URN med spesifikt sidetall på slutten (f.eks. _0007),
      // bruk hoved-URN for bokoppslag hvis den slutter på et 4-sifret sidetall etter digibok-ID
      const baseUrnMatch = extractedUrn.match(
        /^(URN:NBN:no-nb_digibok_[0-9]+)(?:_([0-9]{4}|C[0-9]|I[0-9]))?$/i
      );
      if (baseUrnMatch) {
        await loadNbBookByQuery(
          baseUrnMatch[1],
          initialPageIndex,
          baseUrnMatch[2] || null
        );
        return;
      }
      await loadNbBookByQuery(extractedUrn, initialPageIndex, null);
      return;
    }

    // 2. Sjekk om input er en https://www.nb.no/items/<id>-lenke
    const itemMatch = trimmed.match(/nb\.no\/items\/([a-f0-9]{32}|URN:NBN:[^/?#]+)/i);
    if (itemMatch) {
      await loadNbBookByQuery(itemMatch[1], initialPageIndex, null);
      return;
    }

    // 3. IIIF-manifest: «manifest», «/presentation/» eller .json i adressen, eller en adresse som
    //    ikke ser ut som et bilde (IIIF Image API-utsnitt har /full/, bilder har filendelse)
    const looksLikeImage =
      /\/full\/|\/max\/|\.(jpe?g|png|gif|webp|tiff?|avif)([?#]|$)/i.test(trimmed) || trimmed.startsWith("blob:");
    if (/manifest|\/presentation\/|\.json([?#]|$)/i.test(trimmed) || !looksLikeImage) {
      await loadIiifManifestUrl(trimmed, initialPageIndex);
      return;
    }

    // 4. Ellers: direkte bilde-URL / IIIF Image API-utsnitt
    state.iiifBook = null;
    iiifBookBar.setAttribute("hidden", "");
    loadExternalImageUrl(trimmed, false);
  }

  /**
   * Slår opp et verk i Nasjonalbibliotekets åpne katalog-API.
   * Her avgjør NB-serveren om verket er fritt tilgjengelig (accessAllowedFrom / viewability)
   * eller begrenset (f.eks. pliktavlevert / kun på NB / Feide).
   */
  async function loadNbBookByQuery(queryId, preferredPageIndex = null, pageSuffix = null) {
    try {
      statsBar.innerHTML = `<span class="stat-chip">Spør Nasjonalbibliotekets API om tilgang og IIIF-manifest...</span>`;
      let item = null;

      // Ved 32-tegns NB-katalog-ID: slå opp direkte på /catalog/v1/items/<id> først
      if (/^[a-f0-9]{32}$/i.test(queryId)) {
        const directResp = await fetch(
          `https://api.nb.no/catalog/v1/items/${encodeURIComponent(queryId)}`
        );
        if (directResp.ok) {
          item = await directResp.json();
        }
      }

      if (!item) {
        const catalogUrl = `https://api.nb.no/catalog/v1/items?q=${encodeURIComponent(queryId)}&size=5`;
        const resp = await fetch(catalogUrl);
        if (!resp.ok) {
          throw new Error(`NB katalog-API svarte med HTTP ${resp.status}`);
        }
        const data = await resp.json();
        const items = data?._embedded?.items || [];

        // Finn eksakt treff på URN eller ID, eller bruk første treff
        item =
          items.find(
            (it) =>
              it?.metadata?.identifiers?.urn?.toLowerCase() === queryId.toLowerCase() ||
              it?.id?.toLowerCase() === queryId.toLowerCase()
          ) || items[0];
      }

      if (!item) {
        statsBar.innerHTML = `
          <span class="stat-chip" style="color: var(--accent-warm)">
            Fant ikke verket (${queryId}) i Nasjonalbibliotekets katalog.
          </span>
        `;
        return;
      }

      const access = item.accessInfo || {};
      const title = item.metadata?.title || "Ukjent tittel";
      const creators = (item.metadata?.creators || []).join(", ");
      const issued = item.metadata?.originInfo?.issued || "";
      const manifestUrl = item._links?.presentation?.href;

      // Dersom NB-serveren sier at boken ikke kan vises fritt utenfor NB:
      if (access.viewability === "NONE" || access.accessAllowedFrom === "NB") {
        const reason =
          access.legalDepositLoginText ||
          `Tilgang styrt av NB.no: ${access.accessAllowedFrom || "Begrenset"} (${access.license || "opphavsrettsbeskyttet"})`;
        statsBar.innerHTML = `
          <span class="stat-chip" style="color: var(--accent-warm)">
            🔒 Avvist av Nasjonalbibliotekets server for «${title}»: ${reason}
          </span>
        `;
      }

      if (manifestUrl) {
        const displayMeta = {
          title: [title, creators, issued ? `(${issued})` : ""].filter(Boolean).join(" — "),
          accessText: access.isPublicDomain
            ? "Fritt tilgjengelig / Public Domain (NB.no)"
            : access.accessAllowedFrom === "NORWAY"
              ? "Bokhylla (NB.no) – kan leses fra norske IP-adresser"
              : access.accessAllowedFrom === "EVERYWHERE"
                ? "Fritt tilgjengelig (NB.no)"
                : `Tilgang: ${access.accessAllowedFrom || "NB.no"} (${access.license || ""})`,
        };
        await loadIiifManifestUrl(
          manifestUrl,
          preferredPageIndex,
          pageSuffix,
          displayMeta
        );
        return;
      }
    } catch (err) {
      statsBar.innerHTML = `
        <span class="stat-chip" style="color: var(--accent-warm)">
          Feil ved oppslag mot NB.no: ${err.message}
        </span>
      `;
    }
  }

  /**
   * Laster et IIIF Presentation-manifest, bygger sidevelgeren og henter valgt side.
   */
  async function loadIiifManifestUrl(
    manifestUrl,
    preferredPageIndex = null,
    pageSuffix = null,
    metaOverride = null
  ) {
    try {
      statsBar.innerHTML = `<span class="stat-chip">Henter IIIF-manifest...</span>`;
      const resp = await fetch(manifestUrl);
      if (!resp.ok) {
        statsBar.innerHTML = `
          <span class="stat-chip" style="color: var(--accent-warm)">
            🔒 IIIF-serveren avslo tilgang til manifestet (HTTP ${resp.status}).
          </span>
        `;
        return;
      }

      const manifest = await resp.json();
      // IIIF Presentation 2 (sequences[0].canvases) eller 3 (items)
      const canvases = manifest?.sequences?.[0]?.canvases || manifest?.items || [];
      if (canvases.length === 0) {
        statsBar.innerHTML = `
          <span class="stat-chip" style="color: var(--accent-warm)">
            IIIF-manifestet inneholder ingen åpne bilde-canvases (tilgangen kan være begrenset).
          </span>
        `;
        return;
      }

      const pages = canvases
        .map((c, idx) => {
          const img = extractCanvasImage(c);
          if (!img) return null;
          const labelText = iiifLabelText(c?.label);
          const hasLabel = labelText && labelText !== "-";
          // Canvas-ID og -bredde: treff fra tekstsøket (IIIF Content Search) har bokser i canvas-piksler
          img.canvasId = String(c?.["@id"] || c?.id || "").split("#")[0];
          img.canvasWidth = Number(c?.width) || 0;
          if (img.isNb) {
            // NB: sidenummeret står sist i bilde-ID-en (…_0011)
            const tailId = img.serviceId ? img.serviceId.split("_").pop() : String(idx + 1);
            return {
              index: idx,
              label: hasLabel ? `Side ${labelText} (${tailId})` : `Oppslag ${idx + 1} (${tailId})`,
              tailId,
              ...img,
            };
          }
          return {
            index: idx,
            label: hasLabel ? labelText : `Side ${idx + 1}`,
            tailId: String(idx + 1),
            ...img,
          };
        })
        .filter((p) => p && (p.serviceId || p.imageUrl));

      // Velg startside: enten oppgitt pageSuffix, preferredPageIndex eller første tekstside
      let startIdx = 0;
      if (pageSuffix) {
        const found = pages.findIndex(
          (p) => p.tailId.toLowerCase() === pageSuffix.toLowerCase()
        );
        if (found >= 0) startIdx = found;
      } else if (
        typeof preferredPageIndex === "number" &&
        preferredPageIndex >= 0 &&
        preferredPageIndex < pages.length
      ) {
        startIdx = preferredPageIndex;
      } else if (pages.length > 8) {
        startIdx = 6; // Hopp over perm og forsatsblad som standard på bøker
      }

      state.savedCropRatio = null;
      state.cropRect = null;
      const rights = String(manifest.license || manifest.rights || "");
      state.iiifBook = {
        title: metaOverride?.title || iiifLabelText(manifest.label) || "IIIF-dokument",
        accessText:
          metaOverride?.accessText ||
          (/public|publicdomain|mark\/1\.0|zero/i.test(rights)
            ? "Public Domain (levert via IIIF)"
            : rights
              ? `Levert via IIIF (${rights})`
              : "Levert via IIIF"),
        pages,
        currentIndex: startIdx,
        searchService: iiifSearchServiceUrl(manifest),
        docKey: state.currentDoc?.key || null,
      };

      renderIiifBookNavigator();
      loadCurrentIiifBookPage();
      maybeStartPendingSearch();
    } catch (err) {
      statsBar.innerHTML = `
        <span class="stat-chip" style="color: var(--accent-warm)">
          Kunne ikke lese IIIF-manifest (${err.message}). Sjekk at kilden tillater henting fra nettleseren (CORS).
        </span>
      `;
    }
  }

  function renderIiifBookNavigator() {
    const readerViewEl = document.getElementById("reader-view");
    if (!state.iiifBook) {
      iiifBookBar.setAttribute("hidden", "");
      if (readerViewEl) readerViewEl.classList.add("no-book-pager");
      return;
    }

    if (readerViewEl) readerViewEl.classList.remove("no-book-pager");
    iiifBookBar.removeAttribute("hidden");
    bookTitleLabel.textContent = state.iiifBook.title;
    bookAccessLabel.textContent = `${state.iiifBook.accessText} • ${state.iiifBook.pages.length} sider`;

    pageSelect.innerHTML = "";
    state.iiifBook.pages.forEach((p, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      opt.textContent = p.label;
      if (idx === state.iiifBook.currentIndex) opt.selected = true;
      pageSelect.appendChild(opt);
    });

    prevPageBtn.disabled = state.iiifBook.currentIndex <= 0;
    nextPageBtn.disabled =
      state.iiifBook.currentIndex >= state.iiifBook.pages.length - 1;
  }

  function getIiifPageImageUrl(page) {
    if (!page) return "";
    if (!page.serviceId) return page.imageUrl || "";
    const baseService = page.serviceId.replace(/\/$/, "");
    return baseService.endsWith(".jpg")
      ? baseService
      : `${baseService}/full/1200,/0/${page.quality || "default"}.jpg`;
  }

  /**
   * Tekst fra en IIIF-etikett: streng (v2), { "@value" } (v2) eller språkkart som
   * { "en": ["…"], "none": ["…"] } (v3).
   */
  function iiifLabelText(label) {
    if (!label) return "";
    if (typeof label === "string") return label;
    if (Array.isArray(label)) return label.map(iiifLabelText).filter(Boolean).join(" ");
    if (typeof label === "object") {
      if (label["@value"]) return String(label["@value"]);
      for (const lang of ["nb", "no", "nn", "en", "none"]) {
        if (Array.isArray(label[lang]) && label[lang].length) return label[lang].join(" ");
      }
      const first = Object.values(label)[0];
      return Array.isArray(first) ? first.join(" ") : String(first || "");
    }
    return String(label);
  }

  /**
   * Bildetjenesten for en canvas i IIIF Presentation 2 (images[0].resource) eller 3
   * (items[0].items[0].body). Returnerer null når canvasen ikke har noe bilde.
   */
  function extractCanvasImage(canvas) {
    let resource = canvas?.images?.[0]?.resource;
    if (!resource) {
      resource = canvas?.items?.[0]?.items?.[0]?.body;
      if (resource && Array.isArray(resource.items)) resource = resource.items[0]; // Choice
    }
    if (!resource) return null;
    let service = resource.service;
    if (Array.isArray(service)) service = service[0];
    const serviceId = service ? service["@id"] || service.id || null : null;
    const imageUrl = resource["@id"] || resource.id || null;
    const isNb = /(^|\.)nb\.no\//.test(serviceId || imageUrl || "");
    const context = String(service?.["@context"] || "");
    const profile = JSON.stringify(service?.profile || "");
    // Image API 1.x (og NB) bruker «native.jpg»; 2.x og 3.x bruker «default.jpg»
    const isImageApi1 = /\/image\/1\//.test(context) || profile.includes("library.stanford.edu");
    return {
      serviceId,
      imageUrl,
      quality: isNb || isImageApi1 ? "native" : "default",
      isNb,
    };
  }

  function prefetchAdjacentPages() {
    if (!state.iiifBook) {
      if (cacheStatusPill) cacheStatusPill.hidden = true;
      return;
    }

    const pages = state.iiifBook.pages;
    const curr = state.iiifBook.currentIndex;
    const nextPage = pages[curr + 1];
    const nextPage2 = pages[curr + 2];
    const prevPage = pages[curr - 1];

    if (state.iiifBook.isPdf) {
      // Tegn neste side i bakgrunnen, så forrige og to frem
      if (cacheStatusPill) {
        cacheStatusPill.hidden = false;
        cacheStatusPill.textContent = nextPage ? "⏳ Tegner neste side..." : "Siste side";
        cacheStatusPill.classList.toggle("is-ready", !nextPage);
      }
      if (!nextPage) return;
      renderPdfPage(nextPage.pdfPage)
        .then(() => {
          if (state.iiifBook && state.iiifBook.currentIndex === curr && cacheStatusPill) {
            cacheStatusPill.textContent = "⚡ Neste side klar i minnet";
            cacheStatusPill.classList.add("is-ready");
          }
          if (prevPage) renderPdfPage(prevPage.pdfPage).catch(() => {});
          if (nextPage2) renderPdfPage(nextPage2.pdfPage).catch(() => {});
        })
        .catch(() => {});
      return;
    }

    if (!nextPage) {
      if (cacheStatusPill) {
        cacheStatusPill.hidden = false;
        cacheStatusPill.textContent = "Siste side";
        cacheStatusPill.classList.add("is-ready");
      }
      return;
    }

    const nextUrl = getIiifPageImageUrl(nextPage);
    if (pageImageCache.has(nextUrl)) {
      if (cacheStatusPill) {
        cacheStatusPill.hidden = false;
        cacheStatusPill.textContent = "⚡ Neste side klar i minnet";
        cacheStatusPill.classList.add("is-ready");
      }
    } else if (cacheStatusPill) {
      cacheStatusPill.hidden = false;
      cacheStatusPill.textContent = "⏳ Cacher neste side...";
      cacheStatusPill.classList.remove("is-ready");
    }

    // 1. Forhåndslast neste side (høyest prioritet)
    fetchOrGetCachedImage(nextUrl)
      .then(() => {
        if (state.iiifBook && state.iiifBook.currentIndex === curr && cacheStatusPill) {
          cacheStatusPill.textContent = "⚡ Neste side klar i minnet";
          cacheStatusPill.classList.add("is-ready");
        }
        // 2. Når neste side er i boks, forhåndslast også 2 sider frem og forrige side
        if (nextPage2) {
          fetchOrGetCachedImage(getIiifPageImageUrl(nextPage2)).catch(() => {});
        }
        if (prevPage) {
          fetchOrGetCachedImage(getIiifPageImageUrl(prevPage)).catch(() => {});
        }
      })
      .catch(() => {});
  }

  function loadCurrentIiifBookPage() {
    if (!state.iiifBook) return;
    const page = state.iiifBook.pages[state.iiifBook.currentIndex];
    if (!page) return;
    // Vanlig bladning (knapper, sidevalg, sveip): start rullen på nytt fra denne siden
    if (!state.continuousAppend) resetContinuousChain();

    const atStart = state.iiifBook.currentIndex <= 0;
    const atEnd = state.iiifBook.currentIndex >= state.iiifBook.pages.length - 1;
    prevPageBtn.disabled = atStart;
    nextPageBtn.disabled = atEnd;
    if (zenPrevBtn) zenPrevBtn.disabled = atStart;
    if (zenNextBtn) zenNextBtn.disabled = atEnd;
    pageSelect.value = String(state.iiifBook.currentIndex);

    updateZenPageLabel();

    if (page.pdfPage) {
      const wantedIndex = state.iiifBook.currentIndex;
      if (!pdfPageCache.has(page.pdfPage)) {
        statsBar.innerHTML = `<span class="stat-chip">Tegner PDF-side ${page.pdfPage}...</span>`;
      }
      renderPdfPage(page.pdfPage)
        .then((canvas) => {
          // Brukeren kan ha bladd videre mens siden ble tegnet
          if (!state.iiifBook || state.iiifBook.currentIndex !== wantedIndex) return;
          applyLoadedImageToCanvases(canvas);
          prefetchAdjacentPages();
        })
        .catch((err) => {
          statsBar.innerHTML = `
            <span class="stat-chip" style="color: var(--accent-warm)">
              Kunne ikke tegne PDF-side ${page.pdfPage} (${err?.message || err}).
            </span>
          `;
        });
      return;
    }

    const imageUrl = getIiifPageImageUrl(page);
    loadExternalImageUrl(imageUrl, false, () => {
      prefetchAdjacentPages();
    });
  }

  // =========================================================================
  // 3. BILDEANALYSE: GRÅTONER, OTSU-TERSKEL, LINJE- OG ORDSEGMENTERING
  // =========================================================================

  /**
   * 2D Integral Image (Summed-Area Table) som normaliserer lokal belysning
   * på < 3 ms slik at mørke bokrygg-skygger (gutter shadow på pocketbøker)
   * og ujevn mobilbelysning løftes til jevn papirtone uten å miste bokstavkontrast!
   */
  function normalizeGrayWithIntegralImage(rawGray, w, h, targetPaperLum) {
    const sw = w + 1;
    const sat = new Uint32Array(sw * (h + 1));

    // Bygg 2D Summed-Area Table i én enkelt passering
    for (let y = 0; y < h; y++) {
      let rowSum = 0;
      const srcRow = y * w;
      const prevSatRow = y * sw;
      const currSatRow = (y + 1) * sw;
      for (let x = 0; x < w; x++) {
        rowSum += rawGray[srcRow + x];
        sat[currSatRow + x + 1] = sat[prevSatRow + x + 1] + rowSum;
      }
    }

    // Vindusradius (~2.5% av bildets korteste side, typisk 24-32 px -> 49x49..65x65 vindu)
    const R = Math.max(20, Math.round(Math.min(w, h) * 0.026));
    const normGray = new Uint8Array(w * h);
    const normHist = new Uint32Array(256);

    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - R);
      const y1 = Math.min(h - 1, y + R);
      const r0 = y0 * sw;
      const r1 = (y1 + 1) * sw;
      const spanH = y1 - y0 + 1;
      const rowOff = y * w;

      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - R);
        const x1 = Math.min(w - 1, x + R);
        const area = (x1 - x0 + 1) * spanH;

        const sum =
          sat[r1 + x1 + 1] -
          sat[r0 + x1 + 1] -
          sat[r1 + x0] +
          sat[r0 + x0];
        const localMean = sum / area;

        // Kompenser ~6% for at mørke bokstaver inne i vinduet trekker snittet litt ned
        const localPaper = Math.max(48, Math.min(255, localMean * 1.06));
        const val = Math.min(
          255,
          Math.max(0, Math.round((rawGray[rowOff + x] * targetPaperLum) / localPaper))
        );
        normGray[rowOff + x] = val;
        normHist[val]++;
      }
    }

    return { normGray, normHist };
  }

  /**
   * Automatisk deteksjon av hovedtekstsatsen (Auto-Crop):
   * 1. Skreller først bort mørke skannekanter / svarte bokrammer langs ytterkantene.
   * 2. Finner deretter yttergrensene til selve tekstblokken med 2 % luft rundt.
   */
  function autoDetectTextBlockCrop() {
    if (!state.gray || !sourceCanvas.width || !sourceCanvas.height) return null;
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const gray = state.gray;
    const thresh = state.otsuThreshold;

    // 1. Skrell vekk mørke skannerammer ytterst (inntil 14% fra hver kant)
    let minX = 0;
    let maxX = w;
    let minY = 0;
    let maxY = h;

    const maxBorderX = Math.round(w * 0.14);
    const maxBorderY = Math.round(h * 0.12);

    // Sjekk venstre kant for mørke skanningsstriper (> 38% mørke piksler i kolonnen)
    for (let x = 0; x < maxBorderX; x++) {
      let dark = 0;
      for (let y = minY; y < maxY; y += 2) {
        if (gray[y * w + x] < thresh) dark++;
      }
      if (dark / ((maxY - minY) / 2) > 0.38) {
        minX = x + 4;
      } else if (x > minX + 12) {
        break;
      }
    }

    // Sjekk høyre kant for mørke skanningsstriper
    for (let x = w - 1; x > w - maxBorderX; x--) {
      let dark = 0;
      for (let y = minY; y < maxY; y += 2) {
        if (gray[y * w + x] < thresh) dark++;
      }
      if (dark / ((maxY - minY) / 2) > 0.38) {
        maxX = x - 4;
      } else if (x < maxX - 12) {
        break;
      }
    }

    // Sjekk øvre og nedre kant for mørke skanningsstriper
    for (let y = 0; y < maxBorderY; y++) {
      let dark = 0;
      for (let x = minX; x < maxX; x += 2) {
        if (gray[y * w + x] < thresh) dark++;
      }
      if (dark / ((maxX - minX) / 2) > 0.38) {
        minY = y + 4;
      } else if (y > minY + 10) {
        break;
      }
    }

    for (let y = h - 1; y > h - maxBorderY; y--) {
      let dark = 0;
      for (let x = minX; x < maxX; x += 2) {
        if (gray[y * w + x] < thresh) dark++;
      }
      if (dark / ((maxX - minX) / 2) > 0.38) {
        maxY = y - 4;
      } else if (y < maxY - 10) {
        break;
      }
    }

    // 2. Finn tekstsatsens aktive rader og kolonner innenfor det rensede området
    const innerW = Math.max(40, maxX - minX);
    const innerH = Math.max(40, maxY - minY);
    const minRowInk = Math.max(4, Math.round(innerW * 0.01));
    const minColInk = Math.max(4, Math.round(innerH * 0.008));

    let textTop = minY;
    let textBottom = maxY;
    let textLeft = minX;
    let textRight = maxX;

    for (let y = minY; y < maxY; y++) {
      let ink = 0;
      const rowOff = y * w;
      for (let x = minX; x < maxX; x++) {
        if (gray[rowOff + x] < thresh) ink++;
      }
      if (ink >= minRowInk) {
        textTop = y;
        break;
      }
    }

    for (let y = maxY - 1; y > textTop; y--) {
      let ink = 0;
      const rowOff = y * w;
      for (let x = minX; x < maxX; x++) {
        if (gray[rowOff + x] < thresh) ink++;
      }
      if (ink >= minRowInk) {
        textBottom = y;
        break;
      }
    }

    for (let x = minX; x < maxX; x++) {
      let ink = 0;
      for (let y = textTop; y <= textBottom; y++) {
        if (gray[y * w + x] < thresh) ink++;
      }
      if (ink >= minColInk) {
        textLeft = x;
        break;
      }
    }

    for (let x = maxX - 1; x > textLeft; x--) {
      let ink = 0;
      for (let y = textTop; y <= textBottom; y++) {
        if (gray[y * w + x] < thresh) ink++;
      }
      if (ink >= minColInk) {
        textRight = x;
        break;
      }
    }

    const padX = Math.round(w * 0.018);
    const padY = Math.round(h * 0.018);
    const cx = Math.max(0, textLeft - padX);
    const cy = Math.max(0, textTop - padY);
    const cw = Math.min(w - cx, textRight - textLeft + padX * 2);
    const ch = Math.min(h - cy, textBottom - textTop + padY * 2);

    if (cw < w * 0.2 || ch < h * 0.15) {
      return {
        x: minX,
        y: minY,
        w: Math.max(40, maxX - minX),
        h: Math.max(40, maxY - minY),
      };
    }

    return { x: cx, y: cy, w: cw, h: ch };
  }

  function ingestCanvasSource() {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    state.sourceImageData = sourceCtx.getImageData(0, 0, w, h);
    const rgba = state.sourceImageData.data;

    // 1. Beregn rå luminans (gråtoner) og histogram
    const rawGray = new Uint8Array(w * h);
    const rawHist = new Uint32Array(256);

    for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
      // ITU-R BT.601 luminans
      const lum = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
      rawGray[p] = lum;
      rawHist[lum]++;
    }

    const rawOtsu = computeOtsuThreshold(rawHist, w * h);

    // 2. Mål den faktiske papirfargen fra lyse bakgrunnspiksler midt på siden
    // slik at "Renset blekk (Papirtone)" får samme behagelige varme bakgrunn som originalen!
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let countPaper = 0;
    const sampleStep = Math.max(4, Math.floor((w * h) / 4000));
    const paperCutoff = Math.min(245, rawOtsu + 18);

    for (let p = 0; p < rawGray.length; p += sampleStep) {
      if (rawGray[p] >= paperCutoff) {
        const idx = p * 4;
        sumR += rgba[idx];
        sumG += rgba[idx + 1];
        sumB += rgba[idx + 2];
        countPaper++;
      }
    }

    if (countPaper > 20) {
      // Rå papirlyshet (før skyggeutjevning) – brukes til å lyse opp originalutklippene så de
      // smelter inn i bakgrunnen
      state.rawPaperLum =
        (0.299 * sumR + 0.587 * sumG + 0.114 * sumB) / countPaper;
      state.rawPaperHex = `rgb(${Math.round(sumR / countPaper)}, ${Math.round(sumG / countPaper)}, ${Math.round(sumB / countPaper)})`;
      // Bland 82% målt papirfarge med 18% varm kremhvit (#faf6ed) så den alltid er behagelig og ren
      const r = Math.round((sumR / countPaper) * 0.82 + 250 * 0.18);
      const g = Math.round((sumG / countPaper) * 0.82 + 246 * 0.18);
      const b = Math.round((sumB / countPaper) * 0.82 + 237 * 0.18);
      state.sampledPaperHex = `rgb(${r}, ${g}, ${b})`;
    } else {
      state.sampledPaperHex = "#f6efe0";
      state.rawPaperLum = null;
      state.rawPaperHex = null;
    }
    liquidReader.style.setProperty("--sampled-paper-bg", state.sampledPaperHex);

    // 3. Lokal adaptiv skyggefjerning via 2D Integral Image (Summed-Area Table)
    if (state.useAdaptiveShadow) {
      const { normGray, normHist } = normalizeGrayWithIntegralImage(
        rawGray,
        w,
        h,
        state.paperMedianLum
      );
      state.gray = normGray;
      state.otsuThreshold = computeOtsuThreshold(normHist, w * h);
    } else {
      state.gray = rawGray;
      state.otsuThreshold = rawOtsu;
    }

    runSegmentationAndRender();
  }

  /**
   * Roterer kilde-canvaset (fra tapsfri rawMasterCanvas) med angleDeg grader
   * for å rette opp skjeve pocketbok-skanninger eller mobilbilder.
   */
  function applyDeskewRotation(angleDeg) {
    if (!rawMasterCanvas.width || !rawMasterCanvas.height) return;
    state.deskewAngle = angleDeg;
    if (deskewSlider) {
      deskewSlider.value = String(angleDeg);
      deskewOutput.textContent = `${angleDeg > 0 ? "+" : ""}${angleDeg.toFixed(1)}°`;
    }

    const w = rawMasterCanvas.width;
    const h = rawMasterCanvas.height;
    sourceCtx.save();
    sourceCtx.fillStyle = state.sampledPaperHex || "#f6efe0";
    sourceCtx.fillRect(0, 0, w, h);
    sourceCtx.translate(w / 2, h / 2);
    sourceCtx.rotate((angleDeg * Math.PI) / 180);
    sourceCtx.drawImage(rawMasterCanvas, -w / 2, -h / 2);
    sourceCtx.restore();

    ingestCanvasSource();
  }

  /**
   * Finner automatisk den rotasjonsvinkelen (-5.5° .. +5.5°) som gir skarpest
   * horisontal linjeseparasjon (maksimal varians i horisontal projeksjonsprofil).
   */
  function autoDetectSkewAngle() {
    if (!rawMasterCanvas.width || !state.gray) return;
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const roi = state.cropRect || {
      x: Math.round(w * 0.1),
      y: Math.round(h * 0.1),
      w: Math.round(w * 0.8),
      h: Math.round(h * 0.8),
    };

    // Hent uroterte gråtoner fra rawMasterCanvas
    const rawData = rawMasterCtx.getImageData(0, 0, w, h).data;
    const rawGray = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < rawData.length; i += 4, p++) {
      rawGray[p] = (rawData[i] * 77 + rawData[i + 1] * 150 + rawData[i + 2] * 29) >> 8;
    }

    const thresh = state.otsuThreshold;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const x0 = Math.max(0, Math.round(roi.x));
    const x1 = Math.min(w - 1, Math.round(roi.x + roi.w));
    const y0 = Math.max(0, Math.round(roi.y));
    const y1 = Math.min(h - 1, Math.round(roi.y + roi.h));
    const roiH = Math.max(1, y1 - y0);

    let bestAngle = 0;
    let bestScore = -1;

    // Søk med 0.25 graders oppløsning fra -5.5° til +5.5°
    for (let deg = -5.5; deg <= 5.5; deg += 0.25) {
      const rad = (-deg * Math.PI) / 180;
      const cosA = Math.cos(rad);
      const sinA = Math.sin(rad);
      const rowHist = new Uint16Array(roiH);

      // Sample hver 2. piksel i x og y for lynraskt søk (< 15 ms)
      for (let y = y0; y < y1; y += 2) {
        const dy = y - cy;
        for (let x = x0; x < x1; x += 2) {
          if (rawGray[y * w + x] < thresh) {
            const dx = x - cx;
            const rotY = Math.round( -dx * sinA + dy * cosA + cy ) - y0;
            if (rotY >= 0 && rotY < roiH) {
              rowHist[rotY]++;
            }
          }
        }
      }

      // Beregn summen av kvadrerte rad-forskjeller (høyest når tekstlinjer og mellomrom er helt horisontale)
      let score = 0;
      for (let r = 1; r < roiH; r++) {
        const diff = rowHist[r] - rowHist[r - 1];
        score += diff * diff;
      }

      if (score > bestScore) {
        bestScore = score;
        bestAngle = deg;
      }
    }

    applyDeskewRotation(bestAngle);
  }

  function computeOtsuThreshold(hist, totalPixels) {
    // 1. Finn papirets typiske lysstyrke (65-persentilen av pikslene på siden).
    // På tittelsider eller nesten tomme sider (der >98% av pikslene er papir)
    // vil vanlig Otsu ellers dele selve papir-gradienten i to og tolke halve papiret som blekk!
    let cum = 0;
    let paperLum = 215;
    const targetPaperRank = totalPixels * 0.65;
    for (let t = 0; t < 256; t++) {
      cum += hist[t];
      if (cum >= targetPaperRank) {
        paperLum = t;
        break;
      }
    }
    state.paperMedianLum = paperLum;

    let sum = 0;
    for (let t = 0; t < 256; t++) sum += t * hist[t];

    let sumB = 0;
    let wB = 0;
    let maxVariance = 0;
    let threshold = 135;

    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;

      const wF = totalPixels - wB;
      if (wF === 0) break;

      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;

      const betweenVar = wB * wF * (mB - mF) * (mB - mF);
      if (betweenVar > maxVariance) {
        maxVariance = betweenVar;
        threshold = t;
      }
    }

    // Sikre at blekk-terskelen alltid ligger minst 34 nivåer mørkere enn selve papirbakgrunnen!
    // Dette forhindrer at papir-støy på tittelsider (som Skrams "Sommer") utløser gigantiske konturer.
    const maxSafeInkThreshold = Math.max(55, paperLum - 34);
    return Math.min(threshold, maxSafeInkThreshold);
  }

  /**
   * Hovedpipeline for å finne tekstlinjer og ord innenfor aktivt utsnitt (cropRect).
   */
  /**
   * Segmenterer ett område av siden (regionRect, eller hele siden når den er null) i
   * linjer og ord. Returnerer { lines, words, paragraphCount, hyphenJoinCount, medianLineHeight }.
   */
  function segmentRegion(regionRect, inkThreshold) {
    const fullW = sourceCanvas.width;
    const fullH = sourceCanvas.height;

    let x0;
    let y0;
    let x1;
    let y1;

    if (regionRect) {
      x0 = Math.max(0, Math.min(fullW - 1, Math.round(regionRect.x)));
      y0 = Math.max(0, Math.min(fullH - 1, Math.round(regionRect.y)));
      x1 = Math.max(
        x0 + 1,
        Math.min(fullW, Math.round(regionRect.x + regionRect.w))
      );
      y1 = Math.max(
        y0 + 1,
        Math.min(fullH, Math.round(regionRect.y + regionRect.h))
      );
    } else {
      // Start helt ute ved 0 (så tett beskårne NB-sider der teksten starter 8 px fra kanten
      // aldri mister første bokstav!), og skrell KUN bort kontinuerlige vertikale/horisontale
      // skannerstriper (> 28 % mørke piksler gjennom hele sidens høyde/bredde) innenfor de ytterste 1,2 %.
      x0 = 0;
      x1 = fullW;
      y0 = 0;
      y1 = fullH;

      const maxBorderScanX = Math.min(14, Math.round(fullW * 0.013));
      const maxBorderScanY = Math.min(14, Math.round(fullH * 0.01));
      const sampleRows = Math.max(1, Math.floor(fullH / 2));

      let lastLeftStripe = -1;
      for (let c = 0; c < maxBorderScanX; c++) {
        let dark = 0;
        for (let y = 0; y < fullH; y += 2) {
          if (state.gray[y * fullW + c] < inkThreshold) dark++;
        }
        if (dark / sampleRows > 0.28) {
          lastLeftStripe = c;
        }
      }
      if (lastLeftStripe >= 0) {
        x0 = Math.min(fullW - 2, lastLeftStripe + 2);
      }

      let lastRightStripe = fullW;
      for (let c = fullW - 1; c >= fullW - maxBorderScanX; c--) {
        let dark = 0;
        for (let y = 0; y < fullH; y += 2) {
          if (state.gray[y * fullW + c] < inkThreshold) dark++;
        }
        if (dark / sampleRows > 0.28) {
          lastRightStripe = c;
        }
      }
      if (lastRightStripe < fullW) {
        x1 = Math.max(x0 + 1, lastRightStripe - 1);
      }

      const sampleCols = Math.max(1, Math.floor((x1 - x0) / 2));
      let lastTopStripe = -1;
      for (let r = 0; r < maxBorderScanY; r++) {
        let dark = 0;
        const ro = r * fullW;
        for (let x = x0; x < x1; x += 2) {
          if (state.gray[ro + x] < inkThreshold) dark++;
        }
        if (dark / sampleCols > 0.28) {
          lastTopStripe = r;
        }
      }
      if (lastTopStripe >= 0) {
        y0 = Math.min(fullH - 2, lastTopStripe + 2);
      }

      let lastBotStripe = fullH;
      for (let r = fullH - 1; r >= fullH - maxBorderScanY; r--) {
        let dark = 0;
        const ro = r * fullW;
        for (let x = x0; x < x1; x += 2) {
          if (state.gray[ro + x] < inkThreshold) dark++;
        }
        if (dark / sampleCols > 0.28) {
          lastBotStripe = r;
        }
      }
      if (lastBotStripe < fullH) {
        y1 = Math.max(y0 + 1, lastBotStripe - 1);
      }
    }

    const roiW = Math.max(1, x1 - x0);
    const roiH = Math.max(1, y1 - y0);

    // --- STEG A: Horisontal projeksjon (antall blekkpiksler per rad) ---
    // For selve linjedeteksjonen (rowCounts) måler vi de indre 92 % av bredden dersom
    // brukeren ikke har valgt manuelt utsnitt, slik at eventuelle skygger/stempler
    // helt ute i margen aldri kan koble sammen to linjer!
    const projX0 = regionRect ? x0 : Math.max(x0, Math.round(fullW * 0.035));
    const projX1 = regionRect ? x1 : Math.min(x1, Math.round(fullW * 0.965));
    const rowCounts = new Float32Array(roiH);
    for (let r = 0; r < roiH; r++) {
      const rowOffset = (y0 + r) * fullW;
      let ink = 0;
      for (let c = projX0; c < projX1; c++) {
        if (state.gray[rowOffset + c] < inkThreshold) {
          ink++;
        }
      }
      rowCounts[r] = ink;
    }

    // Glatt ut rad-profilen med et 3-punkts filter for å unngå falske brudd
    const smoothRows = new Float32Array(roiH);
    for (let r = 0; r < roiH; r++) {
      const prev = rowCounts[Math.max(0, r - 1)];
      const curr = rowCounts[r];
      const next = rowCounts[Math.min(roiH - 1, r + 1)];
      smoothRows[r] = (prev + curr * 2 + next) / 4;
    }

    // En rad regnes som aktiv tekstlinje når den har nok blekkpiksler
    const minRowInk = Math.max(3, Math.round(roiW * 0.008));
    const rawLineBands = [];
    let inLine = false;
    let bandStart = 0;

    for (let r = 0; r < roiH; r++) {
      if (!inLine && smoothRows[r] >= minRowInk) {
        inLine = true;
        bandStart = r;
      } else if (inLine && smoothRows[r] < minRowInk) {
        inLine = false;
        rawLineBands.push({ top: bandStart, bottom: r - 1 });
      }
    }
    if (inLine) {
      rawLineBands.push({ top: bandStart, bottom: roiH - 1 });
    }

    // Slå kun sammen bånd over <= 2 pikslers hull dersom minst ett av båndene er et
    // tynt diakritisk fragment (<= 8 px, f.eks. prikk over i/å). To fullhøyde tekstlinjer
    // skal ALDRI slås sammen bare fordi en descender kom nær en ascender på linjen under!
    const mergedBands = [];
    for (const band of rawLineBands) {
      if (mergedBands.length > 0) {
        const prev = mergedBands[mergedBands.length - 1];
        const prevH = prev.bottom - prev.top + 1;
        const currH = band.bottom - band.top + 1;
        if (band.top - prev.bottom <= 2 && Math.min(prevH, currH) <= 8) {
          prev.bottom = band.bottom;
          continue;
        }
      }
      mergedBands.push({ ...band });
    }

    // Filtrer bort støy-linjer (< 6px) og ekstremt høye bånd (> 260px, f.eks. helsides ramme/illustrasjon)
    const maxAllowedBandH = Math.max(180, Math.round(roiH * 0.22));
    const preValidBands = mergedBands.filter((b) => {
      const bh = b.bottom - b.top + 1;
      return bh >= 6 && bh <= maxAllowedBandH;
    });

    // Estimer typisk enkeltlinje-høyde (35-persentil av bånd >= 12 px) og splitt
    // eventuelle sammensmeltede dobbelt-/trippellinjer (bh >= refSingleH * 1.65) i bølgedalen!
    const tallHeights = preValidBands
      .map((b) => b.bottom - b.top + 1)
      .filter((h) => h >= 12)
      .sort((a, b) => a - b);
    const refSingleH =
      tallHeights.length > 0
        ? tallHeights[Math.floor(tallHeights.length * 0.35)]
        : 28;

    /**
     * En linje med svært stor skrift (tittel, overskrift i versaler) har også et tynt punkt
     * midt i bokstavene, og ble delt på tvers (Sult s. 8, «SULT»). Mellom to linjer fortsetter
     * nesten ingen strek gjennom dalen; i store bokstaver går stammene (U, L, T) tvers gjennom.
     * Sant når minst 30 % av blekk-kolonnene i raden er sammenhengende strek et godt stykke
     * både over og under.
     */
    function strokesCrossRow(r) {
      const reach = Math.max(4, Math.round(refSingleH * 0.35));
      if (r - reach < 0 || r + reach >= roiH) return false;
      let inkCols = 0;
      let crossing = 0;
      for (let c = 0; c < roiW; c++) {
        const col = x0 + c;
        if (state.gray[(y0 + r) * fullW + col] >= inkThreshold) continue;
        inkCols++;
        let k = 1;
        while (k <= reach && state.gray[(y0 + r - k) * fullW + col] < inkThreshold) k++;
        if (k <= reach) continue;
        k = 1;
        while (k <= reach && state.gray[(y0 + r + k) * fullW + col] < inkThreshold) k++;
        if (k > reach) crossing++;
      }
      return inkCols >= 3 && crossing >= inkCols * 0.3;
    }

    function splitMultiLineBand(top, bottom) {
      const bh = bottom - top + 1;
      if (bh < refSingleH * 1.65) {
        return [{ top, bottom }];
      }
      const margin = Math.max(10, Math.round(refSingleH * 0.55));
      if (top + margin >= bottom - margin) {
        return [{ top, bottom }];
      }
      let minVal = Infinity;
      let minR = -1;
      for (let r = top + margin; r <= bottom - margin; r++) {
        if (smoothRows[r] < minVal) {
          minVal = smoothRows[r];
          minR = r;
        }
      }
      if (minR <= top || minR >= bottom) {
        return [{ top, bottom }];
      }
      let peakTop = 0;
      for (let r = top; r < minR; r++) {
        if (smoothRows[r] > peakTop) peakTop = smoothRows[r];
      }
      let peakBot = 0;
      for (let r = minR + 1; r <= bottom; r++) {
        if (smoothRows[r] > peakBot) peakBot = smoothRows[r];
      }
      if (minVal <= Math.min(peakTop, peakBot) * 0.45 && !strokesCrossRow(minR)) {
        return [
          ...splitMultiLineBand(top, minR - 1),
          ...splitMultiLineBand(minR + 1, bottom),
        ];
      }
      return [{ top, bottom }];
    }

    const splitBands = [];
    for (const b of preValidBands) {
      splitBands.push(...splitMultiLineBand(b.top, b.bottom));
    }

    // Tynne bånd rett under en linje er avkuttede underlengder (halen på y, g, p) fra den
    // linjen, ikke en egen tekstlinje. Slå dem sammen med linjen over, ellers blir halene
    // egne «ord» og bindestrek-sammensyingen limer forrige linjes orddeling til en hale.
    // (En rad med prikker/skilletegn ligger mye lenger unna og beholdes som egen linje.)
    const validBands = [];
    for (const b of splitBands) {
      const prev = validBands[validBands.length - 1];
      const bh = b.bottom - b.top + 1;
      if (
        prev &&
        bh < refSingleH * 0.3 &&
        b.top - prev.bottom <= refSingleH * 0.25
      ) {
        prev.bottom = b.bottom;
        continue;
      }
      validBands.push({ ...b });
    }

    // --- Reserve for håndskrift og tett sats: linjer fra linjeavstanden (autokorrelasjon) ---
    // Mellom håndskrevne linjer blir radene aldri helt tomme (opp-/nedstreker, flekker), så
    // båndene over smelter sammen til noen få, altfor høye bånd som forkastes. Da finnes
    // linjeavstanden P med autokorrelasjon av radprofilen, og linjene deles i dalene
    // (lokale minimum minst 0,6·P fra hverandre). Trykte sider treffer ikke denne reserven.
    const tallInkRows = mergedBands
      .filter((b) => b.bottom - b.top + 1 > maxAllowedBandH)
      .reduce((sum, b) => sum + (b.bottom - b.top + 1), 0);
    if (tallInkRows > roiH * 0.4) {
      const pitchBands = bandsFromLinePitch();
      if (pitchBands.length >= 2) {
        validBands.length = 0;
        validBands.push(...pitchBands);
      }
    }

    function bandsFromLinePitch() {
      // Glatt kraftig (±3 rader) før analyse
      const prof = new Float32Array(roiH);
      for (let r = 0; r < roiH; r++) {
        let sum = 0;
        let n = 0;
        for (let k = -3; k <= 3; k++) {
          const rr = r + k;
          if (rr >= 0 && rr < roiH) {
            sum += smoothRows[rr];
            n++;
          }
        }
        prof[r] = sum / n;
      }
      let mean = 0;
      for (let r = 0; r < roiH; r++) mean += prof[r];
      mean /= Math.max(1, roiH);
      // Autokorrelasjon over plausible linjeavstander
      const minLag = 12;
      const maxLag = Math.min(160, Math.floor(roiH / 3));
      let bestLag = 0;
      let bestCorr = 0;
      for (let lag = minLag; lag <= maxLag; lag++) {
        let corr = 0;
        for (let r = 0; r + lag < roiH; r++) {
          corr += (prof[r] - mean) * (prof[r + lag] - mean);
        }
        corr /= roiH - lag;
        if (corr > bestCorr) {
          bestCorr = corr;
          bestLag = lag;
        }
      }
      if (bestLag === 0) return [];
      // Lokale minimum (daler) med minst 0,6·P avstand
      const halfWin = Math.max(3, Math.round(bestLag * 0.35));
      const minima = [];
      for (let r = 1; r < roiH - 1; r++) {
        let isMin = true;
        for (let k = -halfWin; k <= halfWin && isMin; k++) {
          const rr = r + k;
          if (rr >= 0 && rr < roiH && prof[rr] < prof[r]) isMin = false;
        }
        if (!isMin) continue;
        if (minima.length && r - minima[minima.length - 1] < bestLag * 0.6) continue;
        minima.push(r);
      }
      // Bånd mellom dalene (med tomme kanter i topp og bunn som første/siste grense)
      const cuts = [0, ...minima, roiH - 1];
      const bands = [];
      for (let i = 0; i < cuts.length - 1; i++) {
        const top = cuts[i] + (i === 0 ? 0 : 1);
        const bottom = cuts[i + 1] - 1;
        if (bottom - top + 1 < Math.max(6, bestLag * 0.4)) continue;
        let ink = 0;
        for (let r = top; r <= bottom; r++) ink += smoothRows[r];
        if (ink / (bottom - top + 1) < minRowInk) continue;
        bands.push({ top, bottom });
      }
      return bands;
    }

    // --- Viste formler: slå sammen tett påfølgende, dypt innrykkede og korte bånd ---
    // En brøk (teller over nevner) eller en formel over flere linjer deles ellers i separate
    // linjer, og hver del klippes. Slike bånd slås sammen til én høy linje.
    if (validBands.length >= 3) {
      const extents = validBands.map((b) => {
        let left = -1;
        let right = -1;
        for (let c = 0; c < roiW; c += 2) {
          for (let r = b.top; r <= b.bottom; r += 2) {
            if (state.gray[(y0 + r) * fullW + x0 + c] < inkThreshold) {
              if (left < 0) left = c;
              right = c;
              break;
            }
          }
        }
        return { left, right };
      });
      const lefts = extents.map((e) => e.left).filter((v) => v >= 0).sort((a, b) => a - b);
      const rights = extents.map((e) => e.right).filter((v) => v >= 0).sort((a, b) => a - b);
      const regionLeft = lefts[Math.floor(lefts.length * 0.1)] ?? 0;
      const regionRight = rights[Math.floor(rights.length * 0.9)] ?? roiW - 1;
      const regionSpan = Math.max(40, regionRight - regionLeft);
      const isDisplayBand = (i) =>
        extents[i].left >= 0 &&
        extents[i].left - regionLeft >= Math.max(refSingleH * 1.6, regionSpan * 0.08) &&
        extents[i].right - extents[i].left < regionSpan * 0.65;
      const merged = [];
      for (let i = 0; i < validBands.length; i++) {
        const b = { ...validBands[i] };
        const prev = merged[merged.length - 1];
        if (
          prev &&
          prev.isDisplay &&
          isDisplayBand(i) &&
          b.top - prev.bottom <= refSingleH * 0.6 &&
          Math.min(prev.right, extents[i].right) - Math.max(prev.left, extents[i].left) >
            0.3 * Math.min(prev.right - prev.left, extents[i].right - extents[i].left)
        ) {
          prev.bottom = b.bottom;
          prev.left = Math.min(prev.left, extents[i].left);
          prev.right = Math.max(prev.right, extents[i].right);
          prev.isTall = true;
          continue;
        }
        b.isDisplay = isDisplayBand(i);
        b.left = extents[i].left;
        b.right = extents[i].right;
        merged.push(b);
      }
      if (merged.length !== validBands.length) {
        validBands.length = 0;
        validBands.push(...merged);
      }
    }

    // Beregn median linjehøyde og median linjeavstand (for å oppdage avsnittsskift!)
    const heights = validBands.map((b) => b.bottom - b.top + 1);
    const medianLineHeight = computeMedian(heights) || 24;

    const lineGaps = [];
    for (let i = 1; i < validBands.length; i++) {
      lineGaps.push(validBands[i].top - validBands[i - 1].bottom);
    }
    const medianLineGap = computeMedian(lineGaps) || Math.round(medianLineHeight * 0.45);

    // --- STEG A2: Masker smale blekkblokker langt utenfor tekstsatsen (sidekant, skygge, støv) ---
    // Vertikal projeksjon over ALLE tekstlinjene samlet: kolonner grupperes i blokker (hull
    // < 1,5 linjehøyder slås sammen). Den bredeste blokken er tekstsatsen. Andre blokker som er
    // smale (< 1 linjehøyde) og ligger minst 1,5 linjehøyder unna, er typisk en mørk sidekant
    // eller bokrygg som ellers blir egne «ord» (vertikale streker) ytterst på hver linje, og som
    // da også hindrer bindestrek-gjenkjenningen på linjen. Brede blokker (ekstra spalter) beholdes.
    const maskedColumns = new Uint8Array(roiW);
    if (validBands.length >= 3) {
      const pageColInk = new Uint32Array(roiW);
      for (const band of validBands) {
        for (let y = y0 + band.top; y <= y0 + band.bottom; y++) {
          const rowOff = y * fullW + x0;
          for (let c = 0; c < roiW; c++) {
            if (state.gray[rowOff + c] < inkThreshold) pageColInk[c]++;
          }
        }
      }
      const mergeGap = Math.round(medianLineHeight * 1.5);
      // Kolonner med bare 1–2 blekkpiksler (spredte støvkorn i margen) teller ikke, ellers
      // bygger de bro mellom tekstsatsen og sidekanten.
      const minSignificantColInk = 3;
      const colBlocks = [];
      let blockStart = -1;
      let lastInkCol = -1;
      for (let c = 0; c < roiW; c++) {
        if (pageColInk[c] < minSignificantColInk) continue;
        if (blockStart < 0) {
          blockStart = c;
        } else if (c - lastInkCol - 1 >= mergeGap) {
          colBlocks.push({ left: blockStart, right: lastInkCol });
          blockStart = c;
        }
        lastInkCol = c;
      }
      if (blockStart >= 0) colBlocks.push({ left: blockStart, right: lastInkCol });

      if (colBlocks.length >= 2) {
        let mainBlock = colBlocks[0];
        for (const b of colBlocks) {
          if (b.right - b.left > mainBlock.right - mainBlock.left) mainBlock = b;
        }
        for (const b of colBlocks) {
          if (b === mainBlock) continue;
          if (b.right - b.left + 1 < medianLineHeight) {
            const maskL = Math.max(0, b.left - 3);
            const maskR = Math.min(roiW - 1, b.right + 3);
            for (let c = maskL; c <= maskR; c++) maskedColumns[c] = 1;
          }
        }
      }
    }
    // Frittstående ord med mindre blekk enn dette er støvkorn (et punktum har ca. 2–3× så mye)
    const minIsolatedInkPixels = Math.max(6, Math.round(medianLineHeight * medianLineHeight * 0.008));

    // --- STEG B: Vertikal projeksjon og ordskille per linje ---
    const lines = [];
    const allWords = [];
    let wordCounter = 0;

    validBands.forEach((band, lineIdx) => {
      const absTop = y0 + band.top;
      const absBottom = y0 + band.bottom;
      const bandH = absBottom - absTop + 1;

      // Finn linjens "kjerne-sentrum" (tyngdepunktet av blekk) for baseline-justering
      let weightedRowSum = 0;
      let totalRowInk = 0;
      for (let r = band.top; r <= band.bottom; r++) {
        weightedRowSum += (y0 + r) * smoothRows[r];
        totalRowInk += smoothRows[r];
      }
      const yCore = totalRowInk > 0 ? weightedRowSum / totalRowInk : (absTop + absBottom) / 2;

      // Tell blekkpiksler per kolonne innenfor denne linjen
      const colCounts = new Uint16Array(roiW);
      for (let c = 0; c < roiW; c++) {
        if (maskedColumns[c]) {
          colCounts[c] = 0;
          continue;
        }
        const absX = x0 + c;
        let colInk = 0;
        for (let y = absTop; y <= absBottom; y++) {
          if (state.gray[y * fullW + absX] < inkThreshold) {
            colInk++;
          }
        }
        colCounts[c] = colInk;
      }

      // Finn sammenhengende horisontale blekk-segmenter (bokstaver eller bokstavgrupper)
      const minColInk = 1;
      const charRuns = [];
      let inRun = false;
      let runStart = 0;

      for (let c = 0; c < roiW; c++) {
        if (!inRun && colCounts[c] >= minColInk) {
          inRun = true;
          runStart = c;
        } else if (inRun && colCounts[c] < minColInk) {
          inRun = false;
          charRuns.push({ left: runStart, right: c - 1 });
        }
      }
      if (inRun) {
        charRuns.push({ left: runStart, right: roiW - 1 });
      }

      if (charRuns.length === 0) return;

      // Analyser gapene mellom segmentene i linjen for å skille bokstav-avstand fra ord-mellomrom.
      // Et ordskille (space) i typografi er typisk ~22%–35% av linjehøyden, skalert med brukerens slider.
      const baseSpaceThreshold = Math.max(
        2.5,
        (bandH * 0.24) / state.spaceSensitivity
      );

      // Sifre og skrift med fast tegnbredde (Courier i URL-er) gir hvert tegn like bred plass,
      // så smale tegn (1, i, l, ., /) får tomrom rundt seg som ser ut som ordmellomrom
      // («71 3,91 3», «1 890»). Kjennetegnet er at avstanden fra midten av ett tegn til midten
      // av det neste er den samme også rundt de smale tegnene; i vanlig skrift er den mindre
      // ved et smalt tegn. Et tomrom slås sammen når:
      // - tegnavstanden i nabolaget er jevn (minst fire avstander innen ±8 % av medianen p),
      // - avstanden over tomrommet er p (±15 %; et ordmellomrom i slik skrift er ca. 2p),
      // - et av tegnene ved tomrommet er smalt, og avstanden på dets andre side også er p (±12 %).
      const runCenter = (r) => (r.left + r.right) / 2;
      const runWidth = (r) => r.right - r.left + 1;
      // Støvkorn limes aldri på et ord (da skjules f.eks. en bindestrek ved linjeslutt, Sult s. 15)
      const runInk = (r) => {
        let n = 0;
        for (let c = r.left; c <= r.right; c++) n += colCounts[c];
        return n;
      };
      const isDust = (i) => runInk(charRuns[i]) < minIsolatedInkPixels;
      const pitchAt = (k) => runCenter(charRuns[k]) - runCenter(charRuns[k - 1]);
      function isMonospaceGap(i) {
        if (isDust(i - 1) || isDust(i)) return false;
        const gap = charRuns[i].left - charRuns[i - 1].right - 1;
        if (gap > bandH * 0.6) return false;
        const lo = Math.max(1, i - 4);
        const hi = Math.min(charRuns.length - 1, i + 4);
        const pitches = [];
        const widths = [];
        for (let k = lo; k <= hi; k++) if (k !== i) pitches.push(pitchAt(k));
        for (let k = lo - 1; k <= hi; k++) widths.push(runWidth(charRuns[k]));
        if (pitches.length < 3) return false;
        const p = computeMedian(pitches);
        // (toleransene er minst ca. 1 px: midtpunktene er avrundet til halve piksler)
        if (pitches.filter((d) => Math.abs(d - p) <= Math.max(p * 0.08, 1)).length < 4) return false;
        if (Math.abs(pitchAt(i) - p) > Math.max(p * 0.15, 1.5)) return false;
        const narrowW = computeMedian(widths) * 0.6;
        const near = (d) => Math.abs(d - p) <= Math.max(p * 0.12, 1.25);
        const leftNarrow = runWidth(charRuns[i - 1]) < narrowW;
        const rightNarrow = runWidth(charRuns[i]) < narrowW;
        if (!leftNarrow && !rightNarrow) return false;
        if (leftNarrow && i - 2 >= 0 && !near(pitchAt(i - 1))) return false;
        if (rightNarrow && i + 1 < charRuns.length && !near(pitchAt(i + 1))) return false;
        return true;
      }

      // Ordmellomrommene på én linje er nesten like store (også i blokkjustert tekst). Et tomrom
      // over terskelen ved et smalt tegn (punktum, komma, 1, i) som er under 60 % av
      // linjens typiske mellomrom, er luft rundt tegnet («0. 1» i «0.1 s.», «1900–1950»).
      // Typisk mellomrom = 25-persentilen av tomrommene over terskelen (ikke medianen: i
      // tabellrader trekker de store celleavstandene opp). Uten kravet om smalt tegn slo dette
      // sammen ekte ord i gammel sats («ingen Ovn», Sult s. 14–16).
      let minLineSpace = Infinity;
      let narrowRunW = 0;
      if (state.useMonoPitch) {
        const spaceGaps = [];
        for (let i = 1; i < charRuns.length; i++) {
          const gap = charRuns[i].left - charRuns[i - 1].right - 1;
          if (gap >= baseSpaceThreshold) spaceGaps.push(gap);
        }
        if (spaceGaps.length >= 4) {
          spaceGaps.sort((a, b) => a - b);
          const typical = spaceGaps[Math.floor((spaceGaps.length - 1) * 0.25)];
          minLineSpace = typical * 0.6;
          narrowRunW = computeMedian(charRuns.map(runWidth)) * 0.6;
        }
      }
      const isNarrowGapBelowLineSpace = (i, gap) =>
        gap < minLineSpace &&
        !isDust(i - 1) &&
        !isDust(i) &&
        (runWidth(charRuns[i - 1]) < narrowRunW || runWidth(charRuns[i]) < narrowRunW);

      const wordSpans = [];
      let currentWord = { left: charRuns[0].left, right: charRuns[0].right };

      for (let i = 1; i < charRuns.length; i++) {
        const gap = charRuns[i].left - currentWord.right - 1;
        if (
          gap >= baseSpaceThreshold &&
          !(state.useMonoPitch && (isNarrowGapBelowLineSpace(i, gap) || isMonospaceGap(i)))
        ) {
          wordSpans.push(currentWord);
          currentWord = { left: charRuns[i].left, right: charRuns[i].right };
        } else {
          currentWord.right = charRuns[i].right;
        }
      }
      wordSpans.push(currentWord);

      // Normaliser utklippshøyden rundt yCore slik at alle ord i en linje
      // har felles baseline og lik høyde når de flyter fritt i Tilereflow!
      const baseHalfTop = Math.round(medianLineHeight * 0.64);
      const baseHalfBottom = Math.round(medianLineHeight * 0.54);
      // Hvis linjen har ekstra store fonter (f.eks. tittel/overskrift), legg til
      // symmetrisk polstring både oppe og nede slik at (paddedHalfTop - paddedHalfBottom)
      // og dermed grunnlinjens posisjon fra midten av ord-canvaset forblir 100 % konstant!
      const extraSymmetricPad =
        bandH > medianLineHeight * 1.25
          ? Math.max(0, Math.ceil((bandH - medianLineHeight * 1.15) * 0.5))
          : 0;

      const paddedHalfTop = state.useDejaggBaseline
        ? baseHalfTop + extraSymmetricPad
        : Math.max(
            baseHalfTop,
            Math.round(yCore - absTop + 3)
          );
      const paddedHalfBottom = state.useDejaggBaseline
        ? baseHalfBottom + extraSymmetricPad
        : Math.max(
            baseHalfBottom,
            Math.round(absBottom - yCore + 3)
          );

      const normTop = Math.max(y0, Math.round(yCore - paddedHalfTop));
      const normBottom = Math.min(y1 - 1, Math.round(yCore + paddedHalfBottom));
      const normH = state.useDejaggBaseline
        ? Math.max(6, paddedHalfTop + paddedHalfBottom + 1)
        : Math.max(6, normBottom - normTop + 1);

      /**
       * Måler x-høyden (øvre og nedre kant av små bokstaver) over kolonnene colL..colR
       * (relativt til x0) i denne linjen. Returnerer null når målingen er usikker.
       *
       * x-høyden er det sammenhengende området rundt raden med mest blekk der hver rad har
       * minst halvparten av 75-persentilen. Over en linjebit på flere bokstaver har opp- og
       * nedstreker (k, l, g, p) langt mindre blekk per rad enn kroppen av de små bokstavene.
       * (Bratteste stigning/fall brukes ikke: tverrstreken i «e» og fotseriffene gir brattere
       * kanter enn toppen av x-høyden og grunnlinjen.)
       */
      function measureXHeightRange(colL, colR) {
        if (colR - colL < 2) return null;
        const mass = new Int32Array(bandH);
        for (let r = 0; r < bandH; r++) {
          const rowOff = (absTop + r) * fullW + x0;
          let m = 0;
          for (let c = colL; c <= colR; c++) {
            if (state.gray[rowOff + c] < inkThreshold) m++;
          }
          mass[r] = m;
        }
        const sorted = Array.from(mass).sort((a, b) => a - b);
        const q75 = sorted[Math.floor((sorted.length - 1) * 0.75)];
        if (q75 < 4) return null;
        const minRowMass = q75 * 0.5;
        let peakR = 0;
        for (let r = 1; r < bandH; r++) if (mass[r] > mass[peakR]) peakR = r;
        let top = peakR;
        let bottom = peakR;
        while (top > 0 && mass[top - 1] >= minRowMass) top--;
        while (bottom < bandH - 1 && mass[bottom + 1] >= minRowMass) bottom++;
        if (bottom - top + 1 < Math.max(4, Math.round(bandH * 0.25))) return null;
        return { top: absTop + top, bottom: absTop + bottom, mass: q75 };
      }

      /**
       * x-høyden like før kolonne letterR, målt over de siste ~6 linjehøydene av linjen
       * (8–10 bokstaver, også fra ordene foran). Så kort strekning gir lite skjevhet.
       */
      function measureXHeightBand(letterL, letterR) {
        return measureXHeightRange(Math.max(0, letterR - Math.round(bandH * 6)), letterR);
      }

      /**
       * En bindestrek står midt i x-høyden. Armen på «r» og øret på «g» ser like ut
       * (tynn, vannrett, frittstående), men ligger helt i toppen av x-høyden.
       */
      function isAtHyphenHeight(minInkY, maxInkY, letterL, letterR) {
        if (letterL == null || letterR == null) return true;
        const xBand = measureXHeightBand(letterL, letterR);
        if (!xBand) return true;
        const xh = xBand.bottom - xBand.top + 1;
        const midY = (minInkY + maxInkY) * 0.5;
        return (
          minInkY >= xBand.top + xh * 0.22 &&
          maxInkY <= xBand.bottom - xh * 0.12 &&
          midY >= xBand.top + xh * 0.3 &&
          midY <= xBand.bottom - xh * 0.2
        );
      }

      /**
       * Streng geometrisk deteksjon av ekte bindestrek (- eller =) helt til høyre på en linje:
       * 1. Bredde: 4 px opp til 52 % av linjehøyden.
       * 2. Vertikal tykkelse (inkH): Maks 24 % av linjehøyden (vanlige små bokstaver som
       *    e, r, n, s, a, o er 40–50 % av linjehøyden og filtreres dermed alltid bort!).
       * 3. Aspektforhold (runW / inkH >= 1.3): Må være tydelig bredere enn den er høy
       *    (filtrerer bort punktum, komma, semikolon og smale bokstavstammer).
       * 4. Vertikal posisjon: Sentrert rundt x-høyden (yCore), godt klar av både
       *    topp-ascendere og baseline/descendere.
       */
      function checkHyphenGeometry(colStart, colEnd, letterL = null, letterR = null) {
        const runW = colEnd - colStart + 1;
        if (runW < 4 || runW > Math.max(16, Math.round(bandH * 0.52))) {
          return false;
        }
        let minInkY = absBottom + 1;
        let maxInkY = absTop - 1;
        let inkPixels = 0;
        let colsWithInk = 0;

        for (let c = colStart; c <= colEnd; c++) {
          const absX = x0 + c;
          let colHasInk = false;
          for (let y = absTop; y <= absBottom; y++) {
            if (state.gray[y * fullW + absX] < inkThreshold) {
              if (y < minInkY) minInkY = y;
              if (y > maxInkY) maxInkY = y;
              inkPixels++;
              colHasInk = true;
            }
          }
          if (colHasInk) colsWithInk++;
        }
        if (inkPixels < 3 || maxInkY < minInkY || colsWithInk < runW * 0.75) {
          return false;
        }

        const inkH = maxInkY - minInkY + 1;
        const midY = (minInkY + maxInkY) * 0.5;

        const isThinHorizontalStroke =
          inkH <= Math.max(7, Math.round(bandH * 0.24)) &&
          runW >= inkH * 1.3;
        const isCenteredOnXHeight =
          midY >= yCore - bandH * 0.16 && midY <= yCore + bandH * 0.22;
        const clearsTopAndBottom =
          minInkY >= absTop + Math.max(3, Math.floor(bandH * 0.20)) &&
          maxInkY <= absBottom - Math.max(3, Math.floor(bandH * 0.16));

        return (
          isThinHorizontalStroke &&
          isCenteredOnXHeight &&
          clearsTopAndBottom &&
          isAtHyphenHeight(minInkY, maxInkY, letterL, letterR)
        );
      }

      /**
       * 2D sammenhengende-komponent-søk (4-connected BFS) for bindestrek helt til høyre i et ord.
       * Løser tilfeller i tett kernet antikva-sats (f.eks. "ty-", "frede-", "gevæ-", "mang-")
       * der øret på 'g', seriffen på 'y' eller tverrstreken i 'e' stikker 1–2 px ut over/under
       * venstre spiss av bindestreken, slik at 1D vertikal projeksjon (colCounts) ikke ser
       * noen 100 % tom kolonne mellom bokstaven og bindestreken – mens bindestreken i 2D
       * er en helt frittstående, tynn horisontal øy!
       */
      function findRightmost2DHyphen(wordLeftCol, wordRightCol) {
        const maxDashW = Math.max(18, Math.round(bandH * 0.52));
        const maxDashH = Math.max(7, Math.round(bandH * 0.24));
        const yMinZone = Math.max(absTop, Math.round(yCore - bandH * 0.22));
        const yMaxZone = Math.min(absBottom, Math.round(yCore + bandH * 0.26));

        // Frø: blekkpiksler i x-høydesonen i de tre ytterste kolonnene. En dobbel, skrå
        // frakturbindestrek (⸗) har to streker som ikke nødvendigvis slutter i samme kolonne.
        const seedPixels = [];
        for (let sc = wordRightCol; sc >= Math.max(wordLeftCol, wordRightCol - 2); sc--) {
          const absX = x0 + sc;
          for (let y = yMinZone; y <= yMaxZone; y++) {
            if (state.gray[y * fullW + absX] < inkThreshold) {
              seedPixels.push({ c: sc, y });
            }
          }
        }
        if (seedPixels.length === 0) return null;

        const spanW = wordRightCol - wordLeftCol + 1;
        const visited = new Uint8Array(spanW * bandH);
        const components = [];

        // Vokser én sammenhengende komponent (4-naboskap). Returnerer null straks den blir
        // større enn en bindestrek (da er det en bokstav, og ordet har ingen bindestrek).
        function growComponent(seed) {
          const queue = [seed];
          visited[(seed.y - absTop) * spanW + (seed.c - wordLeftCol)] = 1;
          let minC = seed.c;
          let maxC = seed.c;
          let minY = seed.y;
          let maxY = seed.y;
          let head = 0;
          while (head < queue.length) {
            const curr = queue[head++];
            if (curr.c < minC) minC = curr.c;
            if (curr.c > maxC) maxC = curr.c;
            if (curr.y < minY) minY = curr.y;
            if (curr.y > maxY) maxY = curr.y;
            if (maxC - minC + 1 > maxDashW || maxY - minY + 1 > maxDashH) {
              return null;
            }
            const neighbors = [
              { c: curr.c + 1, y: curr.y },
              { c: curr.c - 1, y: curr.y },
              { c: curr.c, y: curr.y + 1 },
              { c: curr.c, y: curr.y - 1 },
            ];
            for (const nb of neighbors) {
              if (
                nb.c < wordLeftCol ||
                nb.c > wordRightCol ||
                nb.y < absTop ||
                nb.y > absBottom
              ) {
                continue;
              }
              const nIdx = (nb.y - absTop) * spanW + (nb.c - wordLeftCol);
              if (!visited[nIdx] && state.gray[nb.y * fullW + (x0 + nb.c)] < inkThreshold) {
                visited[nIdx] = 1;
                queue.push(nb);
              }
            }
          }
          return { minC, maxC, minY, maxY };
        }

        for (const sp of seedPixels) {
          if (visited[(sp.y - absTop) * spanW + (sp.c - wordLeftCol)]) continue;
          const comp = growComponent(sp);
          if (!comp) return null;
          components.push(comp);
          if (components.length > 2) return null;
        }

        // Hver strek må være tynn og tydelig bredere enn høy
        for (const comp of components) {
          const cw = comp.maxC - comp.minC + 1;
          const ch = comp.maxY - comp.minY + 1;
          if (cw < 4 || cw < ch * 1.35) return null;
        }

        const isDouble = components.length === 2;
        if (isDouble) {
          // Dobbel bindestrek: to streker over hverandre som overlapper horisontalt
          const [a, b] = components[0].minY <= components[1].minY
            ? components
            : [components[1], components[0]];
          const overlap = Math.min(a.maxC, b.maxC) - Math.max(a.minC, b.minC) + 1;
          const narrower = Math.min(a.maxC - a.minC + 1, b.maxC - b.minC + 1);
          if (overlap < narrower * 0.5) return null;
          if (b.minY - a.maxY - 1 > Math.max(3, bandH * 0.2)) return null;
        }

        let minC = Infinity;
        let maxC = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const comp of components) {
          minC = Math.min(minC, comp.minC);
          maxC = Math.max(maxC, comp.maxC);
          minY = Math.min(minY, comp.minY);
          maxY = Math.max(maxY, comp.maxY);
        }
        const totalH = maxY - minY + 1;
        const midY = (minY + maxY) * 0.5;

        // Må ha minst én bokstav til venstre for bindestreken inne i samme ord
        if (minC <= wordLeftCol + 3) return null;
        if (totalH > (isDouble ? Math.round(bandH * 0.42) : maxDashH)) return null;
        if (midY < yCore - bandH * 0.16 || midY > yCore + bandH * 0.22) return null;
        if (
          minY < absTop + Math.max(3, Math.floor(bandH * 0.20)) ||
          maxY > absBottom - Math.max(3, Math.floor(bandH * 0.16))
        ) {
          return null;
        }

        // Finn høyre ytterkant (maxLetterC) av selve bokstavblekket i ordet: blekk som IKKE
        // tilhører bindestreken. Se bort fra den øverste delen av båndet, der underlengder fra
        // linjen over kan stikke inn og ligge lenger til høyre enn bindestreken.
        const letterTopY = Math.max(absTop, Math.round(yCore - bandH * 0.3));
        let maxLetterC = wordLeftCol;
        for (let c = maxC; c >= wordLeftCol; c--) {
          const absX = x0 + c;
          let hasNonHyphenInk = false;
          for (let y = letterTopY; y <= absBottom; y++) {
            const nIdx = (y - absTop) * spanW + (c - wordLeftCol);
            if (!visited[nIdx] && state.gray[y * fullW + absX] < inkThreshold) {
              hasNonHyphenInk = true;
              break;
            }
          }
          if (hasNonHyphenInk) {
            maxLetterC = c;
            break;
          }
        }

        // Sikre at avstanden mellom siste bokstav og bindestreken ikke er et helt ordmellomrom (tankestrek)
        if (minC - maxLetterC - 1 > Math.max(5, baseSpaceThreshold * 0.9)) {
          return null;
        }
        const letterR = Math.min(maxLetterC, minC - 1);
        if (isDouble) {
          // Den doble streken dekker mye av x-høyden; krev bare at midten ligger midt i den
          const xBand = measureXHeightBand(wordLeftCol, letterR);
          if (xBand) {
            const xh = xBand.bottom - xBand.top + 1;
            if (midY < xBand.top + xh * 0.25 || midY > xBand.bottom - xh * 0.15) return null;
          }
        } else if (!isAtHyphenHeight(minY, maxY, wordLeftCol, letterR)) {
          return null;
        }

        return {
          minC,
          maxC,
          minY,
          maxY,
          maxLetterC,
        };
      }

      const padX = 2;
      const lineWords = [];
      for (const span of wordSpans) {
        // Ignorer frittstående støykorn (støv, skannerprikker) med svært lite blekk.
        // Ellers blir de egne «ord» og kan stå sist på linjen foran en bindestrek.
        let totalSpanInk = 0;
        for (let c = span.left; c <= span.right; c++) totalSpanInk += colCounts[c];
        if (
          totalSpanInk < minIsolatedInkPixels &&
          !checkHyphenGeometry(span.left, span.right)
        ) {
          continue;
        }

        const wordX = Math.max(x0, x0 + span.left - padX);
        const wordRight = Math.min(x1 - 1, x0 + span.right + padX);
        const wordW = Math.max(3, wordRight - wordX + 1);

        // Beregn ordets rå vertikale blekk-tyngdepunkt (x-høyde-kjerne)
        // ved å finne det tetteste horisontale båndet (ca. 48 % av medianLineHeight)
        // inne i ordet. Dette hindrer at enkeltstående ascendere (h, l, t) eller
        // descendere (g, j, p) drar ordets tyngdepunkt opp eller ned.
        let rawWordYCore = yCore;
        let wordInkMass = 0;
        const rowMass = new Float32Array(bandH);
        for (let r = 0; r < bandH; r++) {
          const y = absTop + r;
          const rowOff = y * fullW;
          let m = 0;
          for (let x = wordX; x <= wordRight; x++) {
            const lum = state.gray[rowOff + x];
            if (lum < inkThreshold) {
              m += inkThreshold - lum;
            }
          }
          rowMass[r] = m;
          wordInkMass += m;
        }

        if (wordInkMass > 0) {
          const coreWin = Math.max(4, Math.min(bandH, Math.round(medianLineHeight * 0.48)));
          let bestWinMass = -1;
          let bestWinStart = 0;
          let runningMass = 0;
          for (let r = 0; r < bandH; r++) {
            runningMass += rowMass[r];
            if (r >= coreWin) {
              runningMass -= rowMass[r - coreWin];
            }
            if (r >= coreWin - 1 && runningMass > bestWinMass) {
              bestWinMass = runningMass;
              bestWinStart = r - (coreWin - 1);
            }
          }
          const winEnd = Math.min(bandH - 1, bestWinStart + coreWin - 1);
          let weightedY = 0;
          let coreMass = 0;
          for (let r = bestWinStart; r <= winEnd; r++) {
            const wgt = rowMass[r] * rowMass[r];
            weightedY += (absTop + r) * wgt;
            coreMass += wgt;
          }
          if (coreMass > 0) {
            rawWordYCore = weightedY / coreMass;
          }
        }

        const wordObj = {
          id: ++wordCounter,
          lineIndex: lines.length,
          x: wordX,
          y: normTop,
          w: wordW,
          h: normH,
          tightY: absTop,
          tightH: bandH,
          rawYCore: rawWordYCore,
          yCoreLocal: yCore,
          localSlope: 0,
          inkMass: Math.max(1, wordInkMass),
          spanLeft: span.left,
          spanRight: span.right,
          hasTrailingHyphen: false,
          wWithoutHyphen: wordW,
          joinWithNextWord: null,
          joinedToPrevWord: null,
        };
        lineWords.push(wordObj);
        allWords.push(wordObj);
      }

      // --- GRUNNLINJE & HELNING PER ORD (DE-JAGG) ---
      // Utklippene plasseres etter linjens målte grunnlinje, ikke etter hvert ords eget
      // blekktyngdepunkt: grunnlinjen er det leseren ser, og den er lik for «og», «til»,
      // «Kraft» og «æ». Grunnlinjen måles i overlappende vinduer langs linjen, og en lokal
      // vektet rett linje (LOESS) gjennom målingene gir grunnlinje og helning for hvert ord.
      // Dermed følges skjevhet og krumning inn mot bokryggen.
      const sigmaX = Math.max(115, roiW * 0.34);
      const invTwoSigmaSq = 1 / (2 * sigmaX * sigmaX);

      // Lokal vektet lineær regresjon i punktet tx. Svak regularisering av helningen så
      // korte linjer (to små ord) ikke overtilpasses.
      function fitLocalLine(samples, tx) {
        let sumW = 0;
        let sumWX = 0;
        let sumWY = 0;
        let sumWXX = 0;
        let sumWXY = 0;
        for (const sp of samples) {
          const dx = sp.x - tx;
          const weight = Math.exp(-dx * dx * invTwoSigmaSq) * sp.weight;
          sumW += weight;
          sumWX += weight * dx;
          sumWY += weight * sp.y;
          sumWXX += weight * dx * dx;
          sumWXY += weight * dx * sp.y;
        }
        if (sumW <= 0) return null;
        const regLambda = sumW * 900;
        const denom = sumW * (sumWXX + regLambda) - sumWX * sumWX;
        if (Math.abs(denom) <= 1e-5) return { y: sumWY / sumW, slope: 0 };
        return {
          y: ((sumWXX + regLambda) * sumWY - sumWX * sumWXY) / denom,
          // Begrens helning til maks ±0.18 rad (ca. ±10.3 grader)
          slope: Math.max(-0.18, Math.min(0.18, (sumW * sumWXY - sumWX * sumWY) / denom)),
        };
      }

      // Grunnlinjen (underkanten av x-høyden) i vinduer på ca. 4 linjehøyder langs linjen
      function measureBaselineSamples() {
        if (lineWords.length === 0) return [];
        const left = lineWords[0].spanLeft;
        const right = lineWords[lineWords.length - 1].spanRight;
        const span = right - left + 1;
        const winW = Math.max(8, Math.round(bandH * 4));
        const step = Math.max(4, Math.round(bandH * 2));
        const windows = [];
        if (span <= winW * 1.25) {
          windows.push([left, right]);
        } else {
          const n = Math.ceil((span - winW) / step) + 1;
          for (let i = 0; i < n; i++) {
            const wl = Math.round(left + (i * (span - winW)) / (n - 1));
            windows.push([wl, wl + winW - 1]);
          }
        }
        const samples = [];
        for (const [wl, wr] of windows) {
          const band = measureXHeightRange(wl, wr);
          if (!band) continue;
          samples.push({ x: x0 + (wl + wr) * 0.5, y: band.bottom + 1, weight: band.mass });
        }
        if (samples.length < 3) return samples;
        // Forkast vinduer som avviker tydelig fra linjen gjennom de andre (f.eks. et vindu
        // med bare tall, en parentes eller en stor initial)
        const tol = Math.max(3, bandH * 0.1);
        const kept = samples.filter((sp) => {
          const fit = fitLocalLine(samples.filter((o) => o !== sp), sp.x);
          return !fit || Math.abs(sp.y - fit.y) <= tol;
        });
        return kept.length > 0 ? kept : samples;
      }

      // Utklippenes faste referansepunkt («kjernen») ligger en halv typisk x-høyde over
      // grunnlinjen, slik at bokstavene står omtrent like midt i utklippet som før.
      const coreAboveBaseline = medianLineHeight * 0.23;
      const baselineSamples = measureBaselineSamples();

      for (const target of lineWords) {
        const tx = target.x + target.w * 0.5;
        // Skjæringen skal dreie rundt samme kolonne som grunnlinjen ble målt i, også
        // når ordet senere kuttes (bindestrek fjernet) eller utvides.
        target.shearMidC = tx - target.x;
        let fit = baselineSamples.length > 0 ? fitLocalLine(baselineSamples, tx) : null;
        if (fit) {
          target.baselineLocal = fit.y;
          target.yCoreLocal = fit.y - coreAboveBaseline;
          target.localSlope = fit.slope;
          continue;
        }
        // Reserve når grunnlinjen ikke lot seg måle (svært korte linjer, ornamenter):
        // ordenes eget blekktyngdepunkt, glattet langs linjen.
        fit = fitLocalLine(
          lineWords.map((wj) => ({
            x: wj.x + wj.w * 0.5,
            y: wj.rawYCore,
            weight: Math.sqrt(wj.inkMass),
          })),
          tx
        );
        target.yCoreLocal = fit ? fit.y : target.rawYCore;
        target.localSlope = fit && lineWords.length >= 2 ? fit.slope : 0;
      }

      if (state.useDejaggBaseline) {
        const maxWordY = Math.max(y0, y1 - normH);
        for (const wObj of lineWords) {
          const idealTop = Math.round(wObj.yCoreLocal - paddedHalfTop);
          wObj.y = Math.max(y0, Math.min(maxWordY, idealTop));
        }

        // Den faste høyden rundt grunnlinjen er regnet ut fra sidens mediane linjehøyde. I en
        // overskrift med store bokstaver ligger nesten alt blekket over grunnlinjen, og toppen
        // ble klippet (Sult s. 10, «FØRSTE STYKKE»). Mål hvor langt blekket i båndet rekker
        // utenfor utklippene, og utvid alle ordene på linjen like mye over og under: leseren
        // midtstiller ordene, så grunnlinjen står da like langt fra midten som før.
        let overshoot = 0;
        for (const wObj of lineWords) {
          const slope = wObj.localSlope || 0;
          const midC = wObj.shearMidC ?? (wObj.w - 1) / 2;
          const boxTop = wObj.y;
          const boxBottom = wObj.y + normH - 1;
          for (let c = 0; c < wObj.w; c++) {
            const col = wObj.x + c;
            const dy = (c - midC) * slope;
            for (let y = absTop; y < boxTop + dy; y++) {
              if (state.gray[y * fullW + col] < inkThreshold) {
                overshoot = Math.max(overshoot, boxTop + dy - y);
                break;
              }
            }
            for (let y = absBottom; y > boxBottom + dy; y--) {
              if (state.gray[y * fullW + col] < inkThreshold) {
                overshoot = Math.max(overshoot, y - boxBottom - dy);
                break;
              }
            }
          }
        }
        if (overshoot >= 1) {
          const extra = Math.min(bandH, Math.ceil(overshoot) + 2);
          // I brødtekst er det bare enkelttegn som stikker litt utenfor; da skal linjen ikke
          // få større linjeavstand i leseren. Luften trekkes inn med negativ marg (collapseY),
          // og bare overskudd utover 15 % av utklippshøyden får egen plass (overskrifter).
          const visible = Math.max(0, Math.min(extra, Math.ceil(overshoot - normH * 0.15)));
          for (const wObj of lineWords) {
            wObj.collapseY = extra - visible;
            const top = Math.max(y0, wObj.y - extra);
            // Den ekstra luften kan nå inn i nabolinjene (tett satte titler). Behold det den
            // faste høyden dekket (underlengder kan ligge under båndet) og linjens bånd;
            // resten av utvidelsen blankes ut.
            wObj.bandY0 = Math.min(absTop - 1, wObj.y);
            wObj.bandY1 = Math.max(absBottom + 1, wObj.y + normH - 1);
            wObj.h = Math.min(y1 - top, wObj.y + normH + extra - top);
            wObj.y = top;
          }
        }
      }

      // Høye linjer (sammenslått formel, stor overskrift, summetegn): utklippet dekker hele
      // båndet i stedet for fast høyde rundt grunnlinjen, så ingenting klippes. Slike linjer
      // står uansett på egen rad i leseren.
      // (Bare for linjer med få ord: en vanlig tekstlinje med høy initial skal beholde felles
      // grunnlinje med ordene rundt.)
      if (band.isTall || (bandH > medianLineHeight * 1.6 && lineWords.length <= 4)) {
        const pad = 3;
        const tallTop = Math.max(y0, absTop - pad);
        const tallH = Math.min(y1, absBottom + pad + 1) - tallTop;
        for (const wObj of lineWords) {
          wObj.y = tallTop;
          wObj.h = tallH;
          wObj.localSlope = 0;
          wObj.isTallLine = true;
        }
      }

      // Sjekk om siste ord på linjen ender med en frittstående bindestrek (tre tilfeller):
      // A) Bindestreken ble skilt ut som en egen liten "wordSpan" helt til høyre
      // B) Bindestreken er siste frittstående "charRun" inne i siste ord
      // C) Bindestreken er en frittstående 2D-komponent helt til høyre i siste ord (f.eks. "ty-", "frede-", "gevæ-", "mang-")
      // Bruk siste charRun som faktisk tilhører et beholdt ord (bortfiltrerte støvkorn og
      // maskerte kantstriper etter bindestreken skal ikke skjule den).
      const lastKeptWord = lineWords.length >= 1 ? lineWords[lineWords.length - 1] : null;
      let lastRunIdx = charRuns.length - 1;
      while (lastKeptWord && lastRunIdx >= 0 && charRuns[lastRunIdx].left > lastKeptWord.spanRight) {
        lastRunIdx--;
      }
      if (lineWords.length >= 1 && lastRunIdx >= 0) {
        const lastRun = charRuns[lastRunIdx];
        const prevRun = lastRunIdx >= 1 ? charRuns[lastRunIdx - 1] : null;
        const lastWord = lastKeptWord;

        if (
          lineWords.length >= 2 &&
          prevRun &&
          lastWord.spanLeft === lastRun.left &&
          lastWord.spanRight === lastRun.right &&
          lastRun.left - prevRun.right - 1 <= Math.max(6, baseSpaceThreshold * 1.35) &&
          checkHyphenGeometry(
            lastRun.left,
            lastRun.right,
            lineWords[lineWords.length - 2].spanLeft,
            prevRun.right
          )
        ) {
          // Tilfelle A: Bindestreken ble et eget lite segment rett etter siste ord -> slå sammen med forrige ord!
          const penultimateWord = lineWords[lineWords.length - 2];
          penultimateWord.wWithoutHyphen = penultimateWord.w;
          penultimateWord.w = Math.max(
            penultimateWord.w,
            lastWord.x + lastWord.w - penultimateWord.x
          );
          penultimateWord.hasTrailingHyphen = true;
          penultimateWord.hyphenBox = {
            x0: x0 + lastRun.left - 1,
            x1: x0 + lastRun.right + 1,
            y0: absTop,
            y1: absBottom,
          };
          lineWords.pop();
          allWords.pop();
        } else if (
          prevRun &&
          prevRun.left >= lastWord.spanLeft &&
          checkHyphenGeometry(lastRun.left, lastRun.right, lastWord.spanLeft, prevRun.right)
        ) {
          // Tilfelle B: Bindestreken er siste frittstående charRun inne i siste ord.
          // Gi siste bokstav full +padX (2 px) polstring slik at konturen ved +9 blekkfylde
          // aldri kuttes i kanten, og masker selve bindestrek-boksen til papirfarge!
          const trimmedRight = Math.min(x1 - 1, x0 + prevRun.right + padX);
          lastWord.hasTrailingHyphen = true;
          lastWord.wWithoutHyphen = Math.max(4, trimmedRight - lastWord.x + 1);
          lastWord.hyphenBox = {
            x0: x0 + lastRun.left - 1,
            x1: x0 + lastRun.right + 1,
            y0: absTop,
            y1: absBottom,
          };
        } else {
          // Tilfelle C: 2D sammenhengende komponent helt til høyre i siste ord (tett kernet under/over seriff/løkke)
          const comp = findRightmost2DHyphen(lastWord.spanLeft, lastWord.spanRight);
          if (comp) {
            const trimmedRight = Math.min(x1 - 1, x0 + comp.maxLetterC + padX);
            lastWord.hasTrailingHyphen = true;
            lastWord.wWithoutHyphen = Math.max(4, trimmedRight - lastWord.x + 1);
            lastWord.hyphenBox = {
              x0: x0 + comp.minC - 1,
              x1: x0 + comp.maxC + 1,
              y0: comp.minY - 1,
              y1: comp.maxY + 1,
            };
          }
        }
      }

      if (lineWords.length > 0) {
        const prevBand = lineIdx > 0 ? validBands[lineIdx - 1] : null;
        const gapFromPrev = prevBand ? band.top - prevBand.bottom : 0;

        // Linjens grunnlinje (median av ordenes målte grunnlinje), brukt til linjeavstand
        const wordBaselines = lineWords
          .map((w) => w.baselineLocal)
          .filter((v) => typeof v === "number")
          .sort((a, b) => a - b);
        const lineBaseline = wordBaselines.length
          ? wordBaselines[Math.floor(wordBaselines.length / 2)]
          : absBottom - (absBottom - absTop) * 0.25;
        lines.push({
          lineIndex: lines.length,
          yTop: absTop,
          yBottom: absBottom,
          yCore,
          baseline: lineBaseline,
          gapFromPrev,
          leftEdge: lineWords[0].x,
          rightEdge:
            lineWords[lineWords.length - 1].x +
            lineWords[lineWords.length - 1].w,
          isParagraphStart: false,
          hasFirstLineIndent: false,
          words: lineWords,
        });
      }
    });

    // --- STEG C: Fler-signals Avsnittsgjenkjenning & Sammensying av Orddeling ---
    let paragraphCount = 0;
    let hyphenJoinCount = 0;

    if (lines.length > 0) {
      // Finn tekstblokkens typiske venstremarg (20-persentil) og høyremarg (80-persentil)
      const fullLines = lines.filter((l) => l.words.length >= 2);
      const refLines = fullLines.length >= 2 ? fullLines : lines;

      const sortedLefts = refLines.map((l) => l.leftEdge).sort((a, b) => a - b);
      const sortedRights = refLines.map((l) => l.rightEdge).sort((a, b) => a - b);

      const pageLeftMargin =
        sortedLefts[Math.floor(sortedLefts.length * 0.2)] ?? sortedLefts[0];
      const pageRightMargin =
        sortedRights[Math.floor(sortedRights.length * 0.8)] ??
        sortedRights[sortedRights.length - 1];
      const typicalLineSpan = Math.max(80, pageRightMargin - pageLeftMargin);

      // Sjekk om første linje på siden starter med tydelig avsnittsinnrykk
      const firstLineIndent = lines[0].leftEdge - pageLeftMargin;
      if (
        firstLineIndent >= Math.max(11, medianLineHeight * 0.65) &&
        firstLineIndent <= typicalLineSpan * 0.42
      ) {
        lines[0].hasFirstLineIndent = true;
        paragraphCount++;
      }

      // Typisk linjeavstand målt fra grunnlinje til grunnlinje. (Avstanden mellom linjebåndene
      // varierer med opp- og nedstreker – en linje uten «g, p, j» ender høyere – og ga mange
      // falske avsnitt, særlig i PDF-er med moderne sats.)
      const pitches = [];
      for (let i = 1; i < lines.length; i++) {
        const d = lines[i].baseline - lines[i - 1].baseline;
        if (d > 0) pitches.push(d);
      }
      const medianPitch = computeMedian(pitches) || medianLineHeight * 1.3;

      // Innrykk og korte linjer vurderes mot NABOLINJENE, ikke bare mot blokkens marger.
      // Ellers blir hver linje i et sammendrag med innrykk på begge sider, og hver
      // fortsettelseslinje i en referanse med hengende innrykk, et nytt «avsnitt».
      const indentMin = Math.max(11, medianLineHeight * 0.65);
      const shortMin = Math.max(24, typicalLineSpan * 0.14);
      for (let i = 1; i < lines.length; i++) {
        const curr = lines[i];
        const prev = lines[i - 1];
        const next = lines[i + 1] || null;

        // Signal 1: Ekstra vertikal linjeavstand (moderne sats / luft mellom avsnitt)
        const pitch = curr.baseline - prev.baseline;
        const hasVerticalGap =
          pitch > medianPitch * 1.35 && pitch - medianPitch > medianLineHeight * 0.3;

        // Signal 2: Første-linjes innrykk (klassisk boksats som i Sult / Skram): linjen står
        // lenger inn enn linjen før, og enten lenger inn enn linjen etter, eller den er selv en
        // kort linje (replikk på én linje)
        const indentVsPrev = curr.leftEdge - prev.leftEdge;
        // Høyrekant-referansen begrenses til blokkens typiske høyremarg, så et støvkorn langt
        // ute til høyre på en nabolinje ikke får vanlige linjer til å se korte ut
        const rightCap = pageRightMargin + indentMin;
        const currShort =
          Math.min(rightCap, Math.max(prev.rightEdge, next ? next.rightEdge : 0)) - curr.rightEdge >=
          shortMin;
        const hasIndent =
          indentVsPrev >= indentMin &&
          curr.leftEdge - pageLeftMargin <= typicalLineSpan * 0.45 &&
          (!next || curr.leftEdge - next.leftEdge >= indentMin || currShort);

        // Signal 2b: Hengende innrykk (referanser): linjen stikker ut mot venstre i forhold
        // til linjen før, og linjen etter står inn igjen
        const hasOutdent =
          prev.leftEdge - curr.leftEdge >= indentMin &&
          Boolean(next) &&
          next.leftEdge - curr.leftEdge >= indentMin &&
          // Linjen som stikker ut, står ved blokkens marg (ikke et merke langt ute i margen)
          Math.abs(curr.leftEdge - pageLeftMargin) < indentMin;

        // Signal 3: Foregående linje sluttet tydelig før nabolinjene (kort sluttlinje i avsnitt)
        // Gjelder bare når linjen selv starter ved margen eller har første-linje-innrykk: en linje
        // som fortsetter en innrykket blokk (hengende innrykk i referanser, sammendrag) er ikke
        // et nytt avsnitt selv om linjen før var kort (ujevn høyremarg)
        const prevRef = Math.min(
          rightCap,
          Math.max(curr.rightEdge, i >= 2 ? lines[i - 2].rightEdge : curr.rightEdge)
        );
        const currAtMargin = curr.leftEdge - pageLeftMargin < indentMin * 0.5;
        const prevEndedEarly =
          prevRef - prev.rightEdge >= shortMin && (currAtMargin || hasIndent);

        // Signal 4: Vist linje (formel, midtstilt overskrift): kort og inntrukket på begge sider
        // av blokken. (Et sammendrag er også inntrukket på begge sider, men linjene er lange.)
        // Viste linjer står tydelig dypere inne enn et vanlig innrykk (en kort sluttlinje i en
        // referanse med hengende innrykk er ikke en formel)
        const displayIndent = Math.max(indentMin * 2.5, typicalLineSpan * 0.08);
        const isDisplay = (l) =>
          l.leftEdge - pageLeftMargin >= displayIndent &&
          pageRightMargin - l.rightEdge >= indentMin &&
          l.rightEdge - l.leftEdge < typicalLineSpan * 0.65;
        const isDisplayLine = isDisplay(curr);
        const prevWasDisplay = isDisplay(prev);

        if (hasVerticalGap || hasIndent || hasOutdent || prevEndedEarly || isDisplayLine || prevWasDisplay) {
          curr.isParagraphStart = true;
          curr.hasFirstLineIndent = hasIndent || (prevEndedEarly && !hasOutdent && !isDisplayLine);
          paragraphCount++;
        }
      }

      // Par sammen orddeling ved linjeslutt (bok- på linje i + bad på linje i+1 -> bokbad)
      if (state.mergeHyphens) {
        for (let i = 0; i < lines.length - 1; i++) {
          const curr = lines[i];
          const next = lines[i + 1];
          const lastWord = curr.words[curr.words.length - 1];
          const firstNextWord = next.words[0];

          if (
            lastWord &&
            firstNextWord &&
            lastWord.hasTrailingHyphen &&
            !next.isParagraphStart &&
            curr.rightEdge >= pageRightMargin - typicalLineSpan * 0.28
          ) {
            lastWord.joinWithNextWord = firstNextWord;
            firstNextWord.joinedToPrevWord = lastWord;
            hyphenJoinCount++;
          }
        }
      }
    }

    return {
      lines,
      words: allWords,
      paragraphCount,
      hyphenJoinCount,
      medianLineHeight,
    };
  }

  /**
   * Finner tekstblokker (spalter, eller venstre/høyre side i et oppslag) med en vertikal
   * projeksjon over hele siden. Skillestriper er enten mørke (bokrygg, svart bakgrunn,
   * sidekant: > 45 % blekk) eller tomme (hvitt spaltemellomrom: nesten ikke blekk). Mørke
   * rader i topp og bunn av hver blokk trimmes bort.
   *
   * Returnerer en liste med rektangler i lesrekkefølge (venstre mot høyre), eller null når
   * siden bare har én tekstblokk; da segmenteres hele siden som før.
   */
  function detectTextBlocks(inkThreshold) {
    const W = sourceCanvas.width;
    const H = sourceCanvas.height;
    const gray = state.gray;
    if (!gray || W < 200 || H < 200) return null;

    const yStart = Math.round(H * 0.04);
    const yEnd = Math.round(H * 0.96);
    let sampled = 0;
    const colInk = new Uint32Array(W);
    const rowInk = new Uint32Array(W);
    // Rå papirlyshet per kolonne (skygge langs ryggen gjør selve papiret mørkere; det
    // normaliserte gråtonebildet har jevnet ut slike skygger, så vi bruker de rå pikslene)
    const rgba = state.sourceImageData?.data;
    const colPaperSum = new Float64Array(W);
    const colPaperCount = new Uint32Array(W);
    // Lengste sammenhengende løp av blekk per kolonne (i samplede rader): en sidekant eller et
    // brett er en lang loddrett strek, mens venstremargen i tekst brytes av hver linjeavstand
    const colRun = new Uint32Array(W);
    const colMaxRun = new Uint32Array(W);
    // Blekk per kolonne i 24 vannrette striper: en spalterenne er tom i de fleste stripene selv
    // om en midtstilt tittel eller forfatterliste krysser den øverst på siden
    const STRIPS = 24;
    const stripH = Math.max(1, (yEnd - yStart) / STRIPS);
    const stripInk = new Uint16Array(STRIPS * W);
    const stripSampled = new Uint8Array(STRIPS);
    for (let y = yStart; y < yEnd; y += 2) {
      const off = y * W;
      let rowDarkCount = 0;
      for (let x = 0; x < W; x++) {
        const ink = gray[off + x] < inkThreshold ? 1 : 0;
        rowInk[x] = ink;
        rowDarkCount += ink;
      }
      // Hopp over rader som i hovedsak er mørke (svart bakgrunn over/under et oppslag):
      // de gir alle kolonner blekk og skjuler de tomme margene langs ryggen
      if (rowDarkCount > W * 0.45) continue;
      sampled++;
      const strip = Math.min(STRIPS - 1, Math.floor((y - yStart) / stripH));
      stripSampled[strip] = 1;
      const stripOff = strip * W;
      for (let x = 0; x < W; x++) {
        colInk[x] += rowInk[x];
        if (rowInk[x] && stripInk[stripOff + x] < 65535) stripInk[stripOff + x]++;
        if (rowInk[x]) {
          colRun[x]++;
          if (colRun[x] > colMaxRun[x]) colMaxRun[x] = colRun[x];
        } else {
          colRun[x] = 0;
        }
        if (!rowInk[x] && rgba) {
          const i = (off + x) * 4;
          colPaperSum[x] += (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
          colPaperCount[x]++;
        }
      }
    }
    if (sampled < 20) return null;
    const dens = new Float32Array(W);
    for (let x = 0; x < W; x++) dens[x] = colInk[x] / Math.max(1, sampled);

    const positive = Array.from(dens).filter((d) => d > 0.002 && d < 0.45).sort((a, b) => a - b);
    if (positive.length < W * 0.2) return null;
    const medianTextDens = positive[Math.floor(positive.length / 2)];
    const colPaper = new Float32Array(W);
    for (let x = 0; x < W; x++) {
      colPaper[x] = colPaperCount[x] > 0 ? colPaperSum[x] / colPaperCount[x] : 0;
    }
    const paperLevels = Array.from(colPaper).filter((v) => v > 0).sort((a, b) => a - b);
    const medianPaper = paperLevels.length ? paperLevels[Math.floor(paperLevels.length / 2)] : 0;
    // «Tom» er relativt til tekstens typiske tetthet: en hvit renne har under 15 % av den
    const emptyLimit = Math.max(0.003, medianTextDens * 0.15);
    const DARK = 0.45;

    // Separatorkolonner (mørke eller tomme), og sammenhengende tekstløp mellom dem
    // En renne må være tom gjennom hele høyden, så den kan være smal (ryggen i et oppslag
    // er ofte bare ~8 px ved 1200 px bredde)
    const minSepW = Math.max(6, Math.round(W * 0.006));
    // Andel striper der kolonnen er tom (blant striper som ble samplet)
    let stripCount = 0;
    for (let k = 0; k < STRIPS; k++) stripCount += stripSampled[k];
    const emptyStripFrac = new Float32Array(W);
    for (let xx = 0; xx < W; xx++) {
      let empty = 0;
      for (let k = 0; k < STRIPS; k++) {
        if (stripSampled[k] && stripInk[k * W + xx] === 0) empty++;
      }
      emptyStripFrac[xx] = empty / Math.max(1, stripCount);
    }
    const isSep = (xx) =>
      dens[xx] > DARK ||
      dens[xx] < emptyLimit ||
      // Renne som krysses av en tittel/forfatterliste: tom i de fleste stripene og lav tetthet
      (emptyStripFrac[xx] >= 0.7 && dens[xx] < medianTextDens * 0.35);
    const runs = [];
    let x = 0;
    while (x < W) {
      if (isSep(x)) {
        x++;
        continue;
      }
      let start = x;
      let end = x;
      // Et tekstløp slutter først ved en separator som er minst minSepW bred
      while (end < W) {
        if (!isSep(end)) {
          end++;
          continue;
        }
        let sepEnd = end;
        while (sepEnd < W && isSep(sepEnd)) sepEnd++;
        if (sepEnd - end >= minSepW || sepEnd >= W) break;
        end = sepEnd;
      }
      runs.push({ left: start, right: end - 1 });
      x = end;
    }

    const minBlockW = Math.max(80, Math.round(W * 0.18));
    // Smale løp tett inntil en bred blokk (f.eks. en ujevn høyremarg som ble skilt ut) slås
    // sammen med den, så ingen ord går tapt
    const mergeDist = minSepW * 3;
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      if (r.right - r.left + 1 >= minBlockW) continue;
      const prev = runs[i - 1];
      const next = runs[i + 1];
      const prevWide = prev && prev.right - prev.left + 1 >= minBlockW && r.left - prev.right - 1 <= mergeDist;
      const nextWide = next && next.right - next.left + 1 >= minBlockW && next.left - r.right - 1 <= mergeDist;
      if (prevWide) {
        prev.right = r.right;
        runs.splice(i, 1);
        i--;
      } else if (nextWide) {
        next.left = r.left;
        runs.splice(i, 1);
        i--;
      }
    }
    const blocks = runs.filter((r) => r.right - r.left + 1 >= minBlockW);
    if (blocks.length < 2) return null;

    const columnRects = blocks.map((b, bi) => {
      // Trim skygge langs kantene (bokrygg, sidekant): kolonner der selve papiret er tydelig
      // mørkere enn sidens papir, inntil 8 % av blokkbredden fra hver side. (Høy blekktetthet
      // alene er ikke nok: venstremargen i justert sats er også tett.)
      const maxTrim = Math.round((b.right - b.left + 1) * 0.08);
      const maxLineTrim = Math.round((b.right - b.left + 1) * 0.04);
      const isShadow = (xx) => medianPaper > 0 && colPaper[xx] > 0 && colPaper[xx] < medianPaper - 22;
      // Skarp, mørk strek helt ytterst (sidekant, brett): svært høy blekktetthet OG et langt
      // sammenhengende loddrett løp (ikke bare tett venstremarg i justert sats eller PDF)
      const isEdgeLine = (xx) =>
        dens[xx] > Math.max(0.22, medianTextDens * 2.5) && colMaxRun[xx] >= sampled * 0.15;
      let bl = b.left;
      let br = b.right;
      for (let x = b.left; x <= b.left + maxTrim; x++) {
        if (isShadow(x) || (x <= b.left + maxLineTrim && isEdgeLine(x))) bl = x + 1;
      }
      for (let x = b.right; x >= b.right - maxTrim; x--) {
        if (isShadow(x) || (x >= b.right - maxLineTrim && isEdgeLine(x))) br = x - 1;
      }
      // Utvid utover så all tekst på denne siden av rennen kommer med (ujevn høyremarg,
      // ordstarter med lite blekk): mot en nabospalte til midten av mellomrommet, mot ytre
      // marg inntil 2,5 % av bredden. Ikke inn i mørke striper, og ikke der skygge/kantstrek
      // allerede er trimmet bort.
      const maxGrow = Math.round(W * 0.025);
      const prevBlock = blocks[bi - 1];
      const nextBlock = blocks[bi + 1];
      const leftLimit = prevBlock
        ? Math.ceil((prevBlock.right + b.left) / 2) + 1
        : Math.max(0, b.left - maxGrow);
      const rightLimit = nextBlock
        ? Math.floor((b.right + nextBlock.left) / 2) - 1
        : Math.min(W - 1, b.right + maxGrow);
      let left = bl;
      let right = br;
      if (bl === b.left) {
        while (left - 1 >= leftLimit && dens[left - 1] <= DARK && !isEdgeLine(left - 1)) left--;
      }
      if (br === b.right) {
        while (right + 1 <= rightLimit && dens[right + 1] <= DARK && !isEdgeLine(right + 1)) right++;
      }
      // Trim mørke rader (svart bakgrunn, kant) i topp og bunn av blokken
      const rowDark = (y) => {
        let dark = 0;
        const off = y * W;
        for (let xx = left; xx <= right; xx += 2) if (gray[off + xx] < inkThreshold) dark++;
        return dark / Math.max(1, Math.ceil((right - left + 1) / 2));
      };
      let top = 0;
      while (top < H - 1 && rowDark(top) > DARK) top++;
      let bottom = H - 1;
      while (bottom > top && rowDark(bottom) > DARK) bottom--;
      const trim = Math.round(minSepW * 0.5);
      top = Math.min(bottom, top + (top > 0 ? trim : 0));
      bottom = Math.max(top, bottom - (bottom < H - 1 ? trim : 0));
      return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
    });

    // --- XY-cut, første nivå: rader som krysser spaltemellomrommet (overskrift, ingress) ---
    // En rad «spenner over» spaltene når det er tydelig blekk i mellomrommet mellom to
    // tekstblokker. Slike sammenhengende rader blir egne blokker i full bredde, og siden leses
    // ovenfra: spennende blokk → spaltene under den (venstre mot høyre) → neste spennende blokk.
    const gaps = [];
    for (let i = 0; i < blocks.length - 1; i++) {
      gaps.push([blocks[i].right + 1, blocks[i + 1].left - 1]);
    }
    const spans = new Uint8Array(H);
    for (let y = 0; y < H; y++) {
      const off = y * W;
      for (const [gl, gr] of gaps) {
        let ink = 0;
        for (let gx = gl; gx <= gr; gx++) if (gray[off + gx] < inkThreshold) ink++;
        if (ink >= Math.max(2, (gr - gl + 1) * 0.08)) {
          spans[y] = 1;
          break;
        }
      }
    }
    // Lukk små hull (mellom bokstavrader) og fjern korte løp (støv, enkeltstreker)
    // Minstehøyde for en rad over spaltene: lav nok for en undertittel i liten skrift
    const minSpanH = Math.max(8, Math.round(H * 0.006));
    const runsY = [];
    for (let y = 0; y < H; ) {
      if (!spans[y]) {
        y++;
        continue;
      }
      let end = y;
      while (end < H) {
        if (spans[end]) {
          end++;
          continue;
        }
        let gapEnd = end;
        while (gapEnd < H && !spans[gapEnd] && gapEnd - end < 8) gapEnd++;
        if (gapEnd < H && spans[gapEnd] && gapEnd - end < 8) {
          end = gapEnd;
          continue;
        }
        break;
      }
      if (end - y >= minSpanH) runsY.push([y, end - 1]);
      y = end;
    }
    const pageTop = Math.min(...columnRects.map((r) => r.y));
    const pageBottom = Math.max(...columnRects.map((r) => r.y + r.h - 1));
    const spanLeft = Math.min(...columnRects.map((r) => r.x));
    const spanRight = Math.max(...columnRects.map((r) => r.x + r.w - 1));
    // Utvid hver rad loddrett til hele tekstlinjen den står i (rader med blekk over hele
    // bredden), så store bokstaver og underlengder i en overskrift ikke havner i spaltene
    const rowHasInk = (y) => {
      const off = y * W;
      let ink = 0;
      for (let xx = spanLeft; xx <= spanRight; xx += 2) {
        if (gray[off + xx] < inkThreshold && ++ink >= 2) return true;
      }
      return false;
    };
    const maxGrowY = Math.round(H * 0.04);
    const spanRuns = runsY
      // Rader som berører kanten av sideområdet er støy fra sidekant/skygge, ikke overskrifter
      .filter(([a, b2]) => a > pageTop + 2 && b2 < pageBottom - 2)
      .map(([a, b2]) => {
        let top = a;
        let bottom = b2;
        for (let k = 0; k < maxGrowY && top - 1 >= pageTop && rowHasInk(top - 1); k++) top--;
        for (let k = 0; k < maxGrowY && bottom + 1 <= pageBottom && rowHasInk(bottom + 1); k++) bottom++;
        return [Math.max(pageTop, top - 2), Math.min(pageBottom, bottom + 2)];
      })
      .filter(([a, b2]) => b2 - a + 1 >= minSpanH)
      // Slå sammen rader som nå overlapper
      .reduce((acc, run) => {
        const last = acc[acc.length - 1];
        if (last && run[0] <= last[1] + 1) last[1] = Math.max(last[1], run[1]);
        else acc.push([...run]);
        return acc;
      }, []);
    if (spanRuns.length === 0) return columnRects;
    // Spenner hele siden over: da er det egentlig én spalte
    const spanTotal = spanRuns.reduce((sum, [a, b2]) => sum + (b2 - a + 1), 0);
    if (spanTotal > (pageBottom - pageTop + 1) * 0.6) return null;

    const fullLeft = Math.min(...columnRects.map((r) => r.x));
    const fullRight = Math.max(...columnRects.map((r) => r.x + r.w - 1));
    const ordered = [];
    let cursor = pageTop;
    // Tynne skiver mellom to rader over spaltene (rom mellom tittel og undertittel) droppes
    const minColumnH = Math.max(minSpanH, Math.round(H * 0.015));
    const pushColumns = (y0, y1) => {
      if (y1 - y0 + 1 < minColumnH) return;
      for (const r of columnRects) {
        const top = Math.max(y0, r.y);
        const bottom = Math.min(y1, r.y + r.h - 1);
        if (bottom - top + 1 >= minColumnH) ordered.push({ x: r.x, y: top, w: r.w, h: bottom - top + 1 });
      }
    };
    for (const [a, b2] of spanRuns) {
      pushColumns(cursor, a - 1);
      ordered.push({ x: fullLeft, y: a, w: fullRight - fullLeft + 1, h: b2 - a + 1 });
      cursor = b2 + 1;
    }
    pushColumns(cursor, pageBottom);
    return ordered.length >= 2 ? ordered : columnRects;
  }


  /**
   * XY-cut i flere nivåer (Nagy & Seth): deler hver blokk videre der første nivå ikke rekker,
   * f.eks. en figur over to spalter ved siden av en tredje spalte, eller spalter under en
   * ingress. Loddrett deles det ved tomme renner gjennom hele høyden; vannrett deles det bare
   * når det gjør en loddrett deling mulig (ellers ville avsnittsmellomrom gitt nye blokker og
   * brutt sammensyingen av orddelinger). Vanlige boksider gir ingen deling. Høyst tre nivåer.
   */
  function refineTextRegions(regions, inkThreshold) {
    const W = sourceCanvas.width;
    const H = sourceCanvas.height;
    const gray = state.gray;
    if (!gray || W < 200 || H < 200) return regions;
    const minGutter = Math.max(10, Math.round(W * 0.012));
    const minPartW = Math.max(80, Math.round(W * 0.15));
    const minRowGap = Math.max(8, Math.round(H * 0.008));

    function projections(r) {
      const cols = new Uint32Array(r.w);
      const rows = new Uint32Array(r.h);
      for (let y = 0; y < r.h; y++) {
        const off = (r.y + y) * W + r.x;
        let n = 0;
        for (let x = 0; x < r.w; x++) {
          if (gray[off + x] < inkThreshold) {
            cols[x]++;
            n++;
          }
        }
        rows[y] = n;
      }
      return { cols, rows };
    }

    // Antall tekstlinjer (løp av rader med blekk) i et område
    function countLines(r) {
      let lines = 0;
      let inLine = false;
      for (let y = r.y; y < r.y + r.h; y++) {
        const off = y * W;
        let ink = false;
        for (let x = r.x; x < r.x + r.w && !ink; x += 2) ink = gray[off + x] < inkThreshold;
        if (ink && !inLine) lines++;
        inLine = ink;
      }
      return lines;
    }

    /** Loddrette deler (spalter) adskilt av tomme renner, eller null. */
    function verticalParts(r) {
      const { cols } = projections(r);
      const tol = Math.max(1, Math.round(r.h * 0.002));
      let first = 0;
      while (first < r.w && cols[first] <= tol) first++;
      let last = r.w - 1;
      while (last > first && cols[last] <= tol) last--;
      const parts = [];
      let start = first;
      for (let x = first; x <= last; ) {
        if (cols[x] > tol) {
          x++;
          continue;
        }
        let end = x;
        while (end <= last && cols[end] <= tol) end++;
        if (end - x >= minGutter) {
          parts.push([start, x - 1]);
          start = end;
        }
        x = end;
      }
      parts.push([start, last]);
      // Smale deler (sidetall, merker) hører til naboen
      for (let i = 0; i < parts.length; i++) {
        if (parts[i][1] - parts[i][0] + 1 >= minPartW || parts.length === 1) continue;
        const prev = parts[i - 1];
        const next = parts[i + 1];
        const dPrev = prev ? parts[i][0] - prev[1] : Infinity;
        const dNext = next ? next[0] - parts[i][1] : Infinity;
        if (dPrev <= dNext && prev) prev[1] = parts[i][1];
        else if (next) next[0] = parts[i][0];
        parts.splice(i, 1);
        i--;
      }
      if (parts.length < 2) return null;
      const rects = parts.map(([a, b]) => ({ x: r.x + a, y: r.y, w: b - a + 1, h: r.h }));
      // Ekte spalter har flere linjer hver (ikke ord i en tittel med sperret skrift)
      if (rects.some((pr) => countLines(pr) < 3)) return null;
      return rects;
    }

    function refine(r, depth) {
      if (depth > 3 || r.w < minPartW * 2 || r.h < minRowGap * 4) return [r];
      const parts = verticalParts(r);
      if (parts) return parts.flatMap((pr) => refine(pr, depth + 1));

      // Vannrette striper ved tomme rader; nabostriper med samme spaltestruktur slås sammen
      const { rows } = projections(r);
      const tol = Math.max(1, Math.round(r.w * 0.002));
      const stripes = [];
      let start = -1;
      for (let y = 0; y <= r.h; y++) {
        const ink = y < r.h && rows[y] > tol;
        if (ink && start < 0) start = y;
        if (!ink && start >= 0) {
          let end = y;
          while (end < r.h && rows[end] <= tol) end++;
          if (end - y >= minRowGap || end >= r.h) {
            stripes.push([start, y - 1]);
            start = -1;
          }
          y = end - 1;
        }
      }
      if (stripes.length < 2 || stripes.length > 80) return [r];
      const signature = (a, b) => {
        const vp = verticalParts({ x: r.x, y: r.y + a, w: r.w, h: b - a + 1 });
        return vp ? vp.map((pr) => Math.round((pr.x - r.x) / (r.w * 0.04))).join(",") : "";
      };
      const groups = [];
      for (const [a, b] of stripes) {
        const sig = signature(a, b);
        const g = groups[groups.length - 1];
        if (g && g.sig === sig) g.b = b;
        else groups.push({ a, b, sig });
      }
      if (groups.length < 2 || groups.every((g) => g.sig === "")) return [r];
      return groups.flatMap((g) => {
        const sub = { x: r.x, y: r.y + g.a, w: r.w, h: g.b - g.a + 1 };
        return g.sig ? refine(sub, depth + 1) : [sub];
      });
    }

    const out = [];
    let changed = false;
    for (const region of regions) {
      const rect = region || { x: 0, y: 0, w: W, h: H };
      const parts = refine(rect, 0);
      if (parts.length > 1) changed = true;
      out.push(...(parts.length > 1 ? parts : [region]));
    }
    return changed ? out : regions;
  }

  /**
   * Papirfargen slik den faktisk vises i ordutklippene: 30-persentilen per fargekanal av rå
   * piksler som ikke er blekk. Brukes til hvitbalanse av originalutklippene, så papiret blir
   * hvitt og smelter inn i bakgrunnen (også på flekket papir og med skygge langs ryggen).
   */
  function measureCropPaperLum(words, inkThreshold) {
    const data = state.sourceImageData?.data;
    if (!data || words.length === 0) return null;
    const W = sourceCanvas.width;
    const gray = state.gray;
    const rs = [];
    const gs = [];
    const bs = [];
    const step = Math.max(2, Math.round(Math.sqrt(words.length / 40)) + 1);
    for (const wd of words) {
      for (let y = wd.y; y < wd.y + wd.h; y += step) {
        const off = y * W;
        for (let x = wd.x; x < wd.x + wd.w; x += step) {
          const p = off + x;
          if (gray[p] < inkThreshold + 15) continue;
          const i = p * 4;
          rs.push(data[i]);
          gs.push(data[i + 1]);
          bs.push(data[i + 2]);
        }
      }
      if (rs.length > 60000) break;
    }
    if (rs.length < 50) return null;
    const pct = (arr) => {
      arr.sort((a, b) => a - b);
      return arr[Math.floor(arr.length * 0.3)];
    };
    return { r: pct(rs), g: pct(gs), b: pct(bs) };
  }

  // =========================================================================
  // 3c. LODDRETT SKRIFT: SPALTER FRA HØYRE MOT VENSTRE (KINESISK, JAPANSK, KOREANSK)
  // =========================================================================
  /**
   * Kinesiske tegn står hvert i sin egen firkant, og eldre trykk settes i loddrette spalter
   * som leses fra høyre mot venstre. Her blir hver spalte en «linje» og hvert tegn et «ord»,
   * slik at leseren kan flyte tegnene vannrett uten å kjenne igjen et eneste av dem.
   *
   * Spaltene finnes med en loddrett projeksjon (tomme striper mellom spaltene), tegnene med en
   * vannrett projeksjon inne i hver spalte. Tegn med luft inni seg (三, 川, 呂) slås sammen
   * så lenge de får plass i én firkant (spaltebredden er tegnets størrelse).
   *
   * Returnerer null når siden ikke ser ut som loddrett skrift (minst fire smale, høye spalter
   * med omtrent kvadratiske tegn), med mindre force er satt.
   */
  function segmentVerticalPage(region, inkThreshold, force = false) {
    const W = sourceCanvas.width;
    const H = sourceCanvas.height;
    const g = state.gray;
    if (!g || !W || !H) return null;
    const rx0 = region ? Math.max(0, Math.round(region.x)) : 0;
    const ry0 = region ? Math.max(0, Math.round(region.y)) : 0;
    const rx1 = region ? Math.min(W, Math.round(region.x + region.w)) : W;
    const ry1 = region ? Math.min(H, Math.round(region.y + region.h)) : H;
    const rw = rx1 - rx0;
    if (rw < 40 || ry1 - ry0 < 40) return null;

    // Rader med blekk over nesten hele bredden (mørk bakgrunn) eller med lange vannrette løp
    // (rammestreker over og under spaltene) telles ikke. Et tegn er aldri bredere enn sin spalte.
    const rowOk = new Uint8Array(H);
    const ruleRun = Math.max(30, rw * 0.08);
    for (let y = ry0; y < ry1; y++) {
      const off = y * W;
      let ink = 0;
      let run = 0;
      let best = 0;
      for (let x = rx0; x < rx1; x++) {
        if (g[off + x] < inkThreshold) {
          ink++;
          run++;
          if (run > best) best = run;
        } else {
          run = 0;
        }
      }
      rowOk[y] = ink < rw * 0.45 && best < ruleRun ? 1 : 0;
    }
    // Kantutjevnede rader rett ved en strek hører til streken
    const rowRule = rowOk.slice();
    for (let y = ry0 + 1; y < ry1 - 1; y++) {
      if (rowRule[y] && (!rowRule[y - 1] || !rowRule[y + 1])) rowOk[y] = 0;
    }
    const colInk = new Uint32Array(W);
    for (let y = ry0; y < ry1; y++) {
      if (!rowOk[y]) continue;
      const off = y * W;
      for (let x = rx0; x < rx1; x++) if (g[off + x] < inkThreshold) colInk[x]++;
    }
    const sortedCols = Array.from(colInk.subarray(rx0, rx1)).sort((a, b) => a - b);
    const floor = sortedCols[Math.floor(sortedCols.length * 0.1)];
    const peak = sortedCols[Math.floor(sortedCols.length * 0.98)];
    if (peak - floor < 8) return null;
    // Mellom spaltene skal papiret være tomt (ikke kornete papir eller støy over hele siden)
    let okRows = 0;
    for (let y = ry0; y < ry1; y++) okRows += rowOk[y];
    if (!force && floor > Math.max(2, okRows * 0.02)) return null;
    const colThr = floor + Math.max(2, (peak - floor) * 0.04);

    // Sammenhengende striper med blekk (hull på 1–2 px tåles)
    const runs = [];
    let start = -1;
    let lastInk = -10;
    for (let x = rx0; x <= rx1; x++) {
      const ink = x < rx1 && colInk[x] > colThr;
      if (ink) {
        if (start < 0 || x - lastInk > 3) {
          if (start >= 0) runs.push({ x0: start, x1: lastInk });
          start = x;
        }
        lastInk = x;
      }
    }
    if (start >= 0) runs.push({ x0: start, x1: lastInk });
    if (runs.length < 4 && !force) return null;
    for (const r of runs) r.w = r.x1 - r.x0 + 1;

    // Typisk spaltebredde: median av de bredeste stripene (smale streker og noter holdes utenfor)
    const widths = runs.map((r) => r.w).sort((a, b) => a - b);
    const q75 = widths[Math.floor(widths.length * 0.75)] || 0;
    const wide = widths.filter((w) => w >= q75 * 0.45);
    const colW = wide[Math.floor(wide.length / 2)] || 0;
    if (colW < Math.max(8, W * 0.012)) return null;
    const textCols = runs.filter((r) => r.w >= colW * 0.55 && r.w <= colW * 1.7);
    if (textCols.length < 4 && !force) return null;

    // Radprofil (blekk per rad) i hver spalte
    const profiles = [];
    for (const col of textCols) {
      const prof = new Uint16Array(ry1 - ry0);
      let top = -1;
      let bottom = -1;
      for (let y = ry0; y < ry1; y++) {
        if (!rowOk[y]) continue;
        const off = y * W;
        let ink = 0;
        for (let x = col.x0; x <= col.x1; x++) if (g[off + x] < inkThreshold) ink++;
        prof[y - ry0] = ink;
        if (ink > 0) {
          if (top < 0) top = y;
          bottom = y;
        }
      }
      if (top >= 0) profiles.push({ col, prof, top, bottom });
    }
    if (profiles.length < 4 && !force) return null;

    // Tegnavstanden langs spaltene (felles for siden): autokorrelasjon av radprofilene.
    // Tresnitt og blysats står i et fast rutenett, så dette er sikrere enn å lete etter
    // tomme rader (三, 川 og 二 har luft inni seg, og 一 er nesten bare luft).
    const minLag = Math.max(4, Math.round(colW * 0.7));
    const maxLag = Math.max(minLag + 1, Math.round(colW * 1.6));
    let bestLag = colW;
    let bestScore = -Infinity;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      let n = 0;
      for (const pr of profiles) {
        const a = pr.top - ry0;
        const b = pr.bottom - ry0;
        let mean = 0;
        for (let i = a; i <= b; i++) mean += pr.prof[i];
        mean /= Math.max(1, b - a + 1);
        for (let i = a; i + lag <= b; i++) {
          sum += (pr.prof[i] - mean) * (pr.prof[i + lag] - mean);
          n++;
        }
      }
      const score = n > 0 ? sum / n : -Infinity;
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }
    const pitchY = bestLag;

    const maxCells = 6000; // øvre grense mot frys
    let cellCount = 0;
    const columns = [];
    for (const { col, prof, top, bottom } of profiles) {
      const at = (y) => (y >= ry0 && y < ry1 ? prof[y - ry0] : 0);
      // Rutenettets fase: skillelinjene skal gå gjennom så lite blekk som mulig
      let bestOff = 0;
      let bestInk = Infinity;
      for (let o = -Math.floor(pitchY / 2); o < Math.ceil(pitchY / 2); o++) {
        let ink = 0;
        let k = 0;
        for (let y = top + o; y <= bottom + pitchY; y += pitchY, k++) ink += at(y);
        const avg = ink / Math.max(1, k);
        if (avg < bestInk) {
          bestInk = avg;
          bestOff = o;
        }
      }
      // Skillelinjer, hver flyttet til raden med minst blekk i nærheten
      const snap = Math.max(1, Math.round(pitchY * 0.25));
      const cuts = [];
      for (let y = top + bestOff - pitchY; y <= bottom + pitchY; y += pitchY) {
        let by = y;
        let bInk = Infinity;
        for (let d = -snap; d <= snap; d++) {
          const v = at(y + d);
          if (v < bInk || (v === bInk && Math.abs(d) < Math.abs(by - y))) {
            bInk = v;
            by = y + d;
          }
        }
        if (cuts.length === 0 || by > cuts[cuts.length - 1]) cuts.push(by);
      }
      const chars = [];
      let emptyBefore = 0;
      for (let i = 0; i + 1 < cuts.length; i++) {
        const c0 = Math.max(ry0, cuts[i] + 1);
        const c1 = Math.min(ry1 - 1, cuts[i + 1]);
        let mass = 0;
        let y0 = -1;
        let y1 = -1;
        let minX = col.x1;
        let maxX = col.x0;
        for (let y = c0; y <= c1; y++) {
          if (!rowOk[y]) continue;
          const off = y * W;
          let rowInk = 0;
          for (let x = col.x0; x <= col.x1; x++) {
            if (g[off + x] < inkThreshold) {
              rowInk++;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
            }
          }
          if (rowInk > 0) {
            if (y0 < 0) y0 = y;
            y1 = y;
            mass += rowInk;
          }
        }
        if (mass < Math.max(4, colW * colW * 0.015)) {
          if (chars.length > 0) emptyBefore++; // tom rute (støv regnes som tom)
          continue;
        }
        // Rest av en skrå rammestrek: tynn, og rett inntil en strek-rad (et ekte 一 står midt i ruten)
        if (y1 - y0 + 1 <= pitchY * 0.25) {
          let nearRule = false;
          for (let y = Math.max(ry0, y0 - 3); y <= Math.min(ry1 - 1, y1 + 3) && !nearRule; y++) {
            if (!rowOk[y]) nearRule = true;
          }
          if (nearRule) continue;
        }
        chars.push({ y0, y1, minX, maxX, mass, spaceBefore: emptyBefore > 0 });
        emptyBefore = 0;
      }
      cellCount += chars.length;
      if (cellCount > maxCells) return null;
      if (chars.length > 0) columns.push({ ...col, pitch: pitchY, chars });
    }
    if (columns.length < 4 && !force) return null;

    // Kontroll: høye spalter med omtrent kvadratiske tegn (ikke tallkolonner i en tabell)
    const ratios = [];
    for (const c of columns) for (const ch of c.chars) ratios.push((ch.y1 - ch.y0 + 1) / c.pitch);
    ratios.sort((a, b) => a - b);
    const medRatio = ratios[Math.floor(ratios.length / 2)] || 0;
    const counts = columns.map((c) => c.chars.length).sort((a, b) => a - b);
    const medCount = counts[Math.floor(counts.length / 2)] || 0;
    const squareCells = colW / pitchY >= 0.6 && colW / pitchY <= 1.5;
    if (!force && (medRatio < 0.45 || medRatio > 1.5 || medCount < 4 || !squareCells)) return null;

    // Leserekkefølge: spaltene fra høyre mot venstre, tegnene ovenfra og ned
    columns.sort((a, b) => b.x0 - a.x0);
    const tops = columns.map((c) => c.chars[0].y0).sort((a, b) => a - b);
    const bottoms = columns.map((c) => c.chars[c.chars.length - 1].y1).sort((a, b) => a - b);
    const typTop = tops[Math.floor(tops.length * 0.2)];
    const typBottom = bottoms[Math.floor(bottoms.length * 0.8)];

    const lines = [];
    const words = [];
    let paragraphCount = 0;
    let prevEndedEarly = false;
    const pad = 2;
    for (const col of columns) {
      const p = col.pitch;
      const lineWords = [];
      let prevChar = null;
      for (const ch of col.chars) {
        const x = Math.max(0, col.x0 - pad);
        const y = Math.max(0, ch.y0 - pad);
        const w = Math.min(W, col.x1 + pad + 1) - x;
        const h = Math.min(H, ch.y1 + pad + 1) - y;
        const word = {
          id: words.length + 1,
          lineIndex: lines.length,
          x,
          y,
          w,
          h,
          tightY: ch.y0,
          tightH: ch.y1 - ch.y0 + 1,
          rawYCore: y + h / 2,
          yCoreLocal: y + h / 2,
          localSlope: 0,
          inkMass: Math.max(1, ch.mass),
          spanLeft: col.x0,
          spanRight: col.x1,
          hasTrailingHyphen: false,
          wWithoutHyphen: w,
          joinWithNextWord: null,
          joinedToPrevWord: null,
          isCjk: true,
          // Tom firkant i spalten (mellom to verslinjer, foran en ny setning): mellomrom i flyten
          cjkSpaceBefore: Boolean(prevChar && ch.spaceBefore),
        };
        prevChar = ch;
        lineWords.push(word);
        words.push(word);
      }
      const first = col.chars[0];
      const last = col.chars[col.chars.length - 1];
      const indented = first.y0 - typTop > p * 0.7;
      const isParagraphStart = lines.length > 0 && (indented || prevEndedEarly);
      if (isParagraphStart || lines.length === 0) paragraphCount++;
      prevEndedEarly = typBottom - last.y1 > p * 1.2;
      lines.push({
        lineIndex: lines.length,
        yTop: first.y0,
        yBottom: last.y1,
        yCore: (first.y0 + last.y1) / 2,
        baseline: last.y1,
        gapFromPrev: 0,
        leftEdge: col.x0,
        rightEdge: col.x1,
        isParagraphStart,
        hasFirstLineIndent: indented,
        isVertical: true,
        words: lineWords,
      });
    }
    // Vers: en spalte med tomme ruter inni seg er verslinjer, så spalteskiftet er også et
    // versskifte og får mellomrom i fri flyt (prosa fortsetter uten mellomrom over spalteskiftet)
    const hasSpace = (line) => line.words.some((w) => w.cjkSpaceBefore);
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].isParagraphStart || lines[i].words.length === 0) continue;
      if (hasSpace(lines[i]) || hasSpace(lines[i - 1])) lines[i].words[0].cjkSpaceBefore = true;
    }
    return { lines, words, paragraphCount, hyphenJoinCount: 0, medianLineHeight: colW };
  }

  function runSegmentationAndRender() {
    if (!state.gray || !state.sourceImageData) return;

    // Effektiv blekk-terskel (piksler mørkere enn denne verdien regnes som blekk)
    const inkThreshold = Math.max(
      25,
      Math.min(235, state.otsuThreshold + state.contrastOffset)
    );

    // Loddrett skrift (spalter fra høyre mot venstre) har sin egen segmentering
    const vertical =
      state.writingMode === "horizontal"
        ? null
        : segmentVerticalPage(state.cropRect, inkThreshold, state.writingMode === "vertical");
    state.detectedVertical = Boolean(vertical);
    if (vertical) {
      vertical.words.forEach((w, i) => {
        w.id = i + 1;
      });
      state.detectedTextBlocks = [];
      state.detectedFigures = [];
      state.detectedParagraphCount = vertical.paragraphCount;
      state.detectedHyphenJoinCount = 0;
      state.detectedLines = vertical.lines;
      state.medianLineHeight = vertical.medianLineHeight;
      state.detectedWords = vertical.words;
      state.cropPaperRgb = measureCropPaperLum(vertical.words, inkThreshold);
      drawOverlayBoxes();
      renderLiquidWords(inkThreshold);
      updateStatsBar();
      return;
    }

    // Manuelt utsnitt går foran; ellers del siden i tekstblokker (spalter / oppslag)
    const regions = state.cropRect
      ? [state.cropRect]
      : state.useXYRefine
        ? refineTextRegions(detectTextBlocks(inkThreshold) || [null], inkThreshold)
        : detectTextBlocks(inkThreshold) || [null];
    state.detectedTextBlocks = regions.filter(Boolean);

    const lines = [];
    const words = [];
    let paragraphCount = 0;
    let hyphenJoinCount = 0;
    let medianLineHeight = 24;
    let bestLineCount = -1;
    for (const region of regions) {
      const r = segmentRegion(region, inkThreshold);
      // Ny blokk (spalte/side) starter på ny linje i leseren som et nytt avsnitt
      if (lines.length > 0 && r.lines.length > 0) r.lines[0].isParagraphStart = true;
      for (const line of r.lines) {
        line.lineIndex = lines.length;
        for (const w of line.words) w.lineIndex = line.lineIndex;
        lines.push(line);
      }
      words.push(...r.words);
      paragraphCount += r.paragraphCount;
      hyphenJoinCount += r.hyphenJoinCount;
      if (r.lines.length > bestLineCount) {
        bestLineCount = r.lines.length;
        medianLineHeight = r.medianLineHeight;
      }
    }
    // Figurer og tabeller (ikke ved manuelt utsnitt) tas ut av tekstflyten og vises som bilder
    const figures = state.cropRect
      ? []
      : detectFigures(lines, inkThreshold, medianLineHeight, regions.filter(Boolean));
    if (figures.length > 0) {
      const kept = placeFiguresInLines(lines, figures);
      lines.length = 0;
      lines.push(...kept);
      lines.forEach((line, i) => {
        line.lineIndex = i;
        for (const w of line.words) w.lineIndex = i;
      });
      words.length = 0;
      for (const line of lines) words.push(...line.words);
    }
    state.detectedFigures = figures;

    // Unike ord-ID-er på tvers av blokkene
    words.forEach((w, i) => {
      w.id = i + 1;
    });

    state.detectedParagraphCount = paragraphCount;
    state.detectedHyphenJoinCount = hyphenJoinCount;
    state.detectedLines = lines;
    state.medianLineHeight = medianLineHeight;
    state.detectedWords = words;
    state.cropPaperRgb = measureCropPaperLum(words, inkThreshold);

    drawOverlayBoxes();
    renderLiquidWords(inkThreshold);
    updateStatsBar();
  }

  function computeMedian(values) {
    if (!values || values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 !== 0
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
  }


  // =========================================================================
  // 3b. FIGURER OG TABELLER SOM BILDEBRIKKER
  // =========================================================================

  /**
   * Finner områder som ikke skal flyte som ord, men vises som ett bilde (trykk for å forstørre):
   * A) Tabeller med vannrette streker (to eller flere lange, tynne streker over hverandre, og
   *    minst én loddrett tom renne mellom kolonnene inni).
   * B) Figurer og annet blekk som ingen ord dekker (illustrasjoner, diagrammer, formler og
   *    linjer som linjesøket forkastet), i et grovt rutenett rundt ordboksene.
   * Returnerer [{ x, y, w, h, kind: "table" | "figure" }] i kildepiksler. Alt arbeid er lineært
   * i antall piksler eller ruter (ingen løkker uten øvre grense).
   */
  function detectFigures(lines, inkThreshold, medH, regions = null) {
    const W = sourceCanvas.width;
    const H = sourceCanvas.height;
    const g = state.gray;
    if (!g || W < 64 || H < 64 || lines.length === 0) return [];
    const words = lines.flatMap((l) => l.words);
    const isInk = (x, y) => g[y * W + x] < inkThreshold;
    const figures = [];

    // --- Vannrette streker: lengste blekkløp per rad (tåler hull på 2 px i skannede streker) ---
    const rowBest = new Uint32Array(H);
    const rowBestL = new Uint32Array(H);
    const rowInk = new Uint32Array(H);
    for (let y = 0; y < H; y++) {
      let best = 0;
      let bestL = 0;
      let runL = -1;
      let lastInk = -10;
      let ink = 0;
      const row = y * W;
      for (let x = 0; x < W; x++) {
        if (g[row + x] < inkThreshold) {
          ink++;
          if (x - lastInk > 3) runL = x;
          lastInk = x;
          if (x - runL + 1 > best) {
            best = x - runL + 1;
            bestL = runL;
          }
        }
      }
      rowBest[y] = best;
      rowBestL[y] = bestL;
      rowInk[y] = ink;
    }
    const maxRuleThick = Math.max(4, Math.round(medH * 0.25));
    function findRules(minLen) {
      const found = [];
      let open = null;
      for (let y = 0; y < H; y++) {
        if (rowBest[y] >= minLen) {
          const x0 = rowBestL[y];
          const x1 = x0 + rowBest[y] - 1;
          if (open && y === open.y1 + 1 && x0 < open.x1 && x1 > open.x0) {
            open.y1 = y;
            open.x0 = Math.min(open.x0, x0);
            open.x1 = Math.max(open.x1, x1);
          } else {
            if (open) found.push(open);
            open = { y0: y, y1: y, x0, x1 };
          }
        } else if (open && y > open.y1) {
          found.push(open);
          open = null;
        }
      }
      if (open) found.push(open);
      return found.filter((r) => r.y1 - r.y0 + 1 <= maxRuleThick);
    }

    // --- A0) Fotnoter: en kort, tynn strek i nedre del av siden, alene på raden, med luft over,
    // og tekst under som begynner der streken begynner. Alt fra streken ned til siste tekst i
    // samme spalte blir én bildebrikke (notene står i mindre skrift og forstyrrer flyten).
    // Streken er gjerne 1/5–1/3 av tekstbredden, så den er for kort for tabellregelen.
    const footRules = [];
    const footMinLen = Math.max(Math.round(medH * 4), Math.round(W * 0.06));
    for (const r of findRules(footMinLen)) {
      if (r.y0 < H * 0.4) continue;
      const len = r.x1 - r.x0 + 1;
      // Alene på raden (ikke en understreking i en tekstlinje)
      let alone = true;
      for (let y = r.y0; y <= r.y1 && alone; y++) if (rowInk[y] > len * 1.25 + 4) alone = false;
      if (!alone) continue;
      // (de to radene nærmest er kantutjevning av selve streken; litt støy langs sidekanten tåles)
      const clearance = Math.max(5, Math.round(medH * 0.3));
      const noise = Math.max(4, Math.round(W * 0.004));
      let clearAbove = true;
      for (let y = Math.max(0, r.y0 - clearance); y < r.y0 - 2 && clearAbove; y++) {
        if (rowInk[y] > noise) clearAbove = false;
      }
      if (!clearAbove) continue;
      const region =
        (regions || []).find(
          (b) => r.x0 >= b.x - 4 && r.x0 <= b.x + b.w && r.y0 >= b.y && r.y0 <= b.y + b.h
        ) || { x: 0, y: 0, w: W, h: H };
      const tol = Math.max(6, Math.round(W * 0.02));
      const below = words.filter(
        (w) =>
          w.y > r.y1 &&
          w.x >= region.x - tol &&
          w.x + w.w <= region.x + region.w + tol &&
          w.y < region.y + region.h
      );
      if (below.length < 2) continue;
      // Notene begynner ved streken (venstremargen i spalten), og streken er tydelig kortere
      // enn tekstbredden
      const firstY = Math.min(...below.map((w) => w.y));
      const lineLeft = Math.min(...below.filter((w) => w.y - firstY < medH).map((w) => w.x));
      if (Math.abs(lineLeft - r.x0) > Math.max(tol, medH * 2.5)) continue;
      const textRight = Math.max(...below.map((w) => w.x + w.w));
      if (len > (textRight - r.x0) * 0.75) continue;
      const bottom = Math.max(...below.map((w) => w.y + w.h));
      if (bottom - r.y0 > H * 0.5) continue;
      const pad = 4;
      const x = Math.max(0, Math.min(r.x0, ...below.map((w) => w.x)) - pad);
      const y = Math.max(0, r.y0 - pad);
      figures.push({
        x,
        y,
        w: Math.min(W, textRight + pad) - x,
        h: Math.min(H, bottom + pad) - y,
        kind: "footnote",
      });
      footRules.push(r);
    }

    // --- A) Tabeller fra vannrette streker (ikke fotnotestreker, og ikke streker inni notene) ---
    const minRun = Math.max(Math.round(W * 0.2), Math.round(medH * 8));
    const thinRules = findRules(minRun).filter(
      (r) =>
        !footRules.some((f) => r.y0 <= f.y1 + 1 && r.y1 >= f.y0 - 1) &&
        !figures.some((f) => f.kind === "footnote" && r.y0 >= f.y && r.y1 <= f.y + f.h)
    );

    const maxRuleGap = H * 0.35;
    const clusters = [];
    for (const r of thinRules) {
      const c = clusters[clusters.length - 1];
      const overlap = c ? Math.min(c.x1, r.x1) - Math.max(c.x0, r.x0) : 0;
      const minW = c ? Math.min(c.x1 - c.x0, r.x1 - r.x0) : 0;
      if (c && overlap >= minW * 0.8 && r.y0 - c.y1 <= maxRuleGap) {
        c.y1 = r.y1;
        c.x0 = Math.min(c.x0, r.x0);
        c.x1 = Math.max(c.x1, r.x1);
        c.rules.push(r);
      } else {
        clusters.push({ x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1, rules: [r] });
      }
    }
    // Tabell som fortsetter på neste side: bare topp- og overskriftsstrek nederst på siden.
    // Radene under hører til tabellen, så området utvides ned til siste tekst under.
    const lastCluster = clusters[clusters.length - 1];
    if (lastCluster && lastCluster.rules.length === 2 && lastCluster.y1 - lastCluster.y0 <= medH * 3) {
      const below = words.filter(
        (w) => w.y > lastCluster.y1 && w.x < lastCluster.x1 && w.x + w.w > lastCluster.x0
      );
      const bottom = below.reduce((m, w) => Math.max(m, w.y + w.h), 0);
      if (below.length > 0 && bottom - lastCluster.y1 <= H * 0.3) lastCluster.y1 = bottom;
    }
    for (const c of clusters) {
      if (c.rules.length < 2 || c.y1 - c.y0 < medH * 1.5) continue;
      // Tabellceller står i kolonner: det må finnes en loddrett tom renne inni (utenom strekene)
      const ruleRow = new Uint8Array(c.y1 - c.y0 + 1);
      // (med 2 px margin: kantutjevnede streker har grå nabolinjer som ellers fyller rennene)
      for (const r of c.rules) {
        for (let y = Math.max(c.y0, r.y0 - 2); y <= Math.min(c.y1, r.y1 + 2); y++) ruleRow[y - c.y0] = 1;
      }
      const minGutter = Math.max(6, Math.round(medH * 1.2));
      let gutters = 0;
      let emptyRun = 0;
      let seenInk = false;
      for (let x = c.x0; x <= c.x1; x++) {
        let ink = false;
        for (let y = c.y0; y <= c.y1 && !ink; y++) {
          if (!ruleRow[y - c.y0] && isInk(x, y)) ink = true;
        }
        if (ink) {
          if (seenInk && emptyRun >= minGutter) gutters++;
          emptyRun = 0;
          seenInk = true;
        } else {
          emptyRun++;
        }
      }
      if (gutters < 1) continue;
      const pad = 4;
      figures.push({
        x: Math.max(0, c.x0 - pad),
        y: Math.max(0, c.y0 - pad),
        w: Math.min(W, c.x1 + pad + 1) - Math.max(0, c.x0 - pad),
        h: Math.min(H, c.y1 + pad + 1) - Math.max(0, c.y0 - pad),
        kind: "table",
      });
    }

    // --- B) Blekk som ingen ord dekker ---
    const cell = Math.max(4, Math.round(medH / 2));
    const gw = Math.ceil(W / cell);
    const gh = Math.ceil(H / cell);
    const inkCells = new Uint16Array(gw * gh);
    // Farget trykk (illustrasjoner i farger): piksler med tydelig kroma som ikke er papir.
    // Tekst er svart/grå; en tett strektegning i farger som linjesøket har gjort om til «ord»,
    // fanges da likevel (omslagene i en tidsskriftartikkel).
    const rgba = state.sourceImageData?.data;
    const colorCells = new Uint16Array(gw * gh);
    // Fotografier i gråtoner: mest mellomtoner (raster, skygger), mens tekst er tynne mørke
    // streker på lyst papir med få mellomtoner (bare kantutjevning)
    const toneCells = new Uint16Array(gw * gh);
    // (relativt til sidens målte papirlyshet: gulnet papir i skannede bøker er ikke mellomtone)
    const paperLum = state.paperMedianLum || 235;
    const toneLo = inkThreshold;
    const toneHi = Math.max(toneLo + 10, paperLum - 35);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      const cy = Math.floor(y / cell) * gw;
      for (let x = 0; x < W; x++) {
        const ci = cy + Math.floor(x / cell);
        const v = g[row + x];
        if (v < inkThreshold) inkCells[ci]++;
        if (v > toneLo && v < toneHi) toneCells[ci]++;
        if (rgba) {
          const i = (row + x) * 4;
          const r = rgba[i];
          const gg = rgba[i + 1];
          const b = rgba[i + 2];
          const mx = Math.max(r, gg, b);
          if (mx - Math.min(r, gg, b) > 70 && mx < 245) colorCells[ci]++;
        }
      }
    }
    const covered = new Uint8Array(gw * gh);
    const markCovered = (x0, y0, x1, y1) => {
      const cx0 = Math.max(0, Math.floor(x0 / cell));
      const cx1 = Math.min(gw - 1, Math.floor(x1 / cell));
      const cy0 = Math.max(0, Math.floor(y0 / cell));
      const cy1 = Math.min(gh - 1, Math.floor(y1 / cell));
      for (let cy = cy0; cy <= cy1; cy++) covered.fill(1, cy * gw + cx0, cy * gw + cx1 + 1);
    };
    const wordPad = Math.round(medH * 0.35);
    // «Ord» i et linjebånd som er mye høyere enn en tekstlinje (tightH er båndhøyden), kan være
    // deler av en tegning (linjen med stor initial i Sult er ca. 1,6 linjehøyder). Et høyt bånd
    // med flere ord er en tittel med stor skrift og skal flyte som tekst; bare høye bånd med ett
    // eller to «ord» regnes som tegning.
    for (const line of lines) {
      const isTextWord = (w) => line.words.length > 2 || (w.tightH || w.h) <= medH * 2.2;
      // (Linjer med store hull mellom ordene regnes også som tekst: innholdsfortegnelser og
      // navnelister i spalter. En regel for strektegninger delt i «linjer» ga falske figurer der.)
      for (const w of line.words) {
        if (isTextWord(w)) markCovered(w.x - wordPad, w.y - wordPad, w.x + w.w + wordPad, w.y + w.h + wordPad);
      }
    }
    for (const f of figures) markCovered(f.x, f.y, f.x + f.w, f.y + f.h);
    // Ytterkantene (skygge, sidekant, brett) er aldri figurer
    const edgeX = Math.ceil((W * 0.03) / cell);
    const edgeY = Math.ceil((H * 0.025) / cell);
    const minCellInk = Math.max(2, Math.round(cell * cell * 0.03));
    const left = new Uint8Array(gw * gh);
    // «Bilde-ruter»: farget trykk, fotografi i gråtoner eller tett mørk flate
    const isColor = new Uint8Array(gw * gh);
    const minColor = Math.round(cell * cell * 0.15);
    for (let cy = edgeY; cy < gh - edgeY; cy++) {
      for (let cx = edgeX; cx < gw - edgeX; cx++) {
        const i = cy * gw + cx;
        if (colorCells[i] >= minColor || toneCells[i] >= cell * cell * 0.5 || inkCells[i] >= cell * cell * 0.6) isColor[i] = 1;
        if ((!covered[i] && inkCells[i] >= minCellInk) || isColor[i]) left[i] = 1;
      }
    }
    // Sammenhengende grupper (naboer inntil 2 ruter unna, så deler av en tegning henger sammen)
    const seen = new Uint8Array(gw * gh);
    const queue = new Int32Array(gw * gh);
    for (let start = 0; start < gw * gh; start++) {
      if (!left[start] || seen[start]) continue;
      let qh = 0;
      let qt = 0;
      queue[qt++] = start;
      seen[start] = 1;
      let minX = gw, maxX = 0, minY = gh, maxY = 0, n = 0, nColor = 0;
      while (qh < qt) {
        const i = queue[qh++];
        const cx = i % gw;
        const cy = (i - cx) / gw;
        n++;
        nColor += isColor[i];
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= gh) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= gw) continue;
            const j = ny * gw + nx;
            if (left[j] && !seen[j]) {
              seen[j] = 1;
              queue[qt++] = j;
            }
          }
        }
      }
      const bw = (maxX - minX + 1) * cell;
      const bh = (maxY - minY + 1) * cell;
      if (bw < medH * 4 || bh < medH * 2 || n < 12) continue;
      // Mest bilde-ruter: må være minst fire linjehøyder (ikke en blå lenke, rød overskrift
      // eller fet tittel)
      const colorFigure = nColor > n * 0.5;
      if (colorFigure && bh < medH * 4) continue;
      const pad = Math.round(medH * 0.25);
      const x = Math.max(0, minX * cell - pad);
      const y = Math.max(0, minY * cell - pad);
      figures.push({
        x,
        y,
        w: Math.min(W, (maxX + 1) * cell + pad) - x,
        h: Math.min(H, (maxY + 1) * cell + pad) - y,
        kind: "figure",
        color: colorFigure,
      });
    }

    // Slå sammen overlappende områder (en figur med tabellstreker, deler av en tegning)
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < figures.length && !merged; i++) {
        for (let j = i + 1; j < figures.length && !merged; j++) {
          const a = figures[i];
          const b = figures[j];
          // Fargefigurer som nesten berører hverandre, er én illustrasjon (delt av blokkene)
          const m = a.color && b.color ? medH : 0;
          if (a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m) {
            const x = Math.min(a.x, b.x);
            const y = Math.min(a.y, b.y);
            figures[i] = {
              x,
              y,
              w: Math.max(a.x + a.w, b.x + b.w) - x,
              h: Math.max(a.y + a.h, b.y + b.h) - y,
              kind:
                a.kind === "footnote" || b.kind === "footnote"
                  ? "footnote"
                  : a.kind === "table" || b.kind === "table"
                    ? "table"
                    : "figure",
              color: a.color || b.color,
            };
            figures.splice(j, 1);
            merged = true;
          }
        }
      }
    }
    // Linjer som henger helt inntil en figur (buebiter øverst i en tegning, akseverdier), og
    // der alle «ordene» ligger innenfor figurens bredde, hører til figuren
    const attach = Math.round(medH * 0.5);
    for (const f of figures) {
      if (f.kind !== "figure") continue;
      let grew = true;
      for (let guard = 0; grew && guard < 20; guard++) {
        grew = false;
        for (const line of lines) {
          const ws = line.words;
          if (ws.length === 0 || ws.every((w) => wordCenterInside(w, f))) continue;
          const lx0 = Math.min(...ws.map((w) => w.x));
          const lx1 = Math.max(...ws.map((w) => w.x + w.w));
          const ly0 = Math.min(...ws.map((w) => w.tightY ?? w.y));
          const ly1 = Math.max(...ws.map((w) => (w.tightY ?? w.y) + (w.tightH || w.h)));
          const inside = lx0 >= f.x - attach && lx1 <= f.x + f.w + attach;
          const touches = ly1 >= f.y - attach && ly0 <= f.y + f.h + attach;
          if (!inside || !touches) continue;
          const x = Math.min(f.x, lx0);
          const y = Math.min(f.y, Math.floor(ly0) - 2);
          f.w = Math.max(f.x + f.w, lx1) - x;
          f.h = Math.max(f.y + f.h, Math.ceil(ly1) + 2) - y;
          f.x = x;
          f.y = y;
          grew = true;
        }
      }
    }

    // Et område som sluker nesten hele siden, er ikke en figur i teksten (da vises siden som før)
    const totalWords = words.length;
    // (Unntak: en fargeillustrasjon som fyller siden, vises som ett bilde)
    return figures.filter((f) => {
      if (f.color) return true;
      const inside = words.filter((w) => wordCenterInside(w, f)).length;
      return !(totalWords > 20 && inside > totalWords * 0.7);
    });
  }

  function wordCenterInside(w, f) {
    const cx = w.x + w.w / 2;
    const cy = w.y + w.h / 2;
    return cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h;
  }

  /**
   * Tar ordene inni figurene ut av tekstflyten og finner hvor hver figur skal stå i
   * leserekkefølgen: etter siste linje over den som overlapper vannrett.
   */
  function placeFiguresInLines(lines, figures) {
    if (figures.length === 0) return lines;
    const removed = new Set();
    for (const line of lines) {
      for (const w of line.words) {
        if (figures.some((f) => wordCenterInside(w, f))) removed.add(w);
      }
    }
    for (const line of lines) {
      for (const w of line.words) {
        if (w.joinWithNextWord && removed.has(w.joinWithNextWord)) {
          w.joinWithNextWord = null;
          w.hasTrailingHyphen = false;
        }
        if (w.joinedToPrevWord && !removed.has(w)) {
          const prev = lines.flatMap((l) => l.words).find((p) => p.joinWithNextWord === w);
          if (!prev) w.joinedToPrevWord = false;
        }
      }
      line.words = line.words.filter((w) => !removed.has(w));
    }
    const kept = lines.filter((l) => l.words.length > 0);
    for (const f of figures) {
      let after = -1;
      let before = -1;
      kept.forEach((l, i) => {
        const lx0 = Math.min(...l.words.map((w) => w.x));
        const lx1 = Math.max(...l.words.map((w) => w.x + w.w));
        if (lx1 < f.x || lx0 > f.x + f.w) return;
        if (l.yTop < f.y) after = i;
        else if (before < 0) before = i;
      });
      f.afterLine = after >= 0 ? after : before >= 0 ? before - 1 : kept.length - 1;
    }
    // Linjen etter en figur begynner på nytt avsnitt
    for (const f of figures) {
      const next = kept[f.afterLine + 1];
      if (next) next.isParagraphStart = true;
    }
    return kept;
  }

  // =========================================================================
  // 4. TEGNING AV DETEKTERTE ORDBOKSER & UTSNITT PÅ OVERLAY-CANVAS
  // =========================================================================

  function drawOverlayBoxes(activeDragRect = null) {
    const w = overlayCanvas.width;
    const h = overlayCanvas.height;
    overlayCtx.clearRect(0, 0, w, h);

    const crop = activeDragRect || state.cropRect;

    // Hvis brukeren har valgt et utsnitt, mørklegg utsiden av utsnittet
    if (crop) {
      overlayCtx.save();
      overlayCtx.fillStyle = "rgba(15, 23, 42, 0.42)";
      overlayCtx.fillRect(0, 0, w, crop.y);
      overlayCtx.fillRect(0, crop.y + crop.h, w, h - (crop.y + crop.h));
      overlayCtx.fillRect(0, crop.y, crop.x, crop.h);
      overlayCtx.fillRect(
        crop.x + crop.w,
        crop.y,
        w - (crop.x + crop.w),
        crop.h
      );

      overlayCtx.strokeStyle = "#2563eb";
      overlayCtx.lineWidth = 2.5;
      overlayCtx.setLineDash([6, 4]);
      overlayCtx.strokeRect(crop.x, crop.y, crop.w, crop.h);
      overlayCtx.setLineDash([]);

      // Tegn 8 tydelige dra-håndtak (4 hjørner + 4 sidekanter) slik at brukeren
      // enkelt kan dra venstre/høyre/øvre/nedre kant ut eller inn!
      const handlePts = [
        { x: crop.x, y: crop.y },
        { x: crop.x + crop.w * 0.5, y: crop.y },
        { x: crop.x + crop.w, y: crop.y },
        { x: crop.x + crop.w, y: crop.y + crop.h * 0.5 },
        { x: crop.x + crop.w, y: crop.y + crop.h },
        { x: crop.x + crop.w * 0.5, y: crop.y + crop.h },
        { x: crop.x, y: crop.y + crop.h },
        { x: crop.x, y: crop.y + crop.h * 0.5 },
      ];
      const hs = Math.max(8, Math.round(Math.min(w, h) * 0.013));
      overlayCtx.fillStyle = "#ffffff";
      overlayCtx.strokeStyle = "#1d4ed8";
      overlayCtx.lineWidth = 2.5;
      for (const hp of handlePts) {
        overlayCtx.fillRect(hp.x - hs, hp.y - hs, hs * 2, hs * 2);
        overlayCtx.strokeRect(hp.x - hs, hp.y - hs, hs * 2, hs * 2);
      }
      overlayCtx.restore();
    }

    if (!showBoxesToggle.checked && !state.hoveredWordId) return;

    overlayCtx.save();
    for (const word of state.detectedWords) {
      const isHovered = word.id === state.hoveredWordId;
      if (!showBoxesToggle.checked && !isHovered) continue;

      if (isHovered) {
        overlayCtx.fillStyle = "rgba(245, 158, 11, 0.28)";
        overlayCtx.strokeStyle = "#d97706";
        overlayCtx.lineWidth = 2.5;
        overlayCtx.fillRect(word.x, word.tightY, word.w, word.tightH);
        overlayCtx.strokeRect(word.x, word.tightY, word.w, word.tightH);
      } else {
        overlayCtx.strokeStyle = "rgba(29, 78, 216, 0.48)";
        overlayCtx.lineWidth = 1;
        overlayCtx.strokeRect(word.x, word.tightY, word.w, word.tightH);
      }
    }

    // Tegn den tilpassede lokale grunnlinjekurven (De-jagg) tvers over hver linje
    if (showBoxesToggle.checked && state.useDejaggBaseline && state.detectedLines) {
      overlayCtx.strokeStyle = "rgba(217, 119, 6, 0.72)";
      overlayCtx.lineWidth = 1.5;
      overlayCtx.setLineDash([4, 3]);
      for (const line of state.detectedLines) {
        if (!line.words || line.words.length === 0) continue;
        overlayCtx.beginPath();
        for (let i = 0; i < line.words.length; i++) {
          const lw = line.words[i];
          const cx = lw.x + lw.w * 0.5;
          const cy = lw.baselineLocal ?? lw.yCoreLocal ?? line.yCore;
          if (i === 0) {
            overlayCtx.moveTo(lw.x, cy - (lw.w * 0.5) * (lw.localSlope || 0));
            overlayCtx.lineTo(cx, cy);
          } else {
            overlayCtx.lineTo(cx, cy);
          }
          if (i === line.words.length - 1) {
            overlayCtx.lineTo(lw.x + lw.w, cy + (lw.w * 0.5) * (lw.localSlope || 0));
          }
        }
        overlayCtx.stroke();
      }
      overlayCtx.setLineDash([]);
    }
    overlayCtx.restore();
  }

  // =========================================================================
  // 5. RENDERING AV ORD-PIKSLER & VEKTOR-TRACING I LESEREN
  // =========================================================================

  /**
   * Henter en myknet (eller rå) gråtone-matrise (Float32Array) for et enkelt ord,
   * inkludert vertikal skjæring (vertical shear / De-jagg) basert på ordets lokale
   * helning langs linjen slik at skjeve/krumme ord rettes opp til 0 grader.
   */
  function extractWordScalarField(word, preblurRadius) {
    const fullW = sourceCanvas.width;
    const fullH = sourceCanvas.height;
    const gray = state.gray;
    const w = word.w;
    const h = word.h;

    const raw = new Float32Array(w * h);
    const slope = state.useDejaggBaseline ? (word.localSlope || 0) : 0;
    const paperFallback = state.paperMedianLum || 235;
    // Utvidede utklipp (se bandY0/bandY1 i segmentRegion): rader utenfor linjens bånd er papir
    const outsideBand = (y) =>
      word.bandY0 != null && (y < word.bandY0 || y > word.bandY1);
    const maskHyphen =
      word.joinWithNextWord &&
      word.hyphenBox &&
      word.w === word.wWithoutHyphen
        ? word.hyphenBox
        : null;

    if (Math.abs(slope) > 0.002) {
      const midC = word.shearMidC ?? (w - 1) * 0.5;
      for (let c = 0; c < w; c++) {
        const absX = word.x + c;
        const dy = (c - midC) * slope;
        for (let r = 0; r < h; r++) {
          const sy = word.y + r + dy;
          if (outsideBand(sy)) {
            raw[r * w + c] = paperFallback;
            continue;
          }
          if (
            maskHyphen &&
            absX >= maskHyphen.x0 &&
            absX <= maskHyphen.x1 &&
            sy >= maskHyphen.y0 &&
            sy <= maskHyphen.y1
          ) {
            raw[r * w + c] = paperFallback;
            continue;
          }
          const yFloor = Math.floor(sy);
          const ty = sy - yFloor;
          if (yFloor >= 0 && yFloor + 1 < fullH) {
            const v0 = gray[yFloor * fullW + absX];
            const v1 = gray[(yFloor + 1) * fullW + absX];
            raw[r * w + c] = v0 + (v1 - v0) * ty;
          } else if (yFloor >= 0 && yFloor < fullH) {
            raw[r * w + c] = gray[yFloor * fullW + absX];
          } else {
            raw[r * w + c] = paperFallback;
          }
        }
      }
    } else {
      for (let r = 0; r < h; r++) {
        const absY = word.y + r;
        const srcRow = absY * fullW + word.x;
        const dstRow = r * w;
        if (outsideBand(absY)) {
          raw.fill(paperFallback, dstRow, dstRow + w);
          continue;
        }
        for (let c = 0; c < w; c++) {
          const absX = word.x + c;
          if (
            maskHyphen &&
            absX >= maskHyphen.x0 &&
            absX <= maskHyphen.x1 &&
            absY >= maskHyphen.y0 &&
            absY <= maskHyphen.y1
          ) {
            raw[dstRow + c] = paperFallback;
          } else {
            raw[dstRow + c] = gray[srcRow + c];
          }
        }
      }
    }

    if (preblurRadius <= 0.01) {
      return raw;
    }

    // Separabel 3x3 Gaussisk-lignende kjerne med valgfri styrke (0.5 .. 2.0)
    const alpha = Math.min(0.45, preblurRadius * 0.22);
    const center = 1 - 2 * alpha;
    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);

    // Horisontalt pass
    for (let r = 0; r < h; r++) {
      const row = r * w;
      for (let c = 0; c < w; c++) {
        const left = raw[row + Math.max(0, c - 1)];
        const mid = raw[row + c];
        const right = raw[row + Math.min(w - 1, c + 1)];
        tmp[row + c] = left * alpha + mid * center + right * alpha;
      }
    }

    // Vertikalt pass
    for (let r = 0; r < h; r++) {
      const row = r * w;
      const topRow = Math.max(0, r - 1) * w;
      const botRow = Math.min(h - 1, r + 1) * w;
      for (let c = 0; c < w; c++) {
        out[row + c] =
          tmp[topRow + c] * alpha + tmp[row + c] * center + tmp[botRow + c] * alpha;
      }
    }

    return out;
  }

  /**
   * Bicubic (Catmull-Rom) oppslag i ordets gråtonefelt for sub-piksel Super-Res (3x).
   */
  function sampleBicubic(field, w, h, fx, fy) {
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const tx = fx - ix;
    const ty = fy - iy;

    function cubicHermite(A, B, C, D, t) {
      const a = -A / 2.0 + (3.0 * B) / 2.0 - (3.0 * C) / 2.0 + D / 2.0;
      const b = A - (5.0 * B) / 2.0 + 2.0 * C - D / 2.0;
      const c = -A / 2.0 + C / 2.0;
      const d = B;
      return ((a * t + b) * t + c) * t + d;
    }

    function getClamped(x, y) {
      const cx = x < 0 ? 0 : x >= w ? w - 1 : x;
      const cy = y < 0 ? 0 : y >= h ? h - 1 : y;
      return field[cy * w + cx];
    }

    const col0 = cubicHermite(
      getClamped(ix - 1, iy - 1),
      getClamped(ix, iy - 1),
      getClamped(ix + 1, iy - 1),
      getClamped(ix + 2, iy - 1),
      tx
    );
    const col1 = cubicHermite(
      getClamped(ix - 1, iy),
      getClamped(ix, iy),
      getClamped(ix + 1, iy),
      getClamped(ix + 2, iy),
      tx
    );
    const col2 = cubicHermite(
      getClamped(ix - 1, iy + 1),
      getClamped(ix, iy + 1),
      getClamped(ix + 1, iy + 1),
      getClamped(ix + 2, iy + 1),
      tx
    );
    const col3 = cubicHermite(
      getClamped(ix - 1, iy + 2),
      getClamped(ix, iy + 2),
      getClamped(ix + 1, iy + 2),
      getClamped(ix + 2, iy + 2),
      tx
    );

    return cubicHermite(col0, col1, col2, col3, ty);
  }

  /**
   * Sub-piksel Marching Squares som finner lukkede iso-kontur-løkker rundt
   * alle bokstaver (inkludert indre hull i 'o', 'e', 'a', 'g', 'd', 'b')
   * og glatter dem med Chaikin corner-cutting.
   */
  function traceMarchingSquaresPolylines(field, w, h, isoLevel, chaikinSteps) {
    // Lag et (w+2) x (h+2) polstret rutenett med papir-verdi (255) ytterst
    // slik at konturer ved kanten av utsnittet alltid danner lukkede ringer.
    const pw = w + 2;
    const ph = h + 2;
    const grid = new Float32Array(pw * ph);
    grid.fill(255);

    for (let r = 0; r < h; r++) {
      const srcRow = r * w;
      const dstRow = (r + 1) * pw + 1;
      for (let c = 0; c < w; c++) {
        grid[dstRow + c] = field[srcRow + c];
      }
    }

    // Hjelpefunksjon for lineær sub-piksel-interpolasjon langs en cellekant
    function interp(v1, v2) {
      const denom = v2 - v1;
      if (Math.abs(denom) < 1e-5) return 0.5;
      return Math.max(0.05, Math.min(0.95, (isoLevel - v1) / denom));
    }

    // Vi samler orienterte kant-segmenter der blekk (v < isoLevel) alltid ligger
    // på innsiden, og syr dem sammen til lukkede polygon-ringer via en romlig nøkkel.
    const segments = [];

    for (let r = 0; r < ph - 1; r++) {
      const row0 = r * pw;
      const row1 = (r + 1) * pw;
      for (let c = 0; c < pw - 1; c++) {
        const vTL = grid[row0 + c];
        const vTR = grid[row0 + c + 1];
        const vBR = grid[row1 + c + 1];
        const vBL = grid[row1 + c];

        // Bitmaske: 1=TL, 2=TR, 4=BR, 8=BL (1 betyr blekk / mørkere enn isoLevel)
        let mask = 0;
        if (vTL < isoLevel) mask |= 1;
        if (vTR < isoLevel) mask |= 2;
        if (vBR < isoLevel) mask |= 4;
        if (vBL < isoLevel) mask |= 8;

        if (mask === 0 || mask === 15) continue;

        // Koordinater i ordets eget koordinatsystem (trekker fra 0.5 pga. 1px padding)
        const x = c - 0.5;
        const y = r - 0.5;

        const topPt = () => ({ x: x + interp(vTL, vTR), y });
        const rightPt = () => ({ x: x + 1, y: y + interp(vTR, vBR) });
        const bottomPt = () => ({ x: x + interp(vBL, vBR), y: y + 1 });
        const leftPt = () => ({ x, y: y + interp(vTL, vBL) });

        switch (mask) {
          case 1:
            segments.push([leftPt(), topPt()]);
            break;
          case 2:
            segments.push([topPt(), rightPt()]);
            break;
          case 3:
            segments.push([leftPt(), rightPt()]);
            break;
          case 4:
            segments.push([rightPt(), bottomPt()]);
            break;
          case 5: {
            const centerVal = 0.25 * (vTL + vTR + vBR + vBL);
            if (centerVal < isoLevel) {
              segments.push([leftPt(), bottomPt()], [rightPt(), topPt()]);
            } else {
              segments.push([leftPt(), topPt()], [rightPt(), bottomPt()]);
            }
            break;
          }
          case 6:
            segments.push([topPt(), bottomPt()]);
            break;
          case 7:
            segments.push([leftPt(), bottomPt()]);
            break;
          case 8:
            segments.push([bottomPt(), leftPt()]);
            break;
          case 9:
            segments.push([bottomPt(), topPt()]);
            break;
          case 10: {
            const centerVal = 0.25 * (vTL + vTR + vBR + vBL);
            if (centerVal < isoLevel) {
              segments.push([topPt(), leftPt()], [bottomPt(), rightPt()]);
            } else {
              segments.push([topPt(), rightPt()], [bottomPt(), leftPt()]);
            }
            break;
          }
          case 11:
            segments.push([bottomPt(), rightPt()]);
            break;
          case 12:
            segments.push([rightPt(), leftPt()]);
            break;
          case 13:
            segments.push([rightPt(), topPt()]);
            break;
          case 14:
            segments.push([topPt(), leftPt()]);
            break;
        }
      }
    }

      if ( segments.length > 3600 ) {
        // Sikring mot tunge vignettsiegel / illustrasjoner med tusenvis av mikrokonturer:
        // reduser glatting til maks 1 steg så siden aldri fryser
        chaikinSteps = Math.min(1, chaikinSteps);
      }
      if (segments.length > 9000) {
        return [];
      }

    // Sy sammen segmentene til sammenhengende lukkede konturer
    const keyOf = (pt) => `${Math.round(pt.x * 1000)},${Math.round(pt.y * 1000)}`;
    const startMap = new Map();
    segments.forEach((seg, idx) => {
      const k = keyOf(seg[0]);
      if (!startMap.has(k)) startMap.set(k, []);
      startMap.get(k).push(idx);
    });

    const used = new Uint8Array(segments.length);
    const loops = [];

    for (let i = 0; i < segments.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const ring = [segments[i][0], segments[i][1]];
      let currEnd = segments[i][1];

      for (let step = 0; step < 4096; step++) {
        const k = keyOf(currEnd);
        const candidates = startMap.get(k);
        if (!candidates) break;
        const nextIdx = candidates.find((cIdx) => !used[cIdx]);
        if (nextIdx === undefined) break;
        used[nextIdx] = 1;
        currEnd = segments[nextIdx][1];
        ring.push(currEnd);
      }

      if (ring.length >= 4) {
        loops.push(chaikinSmoothClosedLoop(ring, chaikinSteps));
      }
    }

    return loops;
  }

  /**
   * Chaikin corner-cutting på en lukket kontur-løkke.
   * Forvandler trappetrinn-hjørner til jevne kurver samtidig som lukkede former bevares.
   */
  function chaikinSmoothClosedLoop(points, iterations) {
    let pts = points;
    for (let it = 0; it < iterations; it++) {
      const n = pts.length;
      if (n < 4) break;
      const next = [];
      for (let i = 0; i < n; i++) {
        const p0 = pts[i];
        const p1 = pts[(i + 1) % n];
        next.push(
          { x: 0.75 * p0.x + 0.25 * p1.x, y: 0.75 * p0.y + 0.25 * p1.y },
          { x: 0.25 * p0.x + 0.75 * p1.x, y: 0.25 * p0.y + 0.75 * p1.y }
        );
      }
      pts = next;
    }
    return pts;
  }

  // Fargevalg for den rensede teksten. Papir bruker bakgrunnen målt fra selve boksiden.
  const PALETTES = {
    paper: { bg: null, ink: [20, 22, 28] },
    white: { bg: "#ffffff", ink: [17, 17, 17] },
    sepia: { bg: "#f1e2c4", ink: [74, 47, 23] },
    night: { bg: "#14161a", ink: [236, 231, 218] },
  };

  function currentInkRgb() {
    return (PALETTES[state.palette] || PALETTES.paper).ink;
  }

  /**
   * Tegner det originale utklippet av ordet fra boksiden (med samme skjæring/de-jagg som
   * den rensede teksten, slik at de to lagene ligger nøyaktig oppå hverandre).
   */
  function drawOriginalWordCanvas(wCanvas, word) {
    const wCtx = wCanvas.getContext("2d");
    wCanvas.width = word.w;
    wCanvas.height = word.h;
    const slope = state.useDejaggBaseline ? (word.localSlope || 0) : 0;
    if (Math.abs(slope) > 0.003) {
      const midC = word.shearMidC ?? (word.w - 1) * 0.5;
      wCtx.fillStyle = state.sampledPaperHex || "#f8f4e8";
      wCtx.fillRect(0, 0, word.w, word.h);
      for (let c = 0; c < word.w; c += 2) {
        const sliceW = Math.min(2, word.w - c);
        const dy = ((c + sliceW * 0.5) - midC) * slope;
        wCtx.drawImage(sourceCanvas, word.x + c, word.y + dy, sliceW, word.h, c, 0, sliceW, word.h);
      }
    } else {
      wCtx.drawImage(sourceCanvas, word.x, word.y, word.w, word.h, 0, 0, word.w, word.h);
    }
    // Utvidede utklipp: dekk over det som hører til nabolinjene (utenfor linjens bånd)
    if (word.bandY0 != null) {
      const midC = word.shearMidC ?? (word.w - 1) * 0.5;
      wCtx.fillStyle = state.sampledPaperHex || "#f8f4e8";
      for (let c = 0; c < word.w; c += 2) {
        const sliceW = Math.min(2, word.w - c);
        const dy = Math.abs(slope) > 0.003 ? ((c + sliceW * 0.5) - midC) * slope : 0;
        const topRows = Math.ceil(word.bandY0 - word.y - dy);
        const bottomStart = Math.floor(word.bandY1 - word.y - dy) + 1;
        if (topRows > 0) wCtx.fillRect(c, 0, sliceW, topRows);
        if (bottomStart < word.h) wCtx.fillRect(c, bottomStart, sliceW, word.h - bottomStart);
      }
    }
  }

  /**
   * Oppløsningen det rensede laget tegnes i (lerretspiksler per kildepiksel): det ordet faktisk
   * fyller på skjermen (skala × skjermtetthet) med litt margin, mellom 1 og 4. Fast 4× ga rundt
   * 100 MB lerretsminne per side (203 ord i Sult), hakkete rulling og frys i Safari på iPhone.
   */
  function inkRenderScale() {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const needed = state.scaleFactor * dpr * 1.15;
    return Math.max(1, Math.min(4, Math.ceil(needed * 4) / 4));
  }

  /**
   * Tegner den rensede teksten for et enkelt ord på målet sitt <canvas> med valgt traceMode
   * og blekkfargen fra fargevalget.
   */
  function drawWordTokenCanvas(wCanvas, word, baseInkThreshold, overrideTraceMode = null, overrideScale = null) {
    const tMode = overrideTraceMode || state.traceMode;
    // La aldri effektiv terskel (inkl. blekkfylde-offset) krysse opp i selve papirfargen!
    const maxSafeForPaper = Math.max(60, (state.paperMedianLum || 220) - 22);
    const effectiveThreshold = Math.max(
      15,
      Math.min(maxSafeForPaper, baseInkThreshold + state.strokeOffset)
    );

    const wCtx = wCanvas.getContext("2d");

    const fgRgb = currentInkRgb();
    const fgColor = `rgb(${fgRgb[0]}, ${fgRgb[1]}, ${fgRgb[2]})`;

    // 2. Rå 1x piksler
    if (tMode === "raw") {
      wCanvas.width = word.w;
      wCanvas.height = word.h;
      const field = extractWordScalarField(word, 0);
      const outImg = wCtx.createImageData(word.w, word.h);
      const dst = outImg.data;
      const softBand = 26;

      for (let i = 0; i < field.length; i++) {
        const lum = field[i];
        const rawAlpha = (effectiveThreshold + softBand * 0.5 - lum) / softBand;
        const inkAlpha = Math.max(0, Math.min(1, rawAlpha));
        const dIdx = i * 4;
        dst[dIdx] = fgRgb[0];
        dst[dIdx + 1] = fgRgb[1];
        dst[dIdx + 2] = fgRgb[2];
        dst[dIdx + 3] = Math.round(inkAlpha * 255);
      }
      wCtx.putImageData(outImg, 0, 0);
      return;
    }

    // 3. Sub-piksel Super-Res (3x Bicubic + skarp iso-kontur)
    if (tMode === "superres") {
      const upScale = overrideScale || Math.min(3, Math.ceil(inkRenderScale()));
      const outW = word.w * upScale;
      const outH = word.h * upScale;
      wCanvas.width = outW;
      wCanvas.height = outH;

      const field = extractWordScalarField(word, state.preblurRadius);
      const outImg = wCtx.createImageData(outW, outH);
      const dst = outImg.data;
      // Smalere overgangsbånd i 3x gir mye skarpere, glattere bokstavkanter uten trappetrinn!
      const softBand = 14;

      for (let r = 0; r < outH; r++) {
        const fy = (r + 0.5) / upScale - 0.5;
        const rowOffset = r * outW;
        for (let c = 0; c < outW; c++) {
          const fx = (c + 0.5) / upScale - 0.5;
          const lum = sampleBicubic(field, word.w, word.h, fx, fy);
          const rawAlpha = (effectiveThreshold + softBand * 0.5 - lum) / softBand;
          const inkAlpha = Math.max(0, Math.min(1, rawAlpha));
          const dIdx = (rowOffset + c) * 4;
          dst[dIdx] = fgRgb[0];
          dst[dIdx + 1] = fgRgb[1];
          dst[dIdx + 2] = fgRgb[2];
          dst[dIdx + 3] = Math.round(inkAlpha * 255);
        }
      }
      wCtx.putImageData(outImg, 0, 0);
      return;
    }

    // 4. Vektor-kontur (Marching Squares) eller 5. Vektor-trådramme (Debug)
    const vecScale = overrideScale || inkRenderScale();
    const outW = Math.max(1, Math.round(word.w * vecScale));
    const outH = Math.max(1, Math.round(word.h * vecScale));
    wCanvas.width = outW;
    wCanvas.height = outH;

    const field = extractWordScalarField(word, state.preblurRadius);
    const loops = traceMarchingSquaresPolylines(
      field,
      word.w,
      word.h,
      effectiveThreshold,
      state.smoothIterations
    );

    wCtx.clearRect(0, 0, outW, outH);

    if (tMode === "wireframe") {
      // Tegn svakt pikselert original i bakgrunnen så brukeren ser hvordan kurvene følger bokstaven
      wCtx.save();
      wCtx.imageSmoothingEnabled = false;
      wCtx.globalAlpha = 0.32;
      wCtx.drawImage(
        sourceCanvas,
        word.x,
        word.y,
        word.w,
        word.h,
        0,
        0,
        outW,
        outH
      );
      wCtx.restore();
    }

    wCtx.save();
    wCtx.scale(outW / word.w, outH / word.h);
    wCtx.beginPath();

    for (const ring of loops) {
      if (ring.length < 3) continue;
      wCtx.moveTo(ring[0].x, ring[0].y);
      for (let i = 1; i < ring.length; i++) {
        wCtx.lineTo(ring[i].x, ring[i].y);
      }
      wCtx.closePath();
    }

    if (tMode === "vector") {
      // evenodd-regelen sørger for at indre hull i 'o', 'e', 'a', 'b', 'd', 'g' automatisk stanses ut!
      wCtx.fillStyle = fgColor;
      wCtx.fill("evenodd");
    } else {
      // Wireframe Debug: Fyll lett + tegn skarpe vektor-linjer og kontrollpunkter
      wCtx.fillStyle = "rgba(37, 99, 235, 0.22)";
      wCtx.fill("evenodd");
      wCtx.lineWidth = 0.35;
      wCtx.strokeStyle = "#e11d48";
      wCtx.stroke();

      // Tegn knutepunktene langs kurven
      wCtx.fillStyle = "#1d4ed8";
      for (const ring of loops) {
        for (let i = 0; i < ring.length; i += 2) {
          wCtx.fillRect(ring[i].x - 0.16, ring[i].y - 0.16, 0.32, 0.32);
        }
      }
    }
    wCtx.restore();
  }

  /**
   * Oppdaterer den 3-delte forstørrelseslupen (Original 1x vs. Tracet vs. Marching Squares Wireframe)
   * for valgt ord slik at brukeren kan finstudere kantglattingen.
   */
  function updateWordLoupe(word, baseInkThreshold) {
    if (!word || !toggleLoupe.checked) {
      wordLoupePanel.setAttribute("hidden", "");
      return;
    }

    wordLoupePanel.removeAttribute("hidden");
    const displayZoom = 4.5;
    const cssW = `${Math.round(word.w * displayZoom)}px`;
    const cssH = `${Math.round(word.h * displayZoom)}px`;

    // 1. Original 1x piksler (med image-rendering: pixelated)
    drawWordTokenCanvas(loupeRawCanvas, word, baseInkThreshold, "raw", 1);
    loupeRawCanvas.style.width = cssW;
    loupeRawCanvas.style.height = cssH;
    loupeRawCanvas.style.imageRendering = "pixelated";

    // 2. Aktivt tracet/glattet resultat
    const activeAlgo =
      state.traceMode === "raw" ? "superres" : state.traceMode;
    loupeTracedTitle.textContent =
      activeAlgo === "superres"
        ? "Sub-piksel Super-Res (3×)"
        : "Marching Squares Vektor-fyll";
    drawWordTokenCanvas(
      loupeTracedCanvas,
      word,
      baseInkThreshold,
      activeAlgo === "wireframe" ? "vector" : activeAlgo,
      5
    );
    loupeTracedCanvas.style.width = cssW;
    loupeTracedCanvas.style.height = cssH;

    // 3. Marching Squares Vektor-trådramme oppå 1x piksler
    drawWordTokenCanvas(loupeWireCanvas, word, baseInkThreshold, "wireframe", 5);
    loupeWireCanvas.style.width = cssW;
    loupeWireCanvas.style.height = cssH;
  }

  /**
   * Lager ordets to lag oppå hverandre: originalt utklipp (nederst) og renset tekst (øverst).
   * Glideren «Boksiden ↔ Renset tekst» styrer bare gjennomsiktigheten (CSS-variabler), så den
   * reagerer umiddelbart. Det rensede laget tegnes ikke når glideren står helt på «Boksiden».
   */
  function createWordStack(word, inkThreshold) {
    const stack = document.createElement("span");
    stack.className = "word-stack";
    // Bare bredden settes; høyden følger canvasets sideforhold (CSS height: auto), slik at et ord
    // som er bredere enn leseflaten kan skaleres ned proporsjonalt (WCAG 1.4.10 Reflow).
    // Uavrundet bredde: da blir høyden (bredde × sideforhold) eksakt h × skala for alle ord,
    // også smale ord som «i», og grunnlinjene holder seg på linje.
    const cssW = `${(word.w * state.scaleFactor).toFixed(3)}px`;
    if (word.collapseY) {
      stack.dataset.collapseY = String(word.collapseY);
      stack.style.marginBlock = `${(-word.collapseY * state.scaleFactor).toFixed(2)}px`;
    }
    for (const layer of ["orig", "ink"]) {
      const c = document.createElement("canvas");
      c.className = `word-${layer}`;
      c.dataset.origW = String(word.w);
      c.dataset.origH = String(word.h);
      c.style.width = cssW;
      stack.appendChild(c);
    }
    drawOriginalWordCanvas(stack.firstChild, word);
    // Husk ordet, så det rensede laget kan tegnes på nytt i ny oppløsning når skalaen endres
    stack._word = word;
    stack._inkThreshold = inkThreshold;
    if (state.cleanMix > 0) {
      drawWordTokenCanvas(stack.lastChild, word, inkThreshold);
    } else {
      stack.lastChild.dataset.inkPending = "1";
      // Tomt lag med samme sideforhold som ordet (høyden følger sideforholdet)
      stack.lastChild.width = word.w;
      stack.lastChild.height = word.h;
    }
    return stack;
  }

  /**
   * Side uten ord: blank side (vanlig mellom kapitler og på forsatsblad) eller en illustrasjon.
   * Blanke sider får en rolig melding; sider med blekk men uten tekstlinjer vises som bilde.
   * Vi blar ikke automatisk videre, så leseren alltid vet hvor i boka hen er.
   */
  function renderPageWithoutText(target = liquidReader) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    let inkShare = 0;
    if (w && h) {
      // Andel mørke piksler i et nedskalert bilde av midten av siden (kanter og skygge utenfor)
      const sw = 160;
      const sh = Math.max(1, Math.round((sw * h) / w));
      const probe = document.createElement("canvas");
      probe.width = sw;
      probe.height = sh;
      const pctx = probe.getContext("2d", { willReadFrequently: true });
      pctx.drawImage(sourceCanvas, 0, 0, sw, sh);
      const data = pctx.getImageData(0, 0, sw, sh).data;
      const lum = new Uint8Array(sw * sh);
      let sum = 0;
      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        lum[p] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
        sum += lum[p];
      }
      const mean = sum / lum.length;
      let dark = 0;
      let total = 0;
      for (let y = Math.round(sh * 0.08); y < sh * 0.92; y++) {
        for (let x = Math.round(sw * 0.08); x < sw * 0.92; x++) {
          total++;
          if (lum[y * sw + x] < mean - 55) dark++;
        }
      }
      inkShare = total ? dark / total : 0;
    }

    const box = document.createElement("div");
    box.className = "page-without-text";
    const canTurn = canTurnBookPage(1);
    if (inkShare > 0.01) {
      // Illustrasjon, kart, tabell o.l.: vis siden som bilde
      const img = document.createElement("canvas");
      const scale = Math.min(1, 1400 / Math.max(1, w));
      img.width = Math.round(w * scale);
      img.height = Math.round(h * scale);
      img.getContext("2d").drawImage(sourceCanvas, 0, 0, img.width, img.height);
      img.className = "page-without-text-image";
      img.setAttribute("role", "img");
      img.setAttribute("aria-label", "Side uten tekstlinjer, vist som bilde");
      box.appendChild(img);
    } else {
      const title = document.createElement("p");
      title.className = "page-without-text-title";
      title.textContent = "Blank side";
      box.appendChild(title);
      if (canTurn) {
        const hint = document.createElement("p");
        hint.className = "page-without-text-hint";
        hint.textContent = "Bla videre for neste side";
        box.appendChild(hint);
      }
    }
    if (canTurn) {
      const next = document.createElement("button");
      next.type = "button";
      next.className = "page-without-text-next";
      next.textContent = "Neste side →";
      next.addEventListener("click", (e) => {
        e.stopPropagation();
        turnBookPage(1);
      });
      box.appendChild(next);
    }
    target.appendChild(box);
  }

  /**
   * Figur eller tabell som ett bilde i flyten (egen rad, aldri bredere enn leseflaten).
   * Trykk åpner bildet i full oppløsning med zoom og panorering i alle retninger.
   */
  function createFigureTile(fig) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "figure-tile";
    btn.setAttribute(
      "aria-label",
      fig.kind === "table"
        ? "Tabell. Trykk for å forstørre."
        : fig.kind === "footnote"
          ? "Fotnoter. Trykk for å forstørre."
          : "Bilde. Trykk for å forstørre."
    );
    const c = document.createElement("canvas");
    c.className = "figure-img";
    c.width = fig.w;
    c.height = fig.h;
    c.dataset.origW = String(fig.w);
    c.getContext("2d").drawImage(sourceCanvas, fig.x, fig.y, fig.w, fig.h, 0, 0, fig.w, fig.h);
    c.style.width = `${(fig.w * state.scaleFactor).toFixed(1)}px`;
    const frame = document.createElement("span");
    frame.className = "figure-frame";
    frame.appendChild(c);
    const hint = document.createElement("span");
    hint.className = "figure-tile-hint";
    hint.setAttribute("aria-hidden", "true");
    hint.textContent = "⤢";
    frame.appendChild(hint);
    btn.appendChild(frame);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openFigureViewer(fig, c);
    });
    return btn;
  }

  const figureViewer = document.getElementById("figure-viewer");
  const figureViewerScroll = document.getElementById("figure-viewer-scroll");
  const figureViewerCanvas = document.getElementById("figure-viewer-canvas");
  const figureView = { w: 1, h: 1, zoom: 1, fit: 1 };

  function figureFitZoom() {
    const availW = Math.max(100, figureViewerScroll.clientWidth - 16);
    const availH = Math.max(100, figureViewerScroll.clientHeight - 16);
    return Math.min(availW / figureView.w, availH / figureView.h, 4);
  }

  /** Setter zoom og holder punktet (px, py) i visningen (standard: midten) på samme sted. */
  function setFigureZoom(zoom, px = null, py = null) {
    const minZoom = Math.min(figureView.fit, 1) * 0.5;
    const z = Math.max(minZoom, Math.min(8, zoom));
    const el = figureViewerScroll;
    const ox = px ?? el.clientWidth / 2;
    const oy = py ?? el.clientHeight / 2;
    const cx = (el.scrollLeft + ox) / (figureView.w * figureView.zoom);
    const cy = (el.scrollTop + oy) / (figureView.h * figureView.zoom);
    figureView.zoom = z;
    figureViewerCanvas.style.width = `${(figureView.w * z).toFixed(1)}px`;
    figureViewerCanvas.style.height = `${(figureView.h * z).toFixed(1)}px`;
    el.scrollLeft = cx * figureView.w * z - ox;
    el.scrollTop = cy * figureView.h * z - oy;
  }

  function openFigureViewer(fig, tileCanvas = null) {
    if (!figureViewer) return;
    figureView.w = fig.w;
    figureView.h = fig.h;
    figureViewerCanvas.width = fig.w;
    figureViewerCanvas.height = fig.h;
    // Brikken har bildet i full oppløsning; sourceCanvas kan alt holde en annen side (kontinuerlig rulling)
    const ctx = figureViewerCanvas.getContext("2d");
    if (tileCanvas && tileCanvas.width === fig.w) ctx.drawImage(tileCanvas, 0, 0);
    else ctx.drawImage(sourceCanvas, fig.x, fig.y, fig.w, fig.h, 0, 0, fig.w, fig.h);
    figureViewer.showModal();
    figureView.fit = figureFitZoom();
    figureView.zoom = figureView.fit;
    setFigureZoom(figureView.fit);
    figureViewerScroll.scrollTo(0, 0);
  }

  if (figureViewer) {
    const zoomBtn = (id, fn) => document.getElementById(id)?.addEventListener("click", fn);
    zoomBtn("figure-zoom-in", () => setFigureZoom(figureView.zoom * 1.5));
    zoomBtn("figure-zoom-out", () => setFigureZoom(figureView.zoom / 1.5));
    zoomBtn("figure-zoom-fit", () => setFigureZoom(figureView.fit));
    figureViewer.addEventListener("close", () => {
      // Frigjør lerretsminnet (Safari på iPhone)
      figureViewerCanvas.width = 0;
      figureViewerCanvas.height = 0;
    });
    // Dobbeltklikk/-trykk veksler mellom tilpasset og forstørret rundt punktet
    figureViewerScroll.addEventListener("dblclick", (e) => {
      const r = figureViewerScroll.getBoundingClientRect();
      const target = figureView.zoom > figureView.fit * 1.2 ? figureView.fit : Math.max(1, figureView.fit * 2.5);
      setFigureZoom(target, e.clientX - r.left, e.clientY - r.top);
    });
    // Ctrl + hjul (knip på styreflate)
    figureViewerScroll.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const r = figureViewerScroll.getBoundingClientRect();
        setFigureZoom(figureView.zoom * Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      },
      { passive: false }
    );
    // Knip med to fingre; én finger panorerer som vanlig rulling
    let pinch = null;
    const pinchInfo = (t) => {
      const r = figureViewerScroll.getBoundingClientRect();
      return {
        d: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY),
        x: (t[0].clientX + t[1].clientX) / 2 - r.left,
        y: (t[0].clientY + t[1].clientY) / 2 - r.top,
      };
    };
    figureViewerScroll.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 2) pinch = { ...pinchInfo(e.touches), zoom: figureView.zoom };
      },
      { passive: true }
    );
    figureViewerScroll.addEventListener(
      "touchmove",
      (e) => {
        if (!pinch || e.touches.length !== 2) return;
        e.preventDefault();
        const p = pinchInfo(e.touches);
        if (pinch.d > 0) setFigureZoom((pinch.zoom * p.d) / pinch.d, p.x, p.y);
      },
      { passive: false }
    );
    const endPinch = (e) => {
      if (e.touches.length < 2) pinch = null;
    };
    figureViewerScroll.addEventListener("touchend", endPinch, { passive: true });
    figureViewerScroll.addEventListener("touchcancel", endPinch, { passive: true });
  }

  /**
   * Safari på iPhone frigjør lerretsminne sent og har et fast tak for hele fanen. Uten dette
   * kan fanen henge eller ordene bli blanke etter noen sideskift.
   */
  function releaseWordCanvases() {
    liquidReader.querySelectorAll("canvas").forEach((c) => {
      c.width = 0;
      c.height = 0;
    });
  }

  /** Tegner det rensede laget på nytt når skalaen krever en annen oppløsning (etter at glideren står i ro). */
  let inkRescaleTimer = 0;
  function scheduleInkRescale() {
    clearTimeout(inkRescaleTimer);
    inkRescaleTimer = setTimeout(() => {
      const scale = inkRenderScale();
      if (state.inkPending || scale === state.inkScaleDrawn) return;
      state.inkScaleDrawn = scale;
      liquidReader.querySelectorAll(":scope > :not(.frozen-page) .word-stack").forEach((stack) => {
        if (stack._word) drawWordTokenCanvas(stack.lastChild, stack._word, stack._inkThreshold);
      });
    }, 250);
  }

  function renderLiquidWords(inkThreshold) {
    const t0 = performance.now();
    const place = beginContinuousRender();
    state.inkPending = state.cleanMix <= 0;
    state.inkScaleDrawn = inkRenderScale();
    // Tegn i firkanter står tett: ingen ordmellomrom mellom brikkene
    liquidReader.classList.toggle("square-script", Boolean(state.detectedVertical));
    applyAppearanceVariables();
    updateReaderSpacingVariables();

    if (state.detectedWords.length === 0) {
      const blank = document.createDocumentFragment();
      renderPageWithoutText(blank);
      finishContinuousRender(blank, place);
      tracePerfPill.textContent = "0 ms";
      return;
    }

    const fragment = document.createDocumentFragment();
    const lineMetrics = [];
    const figures = state.detectedFigures || [];
    const appendFigures = (afterLine) => {
      for (const fig of figures) {
        if (fig.afterLine === afterLine) fragment.appendChild(createFigureTile(fig));
      }
    };
    appendFigures(-1);
    // Treff fra tekstsøket (#open=…&q=…) på siden som tegnes nå, i analyseoppløsningen
    const pageHits = searchHitBoxesForRenderedPage();

    state.detectedLines.forEach((line, lineIdx) => {
      if (lineIdx > 0) appendFigures(lineIdx - 1);
      if (line.isParagraphStart) {
        const br = document.createElement("div");
        br.className = "liquid-paragraph-break";
        br.setAttribute("aria-hidden", "true");
        fragment.appendChild(br);
      } else if (lineIdx > 0) {
        // Mykt linjeskift mellom originale boklinjer (aktivt når original linjebredde får plass på skjermen)
        const lbr = document.createElement("div");
        lbr.className = "liquid-line-break";
        lbr.setAttribute("aria-hidden", "true");
        fragment.appendChild(lbr);
      }

      let wordWidthSum = 0;
      for (const word of line.words) {
        wordWidthSum += word.w;
      }
      // Alle linjer måles (også korte), så spaltebredden i «Auto» rommer den bredeste linjen
      if (line.words.length > 0) {
        lineMetrics.push({
          wordSum: wordWidthSum,
          count: line.words.length,
          indent: Boolean(line.hasFirstLineIndent),
        });
      }

      for (let wIdx = 0; wIdx < line.words.length; wIdx++) {
        const word = line.words[wIdx];
        const token = document.createElement("span");
        token.className = "word-token";
        if (wIdx === 0 && line.hasFirstLineIndent) {
          token.classList.add("paragraph-indent-token");
        }
        if (word.joinWithNextWord) {
          token.classList.add("hyphen-orig-part");
        }
        if (word.joinedToPrevWord) {
          token.classList.add("hyphen-orig-next-part");
        }
        if (word.cjkSpaceBefore) token.classList.add("cjk-space-before");
        markSearchHitToken(token, pageHits, word);
        if (state.selectedWord && state.selectedWord.id === word.id) {
          token.classList.add("active-word");
        }
        token.dataset.wordId = String(word.id);

        const wCanvas = createWordStack(word, inkThreshold);

        // Koble hover/trykk på ordet i leseren til markering i originalbildet + lupe
        token.addEventListener("pointerenter", () => {
          state.hoveredWordId = word.id;
          drawOverlayBoxes();
        });
        token.addEventListener("pointerleave", () => {
          if (state.hoveredWordId === word.id) {
            state.hoveredWordId = null;
            drawOverlayBoxes();
          }
        });
        token.addEventListener("click", () => {
          if (token.classList.contains("frozen-page")) return; // annen side enn den som er analysert
          document
            .querySelectorAll(".word-token.active-word")
            .forEach((el) => el.classList.remove("active-word"));
          token.classList.add("active-word");
          state.hoveredWordId = word.id;
          state.selectedWord = word;
          drawOverlayBoxes();
          updateWordLoupe(word, inkThreshold);
        });

        token.appendChild(wCanvas);
        fragment.appendChild(token);

        // Hvis dette ordet slutter med bindestrek (f.eks. "bok-") og skal limes sammen
        // med første ord på neste linje ("bad") i kontinuerlig fri flyt -> lag sammensydd "bokbad"-token!
        if (word.joinWithNextWord) {
          const nextWord = word.joinWithNextWord;
          const mergedToken = document.createElement("span");
          mergedToken.className = "word-token hyphen-merged-token";
          if (wIdx === 0 && line.hasFirstLineIndent) {
            mergedToken.classList.add("paragraph-indent-token");
          }
          mergedToken.dataset.wordId = String(word.id);
          markSearchHitToken(mergedToken, pageHits, word, nextWord);
          mergedToken.title = `Sammensydd orddeling (linje ${line.lineIndex + 1} + ${line.lineIndex + 2})`;

          // Første del uten bindestrek ("bok")
          const trimmedWordA = {
            ...word,
            w: Math.max(3, word.wWithoutHyphen || word.w),
          };
          const canvasA = createWordStack(trimmedWordA, inkThreshold);

          // Andre del fra starten av neste linje ("bad")
          const canvasB = createWordStack(nextWord, inkThreshold);

          mergedToken.addEventListener("pointerenter", () => {
            state.hoveredWordId = word.id;
            drawOverlayBoxes();
          });
          mergedToken.addEventListener("pointerleave", () => {
            if (state.hoveredWordId === word.id) {
              state.hoveredWordId = null;
              drawOverlayBoxes();
            }
          });
          mergedToken.addEventListener("click", () => {
            if (mergedToken.classList.contains("frozen-page")) return;
            document
              .querySelectorAll(".word-token.active-word")
              .forEach((el) => el.classList.remove("active-word"));
            mergedToken.classList.add("active-word");
            state.hoveredWordId = word.id;
            state.selectedWord = word;
            drawOverlayBoxes();
            updateWordLoupe(word, inkThreshold);
          });

          mergedToken.appendChild(canvasA);
          mergedToken.appendChild(canvasB);
          fragment.appendChild(mergedToken);
        }
      }
    });

    appendFigures(state.detectedLines.length - 1);

    // Linjebreddene brukes av evaluateSmartLineFlow til å avgjøre om originalens linjeskift
    // får plass. (Tidligere ble 85-persentilen brukt; da ble de 15 % bredeste linjene brutt, og
    // siste ord ble stående alene på en egen rad – «spøkelsesavsnitt».)
    state.lineWidthMetrics = lineMetrics;
    updateDocumentMeasure(lineMetrics);

    finishContinuousRender(fragment, place);
    afterSearchHitRender();

    // Velg første ord med litt lengde som standard i lupen hvis ingen er valgt ennå
    if (!state.selectedWord && state.detectedWords.length > 0) {
      state.selectedWord =
        state.detectedWords.find((w) => w.w >= 26) || state.detectedWords[0];
    } else if (state.selectedWord) {
      state.selectedWord =
        state.detectedWords.find((w) => w.id === state.selectedWord.id) ||
        state.detectedWords.find((w) => w.w >= 26) ||
        state.detectedWords[0];
    }
    updateWordLoupe(state.selectedWord, inkThreshold);

    const elapsedMs = Math.round(performance.now() - t0);
    tracePerfPill.textContent = `${elapsedMs} ms (${state.detectedWords.length} ord)`;
  }

  /**
   * Oppdaterer kun CSS-dimensjoner når brukeren drar i Forstørring eller Linjeavstand
   * (0 ms forsinkelse, trenger ikke kjøre bildeanalyse på nytt!).
   */
  /**
   * Setter fargevalg, blanding mellom original og renset tekst, og kantmykhet som klasser og
   * CSS-variabler på leseren. Ingen ny tegning trengs (unntatt blekkfarge, se paletteButtons).
   */
  function applyAppearanceVariables() {
    const m = Math.max(0, Math.min(1, state.cleanMix));
    // Halvveis vises begge lagene fullt: papirstrukturen fra originalen med skarpt blekk oppå
    const inkOpacity = Math.min(1, m * 2);
    const origOpacity = Math.min(1, (1 - m) * 2);
    const palette = PALETTES[state.palette] ? state.palette : "paper";
    // Slå av/på enkeltklasser, så flytmodus-klassene fra evaluateSmartLineFlow beholdes
    for (const name of Object.keys(PALETTES)) {
      liquidReader.classList.toggle(`palette-${name}`, name === palette);
    }
    liquidReader.classList.toggle("shows-original", origOpacity > 0);
    liquidReader.classList.toggle("soft-edges", state.edgeSoftness > 0);
    liquidReader.style.setProperty("--ink-opacity", inkOpacity.toFixed(2));
    liquidReader.style.setProperty("--orig-opacity", origOpacity.toFixed(2));
    const paletteBg = PALETTES[palette].bg;
    liquidReader.style.setProperty("--reader-bg", paletteBg || state.sampledPaperHex || "#f6efe0");
    // Hvitbalanse for originalutklippene: papirfargen målt i selve ordutklippene skaleres til
    // hvitt per fargekanal (SVG-filteret #orig-paper-balance), og multipliseres så inn i
    // bakgrunnen. Blekket beholder fargetonen.
    const paper = state.cropPaperRgb || { r: 220, g: 210, b: 190 };
    const slope = (v) => Math.min(2.5, 255 / Math.max(90, v)).toFixed(3);
    const balance = document.getElementById("orig-paper-balance");
    if (balance) {
      balance.querySelector("feFuncR")?.setAttribute("slope", slope(paper.r));
      balance.querySelector("feFuncG")?.setAttribute("slope", slope(paper.g));
      balance.querySelector("feFuncB")?.setAttribute("slope", slope(paper.b));
    }
    // Myk kant: inntil ca. 1,5 % av linjehøyden på skjermen (mer blir bare uskarpt)
    const blurPx = state.edgeSoftness * 0.015 * (state.medianLineHeight || 24) * state.scaleFactor;
    liquidReader.style.setProperty("--ink-blur", `${blurPx.toFixed(2)}px`);
  }

  const APPEARANCE_STORAGE_KEY = "tilereflow_appearance";

  function currentAppearance() {
    return {
      scale: state.scaleFactor,
      cleanMix: state.cleanMix,
      palette: state.palette,
      strokeOffset: state.strokeOffset,
      edgeSoftness: state.edgeSoftness,
      lineGap: state.lineGapMultiplier,
    };
  }

  /** Lagrer utseendet som «sist brukte» og på boka som er åpen (innstillinger per bok). */
  function saveAppearanceSettings() {
    const values = currentAppearance();
    try {
      localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(values));
    } catch (err) {
      // Privat modus / blokkert lagring: innstillingene gjelder bare denne økten
    }
    if (typeof updateCurrentReadingEntry === "function") {
      updateCurrentReadingEntry({ appearance: values });
    }
  }

  function applyAppearanceValues(values) {
    if (!values || typeof values !== "object") return;
    const num = (v, lo, hi) => (typeof v === "number" && v >= lo && v <= hi ? v : null);
    const scale = num(values.scale, 0.35, 3.5);
    if (scale !== null) state.scaleFactor = scale;
    const mix = num(values.cleanMix, 0, 1);
    if (mix !== null) state.cleanMix = mix;
    if (PALETTES[values.palette]) state.palette = values.palette;
    const stroke = num(values.strokeOffset, -15, 18);
    if (stroke !== null) state.strokeOffset = stroke;
    const soft = num(values.edgeSoftness, 0, 1);
    if (soft !== null) state.edgeSoftness = soft;
    const gap = num(values.lineGap, 1, 2.4);
    if (gap !== null) state.lineGapMultiplier = gap;
  }

  function loadAppearanceSettings() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) || "null");
    } catch (err) {
      saved = null;
    }
    applyAppearanceValues(saved);
  }

  function syncAppearanceControls() {
    scaleSlider.value = String(Math.round(state.scaleFactor * 100));
    scaleOutput.textContent = `${Math.round(state.scaleFactor * 100)}%`;
    if (cleanMixSlider) cleanMixSlider.value = String(Math.round(state.cleanMix * 100));
    setCleanMixLabel();
    strokeWeightSlider.value = String(state.strokeOffset);
    strokeWeightOutput.textContent = state.strokeOffset > 0 ? `+${state.strokeOffset}` : String(state.strokeOffset);
    if (edgeSoftnessSlider) edgeSoftnessSlider.value = String(Math.round(state.edgeSoftness * 100));
    lineGapSlider.value = String(state.lineGapMultiplier);
    lineGapOutput.textContent = `${state.lineGapMultiplier.toFixed(2)}×`;
    syncPaletteButtons();
  }

  function applyScaleWithoutResegmenting() {
    const canvases = liquidReader.querySelectorAll(".word-token canvas");
    canvases.forEach((c) => {
      const origW = Number(c.dataset.origW);
      const origH = Number(c.dataset.origH);
      if (c.closest(".word-stack")) {
        c.style.width = `${(origW * state.scaleFactor).toFixed(3)}px`;
      } else {
        c.style.width = `${Math.round(origW * state.scaleFactor)}px`;
        c.style.height = `${Math.round(origH * state.scaleFactor)}px`;
      }
    });
    liquidReader.querySelectorAll(".figure-img").forEach((c) => {
      c.style.width = `${(Number(c.dataset.origW) * state.scaleFactor).toFixed(1)}px`;
    });
    liquidReader.querySelectorAll(".word-stack[data-collapse-y]").forEach((stack) => {
      const collapse = Number(stack.dataset.collapseY);
      stack.style.marginBlock = `${(-collapse * state.scaleFactor).toFixed(2)}px`;
    });
    updateReaderSpacingVariables();
  }

  function updateReaderSpacingVariables() {
    const wordGapPx = Math.round(8 * state.scaleFactor);
    const lineGapPx = Math.round(
      10 * state.scaleFactor * (state.lineGapMultiplier - 0.85)
    );
    liquidReader.style.setProperty("--liquid-word-gap", `${wordGapPx}px`);
    liquidReader.style.setProperty(
      "--liquid-line-gap",
      `${Math.max(4, lineGapPx)}px`
    );
    evaluateSmartLineFlow();
  }

  /**
   * Smart linjebryting:
   * - I "auto"-modus måler vi bredden til en full original boklinje ved nåværende skala.
   * - Hvis den originale linjebredden får plass inne i leseflaten (f.eks. på Mac ved vanlig zoom),
   *   beholder vi bokens originale linjeskift og linjelengde (preserve-original-lines),
   *   slik at ord fra linjen under ikke trekkes opp!
   * - Så snart du forstørrer (med Cmd-+ eller slider) eller leser på en smal mobilskjerm
   *   slik at originallinjen ville blitt brutt på midten, glir den sømløst over i
   *   kontinuerlig fri flyt (continuous-liquid-flow)!
   */
  /**
   * Nødvendig bredde i px for én originallinje: ordbredder + mellomrom + 2 px marg per ordbrikke
   * + innrykk på første linje i avsnitt (samme mål som CSS-en bruker).
   */
  function lineMetricPx(m) {
    const wordGapPx = Math.round(8 * state.scaleFactor);
    return (
      m.wordSum * state.scaleFactor +
      Math.max(0, m.count - 1) * wordGapPx +
      m.count * 2 +
      (m.indent ? wordGapPx * 2.35 : 0)
    );
  }

  // Bokens vanlige satsbredde, målt på sider med nok linjer. Spalten i leseren er én bredde for
  // hele rullen (også frosne sider i kontinuerlig rulling), og den skal ikke krympe til en smal
  // stripe fordi siden som sist ble analysert, er en planside med kort bildetekst, en tittelside
  // eller et vers (Under tropenes himmel …2014092208013, indeks 5–9: 523 → 289 px).
  const MEASURE_MIN_LINES = 8;
  const MEASURE_PERCENTILE = 0.8; // robust mot enkeltlinjer fra bilder eller rusk

  /** Samme bok også når manifestet lastes på nytt (delingslenke, sidevalg fra en lenke). */
  function bookIdentity(book) {
    const first = book.pages[0] || {};
    return `${first.canvasId || first.serviceId || first.imageUrl || book.title}|${book.pages.length}`;
  }

  function updateDocumentMeasure(lineMetrics) {
    // Knyttet til boken (manifestet/PDF-en) som er lastet; enkeltbilder har bare sin egen side
    const book = state.iiifBook;
    if (!book) {
      state.docMeasure = null;
      return;
    }
    const id = bookIdentity(book);
    if (!state.docMeasure || state.docMeasure.id !== id) state.docMeasure = { id, metric: null, pageWidest: new Map() };
    // Bredeste linje per side: frosne sider beholder sine egne linjeskift, så spalten må romme
    // den bredeste linjen på alle sider som ligger i leseren (ellers brekkes ett ord ned)
    let widest = null;
    for (const m of lineMetrics) if (!widest || lineMetricPx(m) > lineMetricPx(widest)) widest = m;
    if (widest) state.docMeasure.pageWidest.set(book.currentIndex, widest);
    if (lineMetrics.length < MEASURE_MIN_LINES) return;
    const sorted = [...lineMetrics].sort((a, b) => lineMetricPx(a) - lineMetricPx(b));
    const typical = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * MEASURE_PERCENTILE))];
    const known = state.docMeasure.metric;
    if (!known || lineMetricPx(typical) > lineMetricPx(known)) state.docMeasure.metric = typical;
  }

  function evaluateSmartLineFlow() {
    if (!liquidReader) return;
    let widestLinePx = 0;
    for (const m of state.lineWidthMetrics || []) {
      const px = lineMetricPx(m);
      if (px > widestLinePx) widestLinePx = px;
    }
    // Aldri smalere enn bokens vanlige satsbredde (se updateDocumentMeasure)
    const measure = state.docMeasure;
    if (measure && state.iiifBook && measure.id === bookIdentity(state.iiifBook)) {
      if (measure.metric) widestLinePx = Math.max(widestLinePx, lineMetricPx(measure.metric));
      // … og aldri smalere enn den bredeste linjen på en frossen side i rullen
      liquidReader.querySelectorAll(":scope > .liquid-page-divider").forEach((d) => {
        const m = measure.pageWidest.get(Number(d.dataset.page));
        if (m) widestLinePx = Math.max(widestLinePx, lineMetricPx(m));
      });
    }
    const naturalLinePx = Math.ceil(widestLinePx || 640 * state.scaleFactor) + 8;

    liquidReader.style.setProperty("--natural-column-width", `${naturalLinePx}px`);

    const readerWidth = liquidReader.clientWidth || window.innerWidth;
    const minSidePadding = 44; // Minste samlede venstre+høyre marg
    // 16 px slark for rullefelt (samme slark som i CSS-regelen for .preserve-original-lines)
    const availableWidth = Math.max(180, readerWidth - minSidePadding - 16);

    let keepOriginalLines = false;
    if (state.flowMode === "lines") {
      keepOriginalLines = true;
    } else if (state.flowMode === "liquid") {
      keepOriginalLines = false;
    } else {
      // "auto": Behold original linjelengde når hele boklinjen får plass i vinduet!
      keepOriginalLines = naturalLinePx <= availableWidth;
    }

    liquidReader.classList.toggle("preserve-original-lines", keepOriginalLines);
    liquidReader.classList.toggle("continuous-liquid-flow", !keepOriginalLines);
  }

  if (typeof ResizeObserver !== "undefined" && liquidReader) {
    const ro = new ResizeObserver(() => {
      evaluateSmartLineFlow();
    });
    ro.observe(liquidReader);
  } else {
    window.addEventListener("resize", () => evaluateSmartLineFlow());
  }

  function updateStatsBar() {
    const lineCount = state.detectedLines.length;
    const wordCount = state.detectedWords.length;
    const cropLabel = state.cropRect
      ? `Utsnitt (${Math.round(state.cropRect.w)}×${Math.round(state.cropRect.h)} px)`
      : `Hele siden (${sourceCanvas.width}×${sourceCanvas.height} px)`;

    statsBar.innerHTML = `
      <span class="stat-chip">📏 ${cropLabel}</span>
      <span class="stat-chip">☰ ${lineCount} tekstlinjer</span>
      <span class="stat-chip">🔤 ${wordCount} ord</span>
      <span class="stat-chip">¶ ${state.detectedParagraphCount} avsnitt</span>
      <span class="stat-chip">🔗 ${state.detectedHyphenJoinCount} sammensydde orddelinger</span>
    `;
    updateZenPageLabel();
  }

  // =========================================================================
  // 6. INTERAKTIV UTSNITTSMARKERING (DRA I KANTER/HJØRNER ELLER NY BOKS)
  // =========================================================================

  let isDraggingCrop = false;
  let dragMode = "new"; // 'new' | 'w' | 'e' | 'n' | 's' | 'nw' | 'ne' | 'sw' | 'se'
  let dragStartPt = null;
  let initialCropSnapshot = null;

  function clientToCanvasCoords(clientX, clientY) {
    const rect = sourceCanvas.getBoundingClientRect();
    const scaleX = sourceCanvas.width / rect.width;
    const scaleY = sourceCanvas.height / rect.height;
    return {
      x: Math.max(0, Math.min(sourceCanvas.width, (clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(sourceCanvas.height, (clientY - rect.top) * scaleY)),
    };
  }

  /**
   * Sjekker om brukeren trykker på en av kantene eller hjørnene til eksisterende utsnitt.
   */
  function hitTestCropEdges(pt, crop) {
    if (!crop) return "new";
    const rect = sourceCanvas.getBoundingClientRect();
    const scale = sourceCanvas.width / Math.max(1, rect.width);
    // 22 CSS-pikslers treffsone rundt kantene/hjørnene (enkelt både med mus og finger)
    const tol = Math.max(18, 22 * scale);

    const nearLeft =
      Math.abs(pt.x - crop.x) <= tol &&
      pt.y >= crop.y - tol &&
      pt.y <= crop.y + crop.h + tol;
    const nearRight =
      Math.abs(pt.x - (crop.x + crop.w)) <= tol &&
      pt.y >= crop.y - tol &&
      pt.y <= crop.y + crop.h + tol;
    const nearTop =
      Math.abs(pt.y - crop.y) <= tol &&
      pt.x >= crop.x - tol &&
      pt.x <= crop.x + crop.w + tol;
    const nearBottom =
      Math.abs(pt.y - (crop.y + crop.h)) <= tol &&
      pt.x >= crop.x - tol &&
      pt.x <= crop.x + crop.w + tol;

    if (nearTop && nearLeft) return "nw";
    if (nearTop && nearRight) return "ne";
    if (nearBottom && nearLeft) return "sw";
    if (nearBottom && nearRight) return "se";
    if (nearLeft) return "w";
    if (nearRight) return "e";
    if (nearTop) return "n";
    if (nearBottom) return "s";
    return "new";
  }

  function computeResizedCrop(mode, startCrop, currPt) {
    let left = startCrop.x;
    let right = startCrop.x + startCrop.w;
    let top = startCrop.y;
    let bottom = startCrop.y + startCrop.h;

    if (mode.includes("w")) left = Math.min(right - 30, currPt.x);
    if (mode.includes("e")) right = Math.max(left + 30, currPt.x);
    if (mode.includes("n")) top = Math.min(bottom - 30, currPt.y);
    if (mode.includes("s")) bottom = Math.max(top + 30, currPt.y);

    return {
      x: Math.max(0, left),
      y: Math.max(0, top),
      w: Math.min(sourceCanvas.width - left, right - left),
      h: Math.min(sourceCanvas.height - top, bottom - top),
    };
  }

  function rememberCropRatio(rect) {
    if (!rect || !sourceCanvas.width || !sourceCanvas.height) {
      state.savedCropRatio = null;
      return;
    }
    state.savedCropRatio = {
      rx: rect.x / sourceCanvas.width,
      ry: rect.y / sourceCanvas.height,
      rw: rect.w / sourceCanvas.width,
      rh: rect.h / sourceCanvas.height,
    };
  }

  canvasWrapper.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    canvasWrapper.setPointerCapture(e.pointerId);
    isDraggingCrop = true;
    dragStartPt = clientToCanvasCoords(e.clientX, e.clientY);
    dragMode = hitTestCropEdges(dragStartPt, state.cropRect);
    initialCropSnapshot = state.cropRect ? { ...state.cropRect } : null;
  });

  canvasWrapper.addEventListener("pointermove", (e) => {
    const curr = clientToCanvasCoords(e.clientX, e.clientY);
    if (!isDraggingCrop || !dragStartPt) {
      // Oppdater musepeker når man hovrer over en utsnittskant
      const hoverEdge = hitTestCropEdges(curr, state.cropRect);
      const cursorMap = {
        nw: "nwse-resize",
        se: "nwse-resize",
        ne: "nesw-resize",
        sw: "nesw-resize",
        w: "ew-resize",
        e: "ew-resize",
        n: "ns-resize",
        s: "ns-resize",
        new: "crosshair",
      };
      canvasWrapper.style.cursor = cursorMap[hoverEdge] || "crosshair";
      return;
    }

    let dragRect;
    if (dragMode !== "new" && initialCropSnapshot) {
      dragRect = computeResizedCrop(dragMode, initialCropSnapshot, curr);
    } else {
      dragRect = {
        x: Math.min(dragStartPt.x, curr.x),
        y: Math.min(dragStartPt.y, curr.y),
        w: Math.abs(curr.x - dragStartPt.x),
        h: Math.abs(curr.y - dragStartPt.y),
      };
    }
    drawOverlayBoxes(dragRect);
  });

  canvasWrapper.addEventListener("pointerup", (e) => {
    if (!isDraggingCrop || !dragStartPt) return;
    isDraggingCrop = false;
    const curr = clientToCanvasCoords(e.clientX, e.clientY);

    if (dragMode !== "new" && initialCropSnapshot) {
      state.cropRect = computeResizedCrop(dragMode, initialCropSnapshot, curr);
      rememberCropRatio(state.cropRect);
      resetCropBtn.disabled = false;
      runSegmentationAndRender();
    } else {
      const w = Math.abs(curr.x - dragStartPt.x);
      const h = Math.abs(curr.y - dragStartPt.y);
      // Krev minst 25x25 piksler for å aktivere nytt utsnitt
      if (w >= 25 && h >= 25) {
        state.cropRect = {
          x: Math.min(dragStartPt.x, curr.x),
          y: Math.min(dragStartPt.y, curr.y),
          w,
          h,
        };
        rememberCropRatio(state.cropRect);
        resetCropBtn.disabled = false;
        runSegmentationAndRender();
      } else {
        drawOverlayBoxes();
      }
    }
    dragStartPt = null;
    initialCropSnapshot = null;
  });

  resetCropBtn.addEventListener("click", () => {
    state.cropRect = null;
    state.savedCropRatio = null;
    resetCropBtn.disabled = true;
    runSegmentationAndRender();
  });

  if (autoCropBtn) {
    autoCropBtn.addEventListener("click", () => {
      const detected = autoDetectTextBlockCrop();
      if (detected) {
        state.cropRect = detected;
        rememberCropRatio(state.cropRect);
        resetCropBtn.disabled = false;
        runSegmentationAndRender();
      }
    });
  }

  if (adaptiveShadowToggle) {
    adaptiveShadowToggle.addEventListener("change", () => {
      state.useAdaptiveShadow = adaptiveShadowToggle.checked;
      ingestCanvasSource();
    });
  }

  if (mergeHyphensToggle) {
    mergeHyphensToggle.addEventListener("change", () => {
      state.mergeHyphens = mergeHyphensToggle.checked;
      runSegmentationAndRender();
    });
  }

  if (dejaggBaselineToggle) {
    dejaggBaselineToggle.addEventListener("change", () => {
      state.useDejaggBaseline = dejaggBaselineToggle.checked;
      runSegmentationAndRender();
    });
  }

  // Deskew / oppretting av skjeve skanninger
  if (deskewSlider) {
    deskewSlider.addEventListener("input", () => {
      const deg = Number(deskewSlider.value);
      applyDeskewRotation(deg);
    });
  }

  if (autoDeskewBtn) {
    autoDeskewBtn.addEventListener("click", () => {
      autoDetectSkewAngle();
    });
  }

  // =========================================================================
  // 7. HENDELSESLYTTERE FOR KONTROLLER, OPPLASTING OG UTKLIPPSTAVLE
  // =========================================================================

  presetSelect.addEventListener("change", () => {
    const val = presetSelect.value;
    if (val === "nb-hamsun-sult") {
      handleIiifInput(HAMSUN_SULT_URN, HAMSUN_SULT_DEFAULT_PAGE_INDEX);
    } else {
      generateSyntheticScan(val);
    }
  });

  prevPageBtn.addEventListener("click", () => {
    if (!canTurnBookPage(-1)) return;
    state.iiifBook.currentIndex = displayPageIndex() - 1;
    loadCurrentIiifBookPage();
  });

  nextPageBtn.addEventListener("click", () => {
    if (!canTurnBookPage(1)) return;
    state.iiifBook.currentIndex = displayPageIndex() + 1;
    loadCurrentIiifBookPage();
  });

  pageSelect.addEventListener("change", () => {
    if (!state.iiifBook) return;
    state.iiifBook.currentIndex = Number(pageSelect.value);
    loadCurrentIiifBookPage();
  });

  fileInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // samme fil kan velges på nytt
    if (file) (isJsonFile(file) ? importListFile(file) : openLocalFile(file));
  });

  // Lim inn bilde direkte med Ctrl+V / Cmd+V
  window.addEventListener("paste", (e) => {
    const target = e.target;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          openLocalFile(file, { title: "Innlimt skjermbilde" });
          break;
        }
      }
    }
  });

  // Slipp en fil hvor som helst i biblioteket (PC)
  window.addEventListener("dragover", (e) => {
    if (document.body.dataset.appScreen !== "library") return;
    if ([...(e.dataTransfer?.types || [])].includes("Files")) e.preventDefault();
  });
  window.addEventListener("drop", (e) => {
    if (document.body.dataset.appScreen !== "library") return;
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    e.preventDefault();
    if (isJsonFile(file)) {
      importListFile(file);
    } else if (file.type === "application/pdf" || /\.pdf$/i.test(file.name) || file.type.startsWith("image/")) {
      openLocalFile(file);
    }
  });

  if (toggleIiifBtn) {
    toggleIiifBtn.addEventListener("click", () => {
      const isHidden = iiifDrawer.hasAttribute("hidden");
      if (isHidden) {
        iiifDrawer.removeAttribute("hidden");
        toggleIiifBtn.setAttribute("aria-expanded", "true");
        iiifUrlInput.focus();
      } else {
        iiifDrawer.setAttribute("hidden", "");
        toggleIiifBtn.setAttribute("aria-expanded", "false");
      }
    });
  }

  iiifForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const link = iiifUrlInput.value.trim();
    if (!link) return;
    iiifForm.closest("dialog")?.close();
    iiifUrlInput.value = "";
    if (isOwnShareLink(link)) {
      handleShareHash(new URL(link).hash);
      return;
    }
    openDocument({ link });
  });

  showBoxesToggle.addEventListener("change", () => {
    drawOverlayBoxes();
  });

  scaleSlider.addEventListener("input", () => {
    const pct = Number(scaleSlider.value);
    scaleOutput.textContent = `${pct}%`;
    state.scaleFactor = pct / 100;
    applyScaleWithoutResegmenting();
    applyAppearanceVariables();
    saveAppearanceSettings();
    scheduleInkRescale();
  });

  spaceSlider.addEventListener("input", () => {
    const val = Number(spaceSlider.value);
    spaceOutput.textContent = `${val.toFixed(2)}×`;
    state.spaceSensitivity = val;
    runSegmentationAndRender();
  });

  contrastSlider.addEventListener("input", () => {
    const val = Number(contrastSlider.value);
    contrastOutput.textContent = val > 0 ? `+${val}` : String(val);
    state.contrastOffset = val;
    runSegmentationAndRender();
  });

  lineGapSlider.addEventListener("input", () => {
    const val = Number(lineGapSlider.value);
    lineGapOutput.textContent = `${val.toFixed(2)}×`;
    state.lineGapMultiplier = val;
    updateReaderSpacingVariables();
    saveAppearanceSettings();
  });

  function updateActiveAlgoSummaryPill() {
    if (!activeAlgoPill) return;
    const algoNames = {
      raw: "Rå piksler (1×)",
      superres: "Super-Res (3×)",
      vector: "Vektor-kontur",
      wireframe: "Vektor-trådramme",
    };
    const name = algoNames[state.traceMode] || state.traceMode;
    const sign = state.strokeOffset > 0 ? `+${state.strokeOffset}` : String(state.strokeOffset);
    activeAlgoPill.textContent = `${name} • ${state.smoothIterations} steg • ${state.preblurRadius.toFixed(1)} px blur • ${sign} fylde`;
  }

  function currentEffectiveInkThreshold() {
    return Math.max(
      25,
      Math.min(235, state.otsuThreshold + state.contrastOffset)
    );
  }

  flowModeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      flowModeButtons.forEach((b) => {
        b.classList.remove("active");
        b.setAttribute("aria-pressed", "false");
      });
      btn.classList.add("active");
      btn.setAttribute("aria-pressed", "true");
      state.flowMode = btn.dataset.flowMode;
      evaluateSmartLineFlow();
    });
  });

  traceModeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      traceModeButtons.forEach((b) => {
        b.classList.remove("active");
        b.setAttribute("aria-pressed", "false");
      });
      btn.classList.add("active");
      btn.setAttribute("aria-pressed", "true");
      state.traceMode = btn.dataset.traceMode;

      updateActiveAlgoSummaryPill();
      renderLiquidWords(currentEffectiveInkThreshold());
    });
  });

  smoothIterSlider.addEventListener("input", () => {
    const val = Number(smoothIterSlider.value);
    smoothIterOutput.textContent = `${val} steg`;
    state.smoothIterations = val;
    updateActiveAlgoSummaryPill();
    renderLiquidWords(currentEffectiveInkThreshold());
  });

  preblurSlider.addEventListener("input", () => {
    const val = Number(preblurSlider.value);
    preblurOutput.textContent = `${val.toFixed(1)} px`;
    state.preblurRadius = val;
    updateActiveAlgoSummaryPill();
    renderLiquidWords(currentEffectiveInkThreshold());
  });

  strokeWeightSlider.addEventListener("input", () => {
    const val = Number(strokeWeightSlider.value);
    strokeWeightOutput.textContent = val > 0 ? `+${val}` : String(val);
    state.strokeOffset = val;
    saveAppearanceSettings();
    updateActiveAlgoSummaryPill();
    renderLiquidWords(currentEffectiveInkThreshold());
  });

  // --- Utseende: Boksiden ↔ Renset tekst, farger og kant ---
  function setCleanMixLabel() {
    if (!cleanMixSlider) return;
    const pct = Math.round(state.cleanMix * 100);
    cleanMixSlider.setAttribute(
      "aria-valuetext",
      pct === 0 ? "Boksiden" : pct === 100 ? "Renset tekst" : `${pct} % renset`
    );
  }

  function syncPaletteButtons() {
    paletteButtons.forEach((b) => {
      const on = b.dataset.palette === state.palette;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  if (cleanMixSlider) {
    cleanMixSlider.addEventListener("input", () => {
      state.cleanMix = Number(cleanMixSlider.value) / 100;
      setCleanMixLabel();
      saveAppearanceSettings();
      if (state.cleanMix > 0 && state.inkPending) {
        // Det rensede laget ble ikke tegnet mens glideren sto på «Boksiden»
        renderLiquidWords(currentEffectiveInkThreshold());
      } else {
        applyAppearanceVariables();
      }
    });
  }

  if (edgeSoftnessSlider) {
    edgeSoftnessSlider.addEventListener("input", () => {
      state.edgeSoftness = Number(edgeSoftnessSlider.value) / 100;
      saveAppearanceSettings();
      applyAppearanceVariables();
    });
  }

  paletteButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.palette === btn.dataset.palette) return;
      state.palette = btn.dataset.palette;
      syncPaletteButtons();
      saveAppearanceSettings();
      // Blekkfargen er tegnet inn i det rensede laget, så det må tegnes på nytt
      renderLiquidWords(currentEffectiveInkThreshold());
    });
  });

  toggleLoupe.addEventListener("change", () => {
    updateWordLoupe(state.selectedWord, currentEffectiveInkThreshold());
  });

  mobileTabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      mobileTabButtons.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      workspaceGrid.dataset.activeView = btn.dataset.viewTarget;
    });
  });

  // =========================================================================
  // 8. TO-DELT ARKITEKTUR: BIBLIOTEK + FULLSKJERMS LESER MED TIDSSTYRTE PILLER
  // =========================================================================

  const readerView = document.getElementById("reader-view");
  const backToLibraryBtn = document.getElementById("back-to-library-btn");
  const openAaSheetBtn = document.getElementById("open-aa-sheet-btn");
  const closeAaSheetBtn = document.getElementById("close-aa-sheet-btn");
  const aaSettingsSheet = document.getElementById("aa-settings-sheet");

  // Mens en glider i skuffen dras, vises bare den glideren, så endringen i teksten bak sees klart
  function startAppearancePeek(e) {
    const range = e.target.closest?.(".aa-main-controls input[type=range]");
    const group = range?.closest(".slider-group");
    if (!group) return;
    aaSettingsSheet.classList.add("is-peeking");
    group.classList.add("is-active-control");
  }
  function endAppearancePeek() {
    if (!aaSettingsSheet?.classList.contains("is-peeking")) return;
    aaSettingsSheet.classList.remove("is-peeking");
    aaSettingsSheet.querySelectorAll(".is-active-control").forEach((el) => el.classList.remove("is-active-control"));
  }
  if (aaSettingsSheet) {
    aaSettingsSheet.addEventListener("pointerdown", startAppearancePeek);
    // «input» holder visningen også om nettleseren avbryter pekerhendelsen under dra
    aaSettingsSheet.addEventListener("input", (e) => {
      if (e.target.matches?.("input[type=range]") && e.target.matches(":active")) startAppearancePeek(e);
    });
    aaSettingsSheet.addEventListener("change", endAppearancePeek);
    ["pointerup", "touchend", "touchcancel"].forEach((type) => window.addEventListener(type, endAppearancePeek));
  }
  const openCropModalBtn = document.getElementById("open-crop-modal-btn");
  const closeCropModalBtn = document.getElementById("close-crop-modal-btn");
  const cropInspectorSheet = document.getElementById("crop-inspector-sheet");
  const hudTopPills = document.getElementById("hud-top-pills");
  const hudBottomPills = document.getElementById("hud-bottom-pills");
  const nbSearchForm = document.getElementById("nb-search-form");
  const nbSearchInput = document.getElementById("nb-search-input");
  const nbSearchResults = document.getElementById("nb-search-results");

  let hudTimerId = null;
  const HUD_DISPLAY_DURATION_MS = 4200;

  // Ordmarkering (ramme ved peker/trykk) vises bare når tracing-laben under «Flere valg» er åpen
  const traceLabDetails = document.getElementById("trace-lab-details");
  if (traceLabDetails) {
    const syncLabClass = () =>
      liquidReader.classList.toggle("lab-open", traceLabDetails.open);
    traceLabDetails.addEventListener("toggle", syncLabClass);
    syncLabClass();
  }

  function isAnySheetOpen() {
    const aaOpen = aaSettingsSheet && !aaSettingsSheet.hasAttribute("hidden");
    const cropOpen = cropInspectorSheet && !cropInspectorSheet.hasAttribute("hidden");
    return Boolean(aaOpen || cropOpen);
  }

  function showTransientHudPills(durationMs = HUD_DISPLAY_DURATION_MS) {
    if (!readerView) return;
    readerView.classList.add("hud-visible");
    if (hudTimerId) {
      clearTimeout(hudTimerId);
      hudTimerId = null;
    }
    if (!isAnySheetOpen() && durationMs > 0) {
      hudTimerId = setTimeout(() => {
        if (!isAnySheetOpen()) {
          readerView.classList.remove("hud-visible");
        }
      }, durationMs);
    }
  }

  function hideTransientHudPills() {
    if (hudTimerId) {
      clearTimeout(hudTimerId);
      hudTimerId = null;
    }
    if (aaSettingsSheet) aaSettingsSheet.setAttribute("hidden", "");
    if (openAaSheetBtn) openAaSheetBtn.setAttribute("aria-expanded", "false");
    if (readerView) readerView.classList.remove("hud-visible");
  }

  function openReaderScreen() {
    document.body.dataset.appScreen = "reader";
    if (continuousActive()) scheduleContinuousCheck(600);
    // Vis de flytende pillene i 3.5 sekunder ved åpning så brukeren ser at de finnes,
    // og la dem deretter gli mykt bort for 100 % ren bokside!
    showTransientHudPills(3500);
  }

  function openLibraryScreen() {
    hideTransientHudPills();
    if (cropInspectorSheet) cropInspectorSheet.setAttribute("hidden", "");
    document.body.dataset.appScreen = "library";
  }

  if (backToLibraryBtn) {
    backToLibraryBtn.addEventListener("click", () => openLibraryScreen());
  }

  // Åpne / lukke "Aa Utseende"-skuffen fra den flytende pillen
  if (openAaSheetBtn && aaSettingsSheet) {
    openAaSheetBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = aaSettingsSheet.hasAttribute("hidden");
      if (willOpen) {
        aaSettingsSheet.removeAttribute("hidden");
        openAaSheetBtn.setAttribute("aria-expanded", "true");
        showTransientHudPills(0); // Hold pillene synlige mens skuffen er åpen
      } else {
        aaSettingsSheet.setAttribute("hidden", "");
        openAaSheetBtn.setAttribute("aria-expanded", "false");
        showTransientHudPills(2200);
      }
    });
  }

  if (closeAaSheetBtn && aaSettingsSheet) {
    closeAaSheetBtn.addEventListener("click", () => {
      aaSettingsSheet.setAttribute("hidden", "");
      if (openAaSheetBtn) openAaSheetBtn.setAttribute("aria-expanded", "false");
      hideTransientHudPills();
    });
  }

  // Åpne / lukke "✂️ Utsnitt & Skjevhet"-modalen
  if (openCropModalBtn && cropInspectorSheet) {
    openCropModalBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (aaSettingsSheet) aaSettingsSheet.setAttribute("hidden", "");
      cropInspectorSheet.removeAttribute("hidden");
      drawOverlayBoxes();
      showTransientHudPills(0);
    });
  }

  if (closeCropModalBtn && cropInspectorSheet) {
    closeCropModalBtn.addEventListener("click", () => {
      cropInspectorSheet.setAttribute("hidden", "");
      hideTransientHudPills();
    });
  }

  // Forny tidsavbruddet hvis brukeren rører på de flytende pillene
  [hudTopPills, hudBottomPills].forEach((bar) => {
    if (!bar) return;
    bar.addEventListener("pointerDown", () => showTransientHudPills(HUD_DISPLAY_DURATION_MS));
    bar.addEventListener("pointermove", () => {
      if (readerView?.classList.contains("hud-visible") && !isAnySheetOpen()) {
        showTransientHudPills(HUD_DISPLAY_DURATION_MS);
      }
    });
  });

  // --- BIBLIOTEK FRA config.js (window.PIXEL_REFLOW_CONFIG) ---
  const APP_CONFIG = window.PIXEL_REFLOW_CONFIG || {};
  const libraryItemsById = new Map();

  /** Åpner et hylleelement fra config.js (kilde: nbUrn | manifest | pdf | image | synthetic). */
  function openLibraryItem(item, { showReader = true } = {}) {
    if (!item?.source) return;
    openDocument(
      item.source,
      {
        title: item.title,
        author: item.author,
        cover: item.cover,
        glyph: item.glyph,
        startPage: typeof item.startPage === "number" ? item.startPage : null,
      },
      { showReader }
    );
  }

  // =========================================================================
  // 8b. LESELISTEN, ÅPNE-VINDUER OG INNSTILLINGER PER BOK
  //
  // Alt lagres bare i denne nettleseren: leselisten i localStorage, og lokale filer (PDF og
  // bilder) i IndexedDB, så de kan åpnes igjen fra leselisten. Hver oppføring har sin egen side
  // og sitt eget utseende; en ny bok starter med sist brukte utseende.
  // =========================================================================
  const READING_LIST_KEY = "tilereflow_reading_list";
  const READING_LIST_MAX = 30;
  const FILE_STORE_MAX_BYTES = 50 * 1024 * 1024; // større filer må velges på nytt
  const readingListSection = document.getElementById("reading-list-section");
  const readingListCurrent = document.getElementById("reading-list-current");
  const readingListEl = document.getElementById("reading-list");
  const searchDialog = document.getElementById("search-dialog");
  const linkDialog = document.getElementById("link-dialog");

  function loadReadingList() {
    try {
      const list = JSON.parse(localStorage.getItem(READING_LIST_KEY) || "[]");
      return Array.isArray(list) ? list.filter((e) => e && e.key && e.source) : [];
    } catch (err) {
      return [];
    }
  }

  let readingList = loadReadingList();

  function saveReadingList() {
    readingList.sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));
    const dropped = readingList.splice(READING_LIST_MAX);
    dropped.forEach((e) => e.source.fileId && deleteStoredFile(e.source.fileId));
    try {
      localStorage.setItem(READING_LIST_KEY, JSON.stringify(readingList));
    } catch (err) {
      // Full eller blokkert lagring: dropp miniatyrene og prøv igjen
      readingList.forEach((e) => delete e.thumb);
      try {
        localStorage.setItem(READING_LIST_KEY, JSON.stringify(readingList));
      } catch (err2) {
        // Leselisten gjelder bare denne økten
      }
    }
  }

  /** Nøkkel som gjør at samme bok gjenkjennes uansett om den åpnes fra hylla, søket eller en lenke. */
  function readingKeyFor(source) {
    if (source.nbUrn) return `nb:${source.nbUrn.toUpperCase()}`;
    if (source.manifest) return `manifest:${source.manifest}`;
    if (source.pdf) return `pdf:${source.pdf}`;
    if (source.image) return `image:${source.image}`;
    if (source.fileId) return `file:${source.fileId}`;
    if (source.synthetic) return `synthetic:${source.synthetic}`;
    if (source.link) {
      const link = source.link.trim();
      const urn = link.match(/(URN:NBN:no-nb_digibok_[0-9]+)/i);
      if (urn && !link.includes("/services/image/resolver/")) return `nb:${urn[1].toUpperCase()}`;
      if (isPdfUrl(link)) return `pdf:${link}`;
      return `link:${link}`;
    }
    return null;
  }

  function findReadingEntry(key) {
    return readingList.find((e) => e.key === key) || null;
  }

  function upsertReadingEntry(key, fields) {
    let entry = findReadingEntry(key);
    if (!entry) {
      entry = { key };
      readingList.push(entry);
    }
    Object.assign(entry, fields);
    saveReadingList();
    renderReadingList();
    return entry;
  }

  function updateCurrentReadingEntry(fields) {
    const key = state.currentDoc?.key;
    if (!key || !findReadingEntry(key)) return;
    upsertReadingEntry(key, fields);
  }

  function removeReadingEntry(key) {
    const idx = readingList.findIndex((e) => e.key === key);
    if (idx < 0) return;
    const [entry] = readingList.splice(idx, 1);
    if (entry.source.fileId) deleteStoredFile(entry.source.fileId);
    saveReadingList();
    renderReadingList();
  }

  function applyStoredAppearance(values) {
    applyAppearanceValues(values);
    syncAppearanceControls();
    applyAppearanceVariables();
    try {
      localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(currentAppearance()));
    } catch (err) {
      // ingen lagring
    }
  }

  // --- Lokale filer i IndexedDB ---
  let fileDbPromise = null;

  function openFileDb() {
    if (!fileDbPromise) {
      fileDbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) {
          reject(new Error("IndexedDB mangler"));
          return;
        }
        const req = indexedDB.open("tilereflow", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("files");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      fileDbPromise.catch(() => {
        fileDbPromise = null;
      });
    }
    return fileDbPromise;
  }

  async function fileStoreRequest(mode, makeRequest) {
    const db = await openFileDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("files", mode);
      const req = makeRequest(tx.objectStore("files"));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  const storeFile = (id, file) =>
    fileStoreRequest("readwrite", (store) => store.put({ name: file.name, type: file.type, blob: file }, id));
  const getStoredFile = (id) => fileStoreRequest("readonly", (store) => store.get(id));
  function deleteStoredFile(id) {
    fileStoreRequest("readwrite", (store) => store.delete(id)).catch(() => {});
  }

  function isPdfFile(file) {
    return file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
  }

  /** Åpner en lokal fil (valgt, sluppet eller limt inn) og legger den i leselisten. */
  async function openLocalFile(file, { title = null } = {}) {
    // Samme fil valgt på nytt (navn og størrelse): gjenbruk oppføringen, så side og utseende huskes
    const existing = readingList.find(
      (e) => e.source.fileId && e.fileName === file.name && e.fileSize === file.size
    );
    const fileId =
      existing?.source.fileId || `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    let stored = false;
    if (file.size <= FILE_STORE_MAX_BYTES) {
      try {
        await storeFile(fileId, file);
        stored = true;
      } catch (err) {
        stored = false;
      }
    }
    const niceTitle =
      title || existing?.title || (file.name || "Dokument").replace(/\.(pdf|png|jpe?g|gif|webp|tiff?)$/i, "");
    openDocument(
      { fileId },
      { title: niceTitle, fileName: file.name, fileSize: file.size, fileStored: stored },
      { file }
    );
  }

  /**
   * Åpner et dokument fra en hvilken som helst kilde og husker det i leselisten.
   * source: { nbUrn } | { manifest } | { pdf } | { image } | { synthetic } | { link } | { fileId }
   */
  async function openDocument(source, meta = {}, { pageIndex = null, showReader = true, file = null } = {}) {
    const key = readingKeyFor(source);
    if (!key) return;
    if (state.search && state.search.key !== key) clearBookSearch();
    const existing = findReadingEntry(key);
    const now = Date.now();

    // Lagret fil som ikke finnes lenger (for stor eller slettet): be om filen på nytt
    if (source.fileId && !file && existing && existing.fileStored === false) {
      if (showReader) fileInput.click();
      return;
    }

    // Allerede åpen (f.eks. forhåndslastet i bakgrunnen): bare vis leseren
    if (state.currentDoc?.key === key && state.currentDoc.loaded && pageIndex === null && !file) {
      if (showReader) {
        upsertReadingEntry(key, { openedAt: now });
        openReaderScreen();
      }
      return;
    }

    let storedFile = null;
    if (source.fileId && !file) {
      storedFile = await getStoredFile(source.fileId).catch(() => null);
      if (!storedFile?.blob) {
        if (existing) upsertReadingEntry(key, { fileStored: false });
        if (showReader) fileInput.click();
        return;
      }
    }

    if (existing?.appearance) applyStoredAppearance(existing.appearance);
    const startPage = pageIndex ?? existing?.pageIndex ?? meta.startPage ?? null;
    let title = meta.title || existing?.title || "";
    if (!title && (source.link || source.pdf || source.manifest)) {
      // Foreløpig tittel til dokumentets egen tittel er hentet: filnavn eller vertsnavn
      try {
        const u = new URL(source.link || source.pdf || source.manifest);
        title = isPdfUrl(u.href) ? decodeURIComponent(u.pathname.split("/").pop()) : u.hostname;
      } catch (err) {
        title = "";
      }
    }
    state.currentDoc = {
      key,
      source,
      title,
      titleIsGuess: !meta.title && (existing ? existing.titleIsGuess : true),
      loaded: false,
    };

    // Forhåndslasting i bakgrunnen legger ikke noe nytt i leselisten
    if (showReader || existing) {
      const fields = {
        source,
        title: title || existing?.title || "Dokument",
        titleIsGuess: state.currentDoc.titleIsGuess,
        appearance: existing?.appearance || currentAppearance(),
      };
      if (showReader) fields.openedAt = now;
      else if (!existing.openedAt) fields.openedAt = now;
      for (const k of ["author", "cover", "glyph", "fileName", "fileSize", "fileStored"]) {
        if (meta[k] !== undefined && meta[k] !== null && meta[k] !== "") fields[k] = meta[k];
      }
      upsertReadingEntry(key, fields);
    }
    if (showReader) openReaderScreen();

    state.savedCropRatio = null;
    if (source.nbUrn) {
      handleIiifInput(source.nbUrn, startPage);
    } else if (source.link) {
      handleIiifInput(source.link, startPage);
    } else if (source.manifest) {
      loadIiifManifestUrl(source.manifest, startPage);
    } else if (source.pdf) {
      openPdfDocument({ url: source.pdf }, title || "PDF-dokument", startPage);
    } else if (source.fileId) {
      const blob = file || storedFile.blob;
      const name = file?.name || storedFile?.name || "";
      if (isPdfFile({ type: blob.type, name })) {
        blob
          .arrayBuffer()
          .then((data) => openPdfDocument({ data }, title || "PDF-dokument", startPage))
          .catch((err) => {
            statsBar.innerHTML = `<span class="stat-chip" style="color: var(--accent-warm)">Kunne ikke lese filen (${err?.message || err}).</span>`;
          });
      } else {
        state.iiifBook = null;
        renderIiifBookNavigator();
        loadExternalImageUrl(URL.createObjectURL(blob), false);
      }
    } else if (source.image) {
      state.iiifBook = null;
      renderIiifBookNavigator();
      loadExternalImageUrl(source.image, false);
    } else if (source.synthetic) {
      state.iiifBook = null;
      renderIiifBookNavigator();
      generateSyntheticScan(source.synthetic);
    }
  }

  function makePageThumbnail() {
    try {
      const w = sourceCanvas.width;
      const h = sourceCanvas.height;
      if (!w || !h) return null;
      const tw = 120;
      const th = Math.round((tw * h) / w);
      const c = document.createElement("canvas");
      c.width = tw;
      c.height = Math.min(th, 200);
      c.getContext("2d").drawImage(sourceCanvas, 0, 0, tw, th);
      return c.toDataURL("image/jpeg", 0.7);
    } catch (err) {
      return null; // f.eks. bilde uten CORS-tillatelse
    }
  }

  /** Kalles hver gang en side er analysert: husker side, sidetall, tittel og miniatyr. */
  function onDocumentPageRendered() {
    const doc = state.currentDoc;
    if (!doc) return;
    doc.loaded = true;
    let guessedAuthor = "";
    if (doc.titleIsGuess && state.iiifBook?.title) {
      // NB-titler har formen «Tittel — Forfatter — (år)»
      const [mainTitle, author] = state.iiifBook.title.split(" — ");
      doc.title = mainTitle || state.iiifBook.title;
      guessedAuthor = author && !/^\(/.test(author) ? author : "";
      doc.titleIsGuess = false;
    }
    updateZenPageLabel();
    const entry = findReadingEntry(doc.key);
    if (!entry) return;
    const fields = { title: doc.title || entry.title, titleIsGuess: doc.titleIsGuess };
    if (guessedAuthor && !entry.author) fields.author = guessedAuthor;
    if (state.iiifBook) {
      const shown = displayPageIndex();
      fields.pageIndex = shown;
      fields.pageCount = state.iiifBook.pages.length;
      fields.pageLabel = state.iiifBook.pages[shown]?.label || "";
    }
    if (!entry.cover && !entry.thumb) {
      const thumb = makePageThumbnail();
      if (thumb) fields.thumb = thumb;
    }
    upsertReadingEntry(doc.key, fields);
  }

  function readingProgressText(entry, { short = false } = {}) {
    if (!entry.pageCount) return "";
    const n = entry.pageIndex + 1;
    const plain = `Side ${n} av ${entry.pageCount}`;
    if (short || !entry.pageLabel || entry.pageLabel === `Side ${n}`) return plain;
    return `${entry.pageLabel} · ${n} av ${entry.pageCount}`;
  }

  function readingThumb(entry, className) {
    const box = document.createElement("span");
    box.className = className;
    const src = entry.cover || entry.thumb;
    if (src) {
      const img = document.createElement("img");
      img.src = src;
      img.alt = "";
      img.loading = "lazy";
      box.appendChild(img);
    } else {
      box.textContent = entry.glyph || (entry.source.fileId ? "📄" : "📖");
      box.classList.add("is-glyph");
    }
    return box;
  }

  function removeButton(entry) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "reading-remove-btn";
    btn.textContent = "✕";
    btn.setAttribute("aria-label", `Fjern «${entry.title}» fra leselisten`);
    btn.title = "Fjern fra leselisten";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeReadingEntry(entry.key);
    });
    return btn;
  }

  function needsFileAgain(entry) {
    return Boolean(entry.source.fileId && entry.fileStored === false);
  }

  function renderReadingList() {
    if (!readingListSection) return;
    readingListSection.hidden = readingList.length === 0;
    readingListCurrent.replaceChildren();
    readingListEl.replaceChildren();
    if (readingList.length === 0) return;

    const [current, ...rest] = readingList;

    // Det som ble lest sist: stort kort med fremdrift
    const wrap = document.createElement("div");
    wrap.className = "reading-current";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "reading-current-btn";
    btn.appendChild(readingThumb(current, "reading-current-thumb"));
    const body = document.createElement("span");
    body.className = "reading-current-body";
    const kicker = document.createElement("span");
    kicker.className = "reading-kicker";
    kicker.textContent = needsFileAgain(current) ? "Velg filen på nytt" : "Fortsett å lese";
    const h3 = document.createElement("strong");
    h3.className = "reading-current-title";
    h3.textContent = current.title || "Dokument";
    body.append(kicker, h3);
    if (current.author) {
      const author = document.createElement("span");
      author.className = "reading-author";
      author.textContent = current.author;
      body.appendChild(author);
    }
    const progress = readingProgressText(current);
    if (progress) {
      const meta = document.createElement("span");
      meta.className = "reading-meta";
      meta.textContent = progress;
      const bar = document.createElement("span");
      bar.className = "reading-progress";
      const fill = document.createElement("span");
      fill.style.inlineSize = `${Math.round(((current.pageIndex + 1) / current.pageCount) * 100)}%`;
      bar.appendChild(fill);
      body.append(meta, bar);
    }
    btn.appendChild(body);
    btn.addEventListener("click", () => openDocument(current.source));
    wrap.append(btn, removeButton(current));
    readingListCurrent.appendChild(wrap);

    // Resten: korte rader
    rest.forEach((entry) => {
      const li = document.createElement("li");
      li.className = "reading-item";
      const itemBtn = document.createElement("button");
      itemBtn.type = "button";
      itemBtn.className = "reading-item-btn";
      itemBtn.appendChild(readingThumb(entry, "reading-item-thumb"));
      const text = document.createElement("span");
      text.className = "reading-item-text";
      const title = document.createElement("strong");
      title.textContent = entry.title || "Dokument";
      const meta = document.createElement("span");
      meta.className = "reading-meta";
      meta.textContent = needsFileAgain(entry)
        ? "Velg filen på nytt"
        : [readingProgressText(entry, { short: true }), entry.author].filter(Boolean).join(" · ");
      text.append(title, meta);
      itemBtn.appendChild(text);
      itemBtn.addEventListener("click", () => openDocument(entry.source));
      li.append(itemBtn, removeButton(entry));
      readingListEl.appendChild(li);
    });
  }

  // --- Vinduene for søk og lenke ---
  function openDialog(dialog, focusEl) {
    if (!dialog) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    focusEl?.focus();
  }

  document.getElementById("open-search-dialog-btn")?.addEventListener("click", () =>
    openDialog(searchDialog, document.getElementById("nb-search-input"))
  );
  document.getElementById("open-link-dialog-btn")?.addEventListener("click", () =>
    openDialog(linkDialog, iiifUrlInput)
  );
  document.querySelectorAll("[data-close-dialog]").forEach((btn) =>
    btn.addEventListener("click", () => btn.closest("dialog")?.close())
  );
  [searchDialog, linkDialog, document.getElementById("share-dialog"), document.getElementById("import-dialog")].forEach((dialog) => {
    // Trykk utenfor vinduet lukker det
    dialog?.addEventListener("click", (e) => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) dialog.close();
    });
  });
  document.querySelectorAll(".link-example[data-url]").forEach((btn) =>
    btn.addEventListener("click", () => {
      iiifUrlInput.value = btn.dataset.url;
      iiifForm.requestSubmit();
    })
  );

  // --- Deling: leselisten som lenke eller fil, og lenke til én side ---
  //
  // Bare offentlige adresser deles (NB-URN, IIIF-manifest, PDF- og bildelenker), med tittel,
  // forfatter og side. Utseende deles ikke: mottakerens egne innstillinger gjelder. Lokale filer
  // og testsider tas ikke med. Listen ligger i URL-fragmentet (#list=…), som aldri sendes til
  // serveren. Format: { format: "tilereflow-list", version: 1, items: [{ source, title, author,
  // pageIndex }] } – samme `source` som i config.js.
  const SHARE_FORMAT = "tilereflow-list";
  const SHARE_MAX_ITEMS = READING_LIST_MAX;
  const SHARE_MAX_JSON_BYTES = 256 * 1024; // øvre grense for det som pakkes ut
  const shareDialog = document.getElementById("share-dialog");
  const importDialog = document.getElementById("import-dialog");
  const shareLinkInput = document.getElementById("share-link-input");
  const shareToast = document.getElementById("share-toast");
  let pendingImport = null;
  let shareToastTimer = null;

  function showShareToast(text) {
    if (!shareToast) return;
    shareToast.textContent = text;
    shareToast.hidden = false;
    clearTimeout(shareToastTimer);
    shareToastTimer = setTimeout(() => (shareToast.hidden = true), 3200);
  }

  function cleanText(value, max = 200) {
    if (typeof value !== "string") return "";
    return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
  }

  function cleanHttpUrl(value) {
    if (typeof value !== "string" || value.length > 2000) return null;
    try {
      const u = new URL(value.trim());
      return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
    } catch (err) {
      return null;
    }
  }

  /** Godtar bare kilder som kan åpnes av hvem som helst; alt annet gir null. */
  function sanitizeSharedSource(source) {
    if (!source || typeof source !== "object") return null;
    if (typeof source.nbUrn === "string") {
      const urn = source.nbUrn.trim();
      if (!/^URN:NBN:no-nb_[a-z0-9_-]{1,100}$/i.test(urn)) return null;
      return { nbUrn: "URN:NBN:no-nb_" + urn.slice(14).toLowerCase() }; // nøklene er lagret med store bokstaver
    }
    for (const kind of ["manifest", "pdf", "image", "link"]) {
      if (source[kind] !== undefined) {
        const url = cleanHttpUrl(source[kind]);
        return url ? { [kind]: url } : null;
      }
    }
    return null;
  }

  /** Delbar kilde for en oppføring, utledet fra nøkkelen (så NB-lenker blir rene URN-er). */
  function sourceFromKey(key) {
    const m = /^(nb|manifest|pdf|image|link):(.+)$/.exec(key || "");
    if (!m) return null;
    const kind = { nb: "nbUrn", manifest: "manifest", pdf: "pdf", image: "image", link: "link" }[m[1]];
    return sanitizeSharedSource({ [kind]: m[2] });
  }

  function sanitizeSharedItem(raw) {
    if (!raw || typeof raw !== "object") return null;
    const source = sanitizeSharedSource(raw.source);
    if (!source) return null;
    const pageIndex = Number.isInteger(raw.pageIndex) && raw.pageIndex >= 0 && raw.pageIndex < 100000 ? raw.pageIndex : null;
    return { source, title: cleanText(raw.title), author: cleanText(raw.author), pageIndex };
  }

  function buildSharePayload() {
    const items = [];
    let skipped = 0;
    for (const entry of readingList) {
      const source = sourceFromKey(entry.key);
      if (!source) {
        skipped += 1;
        continue;
      }
      const item = { source, title: entry.title || "" };
      if (entry.author) item.author = entry.author;
      if (Number.isInteger(entry.pageIndex)) item.pageIndex = entry.pageIndex;
      items.push(item);
    }
    return { payload: { format: SHARE_FORMAT, version: 1, items: items.slice(0, SHARE_MAX_ITEMS) }, skipped };
  }

  function bytesToBase64Url(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function base64UrlToBytes(text) {
    const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  }

  /** «z» + komprimert (deflate-raw) eller «j» + ren JSON, begge som base64url. */
  async function encodeSharePayload(payload) {
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    if (typeof CompressionStream === "function") {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
      return "z" + bytesToBase64Url(new Uint8Array(await new Response(stream).arrayBuffer()));
    }
    return "j" + bytesToBase64Url(bytes);
  }

  async function decodeSharePayload(text) {
    if (typeof text !== "string" || text.length > 200000) throw new Error("for lang");
    let bytes = base64UrlToBytes(text.slice(1));
    if (text[0] === "z") {
      const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > SHARE_MAX_JSON_BYTES) {
          reader.cancel();
          throw new Error("for stor");
        }
        chunks.push(value);
      }
      bytes = new Uint8Array(total);
      let offset = 0;
      chunks.forEach((c) => {
        bytes.set(c, offset);
        offset += c.length;
      });
    } else if (text[0] !== "j") {
      throw new Error("ukjent format");
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function itemsFromPayload(payload) {
    if (!payload || payload.format !== SHARE_FORMAT || !Array.isArray(payload.items)) return null;
    const seen = new Set();
    const items = [];
    for (const raw of payload.items.slice(0, SHARE_MAX_ITEMS)) {
      const item = sanitizeSharedItem(raw);
      if (!item) continue;
      const key = readingKeyFor(item.source);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      items.push({ ...item, key });
    }
    return items;
  }

  function appBaseUrl() {
    return `${location.origin}${location.pathname}`;
  }

  async function shareOrCopy(url, title) {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try {
        await navigator.share({ title, url });
        return "shared";
      } catch (err) {
        if (err?.name === "AbortError") return null;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      return "copied";
    } catch (err) {
      window.prompt("Kopier lenken:", url);
    }
    return null;
  }

  // Del leselisten
  async function openShareDialog() {
    const { payload, skipped } = buildSharePayload();
    const n = payload.items.length;
    const summary = document.getElementById("share-summary");
    const parts = [n === 1 ? "1 bok" : `${n} bøker`];
    if (skipped) parts.push(`${skipped} lokale ${skipped === 1 ? "fil eller testside er" : "filer eller testsider er"} ikke med`);
    summary.textContent = parts.join(" · ");
    shareLinkInput.value = n ? `${appBaseUrl()}#list=${await encodeSharePayload(payload)}` : "";
    document.getElementById("share-link-btn").disabled = n === 0;
    document.getElementById("share-save-file-btn").disabled = n === 0;
    openDialog(shareDialog);
  }

  document.getElementById("open-share-dialog-btn")?.addEventListener("click", openShareDialog);
  shareLinkInput?.addEventListener("focus", () => shareLinkInput.select());
  document.getElementById("share-link-btn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if ((await shareOrCopy(shareLinkInput.value, "Leseliste i Tilereflow")) === "copied") {
      btn.textContent = "Kopiert ✓";
      setTimeout(() => (btn.textContent = "Del lenke"), 2200);
    }
  });
  document.getElementById("share-save-file-btn")?.addEventListener("click", () => {
    const { payload } = buildSharePayload();
    payload.exportedAt = new Date().toISOString();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `tilereflow-leseliste-${payload.exportedAt.slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  document.getElementById("list-file-input")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) importListFile(file);
  });

  // Motta en liste: vis den først, legg til bare når leseren sier ja
  function showImportDialog(items) {
    if (!items) {
      showShareToast("Dette er ikke en leseliste fra Tilereflow");
      return;
    }
    if (items.length === 0) {
      showShareToast("Fant ingen bøker i den delte listen");
      return;
    }
    shareDialog?.close();
    const fresh = items.filter((it) => !findReadingEntry(it.key));
    const known = items.length - fresh.length;
    const parts = [items.length === 1 ? "1 bok" : `${items.length} bøker`];
    if (known) parts.push(`${known} har du fra før`);
    const overflow = readingList.length + fresh.length - READING_LIST_MAX;
    if (overflow > 0) parts.push(`de ${overflow} eldste i leselisten din faller ut`);
    document.getElementById("import-summary").textContent = parts.join(" · ");
    const ul = document.getElementById("import-list");
    ul.replaceChildren(
      ...items.map((it) => {
        const li = document.createElement("li");
        const strong = document.createElement("strong");
        strong.textContent = it.title || "Dokument";
        const span = document.createElement("span");
        span.textContent = [it.author, findReadingEntry(it.key) ? "har du fra før" : ""].filter(Boolean).join(" · ");
        li.append(strong, span);
        return li;
      })
    );
    const confirm = document.getElementById("import-confirm-btn");
    confirm.disabled = fresh.length === 0;
    pendingImport = fresh;
    openDialog(importDialog, confirm.disabled ? null : confirm);
  }

  document.getElementById("import-confirm-btn")?.addEventListener("click", () => {
    const items = pendingImport || [];
    pendingImport = null;
    importDialog?.close();
    // Den delte rekkefølgen beholdes, øverst i leselisten; side huskes, utseende settes ved første åpning
    const now = Date.now();
    items.forEach((it, i) => {
      if (findReadingEntry(it.key)) return;
      const entry = { key: it.key, source: it.source, title: it.title || "Dokument", titleIsGuess: !it.title, openedAt: now - i };
      if (it.author) entry.author = it.author;
      if (it.pageIndex !== null) entry.pageIndex = it.pageIndex;
      readingList.push(entry);
    });
    saveReadingList();
    renderReadingList();
    showShareToast(items.length === 1 ? "1 bok lagt til" : `${items.length} bøker lagt til`);
  });

  async function importListFile(file) {
    try {
      if (file.size > SHARE_MAX_JSON_BYTES) throw new Error("for stor");
      showImportDialog(itemsFromPayload(JSON.parse(await file.text())));
    } catch (err) {
      showShareToast("Filen er ikke en leseliste fra Tilereflow");
    }
  }

  function isJsonFile(file) {
    return file.type === "application/json" || /\.json$/i.test(file.name || "");
  }

  // Del én side fra leseren: #open=<nøkkel>&page=<sidenummer fra 1>
  document.getElementById("share-page-btn")?.addEventListener("click", () => {
    const doc = state.currentDoc;
    const source = doc ? sourceFromKey(doc.key) : null;
    if (!source) {
      showShareToast("Lokale filer kan ikke deles med lenke");
      return;
    }
    // Lesbar lenke: «:» og «/» trenger ikke kodes i fragmentet
    const key = source.nbUrn ? `nb:${source.nbUrn}` : readingKeyFor(source);
    let hash = `open=${encodeURIComponent(key).replace(/%3A/gi, ":").replace(/%2F/gi, "/")}`;
    if (state.iiifBook) hash += `&page=${state.iiifBook.currentIndex + 1}`;
    if (state.search?.key === doc.key && state.search.q) hash += `&q=${encodeURIComponent(state.search.q)}`;
    shareOrCopy(`${appBaseUrl()}#${hash}`, doc.title || "Tilereflow").then((how) => {
      if (how === "copied") showShareToast("Lenken til siden er kopiert");
    });
  });

  /**
   * Behandler en delingslenke (#list=… eller #open=…). Returnerer true hvis den gjaldt et
   * dokument som nå åpnes i leseren.
   */
  async function handleShareHash(hash) {
    const params = new URLSearchParams((hash || "").replace(/^#/, ""));
    if (params.has("list")) {
      try {
        showImportDialog(itemsFromPayload(await decodeSharePayload(params.get("list"))));
      } catch (err) {
        showShareToast("Lenken til leselisten er ødelagt eller ufullstendig");
      }
      return false;
    }
    if (params.has("add")) {
      await addSharedToReadingList(params.get("add"));
      return false;
    }
    if (params.has("open")) {
      const source = sourceFromKey(params.get("open"));
      if (!source) {
        showShareToast("Lenken kan ikke åpnes");
        return false;
      }
      const page = Number.parseInt(params.get("page") || "", 10);
      const pageIndex = Number.isInteger(page) && page > 0 ? page - 1 : null;
      const q = (params.get("q") || "").trim().slice(0, SEARCH_MAX_QUERY_LENGTH);
      if (q) requestBookSearch(readingKeyFor(source), q, pageIndex);
      await openDocument(source, {}, { pageIndex });
      // Allerede åpen bok (ingen ny manifestlasting): søk med det manifestet som er lastet
      if (q) maybeStartPendingSearch();
      return true;
    }
    return false;
  }

  /**
   * #add=<nøkkel>[,<nøkkel>…] (f.eks. #add=nb:URN:NBN:no-nb_digibok_…): legger bøkene i leselisten
   * uten å åpne dem, og viser biblioteket med en bekreftelse. Brukes av «Legg i leselisten» i
   * neo-dhlab, som åpner lenken i en ny fane (lagringen i en iframe er skilt fra Tilereflow selv).
   */
  async function addSharedToReadingList(value) {
    // Komma skiller nøkler bare der neste nøkkel begynner (adresser kan selv inneholde komma)
    const keys = String(value || "")
      .split(/,(?=(?:nb|manifest|pdf|image|link):)/)
      .map((k) => k.trim())
      .filter(Boolean)
      .slice(0, SHARE_MAX_ITEMS);
    const seen = new Set();
    const sources = [];
    for (const k of keys) {
      const source = sourceFromKey(k);
      const key = source && readingKeyFor(source);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      sources.push({ key, source });
    }
    openLibraryScreen();
    if (sources.length === 0) {
      showShareToast("Lenken kan ikke legges i leselisten");
      return;
    }

    const now = Date.now();
    const added = [];
    const existing = [];
    sources.forEach(({ key, source }, i) => {
      const entry = findReadingEntry(key);
      if (entry) {
        existing.push(entry);
        return;
      }
      // Øverst i leselisten, i lenkens rekkefølge; foreløpig tittel til metadata er hentet
      const fresh = { key, source, title: guessTitleFromSource(source), titleIsGuess: true, openedAt: now - i };
      readingList.push(fresh);
      added.push(fresh);
    });
    if (added.length) {
      saveReadingList();
      renderReadingList();
      // Tittel, forfatter og omslag før bekreftelsen (høyst noen sekunder)
      await Promise.all(
        added.map((entry) =>
          Promise.race([fetchSourceMeta(entry.source), new Promise((r) => setTimeout(() => r(null), 6000))])
            .then((meta) => {
              const current = findReadingEntry(entry.key);
              if (!meta || !current || !current.titleIsGuess) return;
              const fields = { title: meta.title, titleIsGuess: false };
              if (meta.author && !current.author) fields.author = meta.author;
              if (meta.cover && !current.cover) fields.cover = meta.cover;
              Object.assign(entry, fields);
              upsertReadingEntry(entry.key, fields);
            })
            .catch(() => {})
        )
      );
    }

    readingListSection?.scrollIntoView({ block: "start", behavior: "smooth" });
    const name = (e) => e.title || "Dokument";
    if (sources.length === 1) {
      showShareToast(added.length ? `Lagt til i leselisten: ${name(added[0])}` : `Står allerede i leselisten: ${name(existing[0])}`);
    } else {
      const parts = [];
      if (added.length) parts.push(added.length === 1 ? "1 bok lagt til i leselisten" : `${added.length} bøker lagt til i leselisten`);
      if (existing.length) parts.push(`${existing.length} sto der fra før`);
      showShareToast(parts.join(", "));
    }
  }

  /** Foreløpig tittel ut fra kilden: filnavn eller vertsnavn (NB: URN-en). */
  function guessTitleFromSource(source) {
    if (source.nbUrn) return source.nbUrn;
    try {
      const u = new URL(source.manifest || source.pdf || source.image || source.link);
      return isPdfUrl(u.href) ? decodeURIComponent(u.pathname.split("/").pop()) : u.hostname;
    } catch (err) {
      return "Dokument";
    }
  }

  /** Tittel, forfatter og omslag fra NBs katalog-API eller fra IIIF-manifestet, ellers null. */
  async function fetchSourceMeta(source) {
    if (source.nbUrn) {
      const resp = await fetch(`https://api.nb.no/catalog/v1/items?q=${encodeURIComponent(source.nbUrn)}&size=5`);
      if (!resp.ok) return null;
      const items = (await resp.json())?._embedded?.items || [];
      const urn = source.nbUrn.toLowerCase();
      const item = items.find((it) => it?.metadata?.identifiers?.urn?.toLowerCase() === urn);
      if (!item?.metadata?.title) return null;
      return {
        title: cleanText(item.metadata.title),
        author: cleanText((item.metadata.creators || []).join(", ")),
        cover: cleanHttpUrl(item._links?.thumbnail_medium?.href || "") || "",
      };
    }
    if (source.manifest) {
      const resp = await fetch(source.manifest);
      if (!resp.ok) return null;
      const title = cleanText(iiifLabelText((await resp.json())?.label));
      return title ? { title } : null;
    }
    return null;
  }

  /** Fjerner delingsfragmentet fra adresselinja, så det ikke behandles på nytt ved omlasting. */
  function clearShareHash() {
    if (/^#(list|open|add)=/.test(location.hash)) history.replaceState(null, "", appBaseUrl() + location.search);
  }

  function isOwnShareLink(text) {
    try {
      const u = new URL(text);
      return /^#(list|open|add)=/.test(u.hash) && u.origin === location.origin;
    } catch (err) {
      return false;
    }
  }

  window.addEventListener("hashchange", () => {
    if (!/^#(list|open|add)=/.test(location.hash)) return;
    handleShareHash(location.hash).finally(clearShareHash);
  });

  function createLibraryCard(item) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "book-card";
    const cover = document.createElement("div");
    cover.className = item.cover ? "book-cover" : "book-cover synthetic-cover";
    if (item.cover) {
      const img = document.createElement("img");
      img.src = item.cover;
      img.alt = "";
      img.loading = "lazy";
      cover.appendChild(img);
    } else {
      const glyph = document.createElement("span");
      glyph.className = "cover-glyph";
      glyph.textContent = item.glyph || "📖";
      cover.appendChild(glyph);
    }
    if (item.tag) {
      const tag = document.createElement("span");
      tag.className = "book-tag";
      tag.textContent = item.tag;
      cover.appendChild(tag);
    }
    const body = document.createElement("div");
    body.className = "book-card-body";
    const h3 = document.createElement("h3");
    h3.textContent = item.title || "Uten tittel";
    body.appendChild(h3);
    if (item.author) {
      const author = document.createElement("p");
      author.className = "book-author";
      author.textContent = item.author;
      body.appendChild(author);
    }
    if (item.note) {
      const note = document.createElement("span");
      note.className = "book-meta-note";
      note.textContent = item.note;
      body.appendChild(note);
    }
    btn.append(cover, body);
    btn.addEventListener("click", () => openLibraryItem(item));
    return btn;
  }

  function renderLibraryShelves() {
    const host = document.getElementById("library-shelves");
    if (!host) return;
    host.innerHTML = "";
    (APP_CONFIG.shelves || []).forEach((shelf, shelfIdx) => {
      if (shelf.hidden) {
        (shelf.items || []).forEach((item) => item.id && libraryItemsById.set(item.id, item));
        return;
      }
      const section = document.createElement("section");
      section.className = "library-section";
      const headingId = `shelf-heading-${shelfIdx}`;
      section.setAttribute("aria-labelledby", headingId);
      const header = document.createElement("div");
      header.className = "section-header-row";
      const headWrap = document.createElement("div");
      const h2 = document.createElement("h2");
      h2.id = headingId;
      h2.textContent = shelf.title || "Bøker";
      headWrap.appendChild(h2);
      if (shelf.hint) {
        const hint = document.createElement("p");
        hint.className = "panel-hint";
        hint.textContent = shelf.hint;
        headWrap.appendChild(hint);
      }
      header.appendChild(headWrap);
      const grid = document.createElement("div");
      grid.className = "book-grid";
      (shelf.items || []).forEach((item) => {
        if (item.id) libraryItemsById.set(item.id, item);
        grid.appendChild(createLibraryCard(item));
      });
      section.append(header, grid);
      host.appendChild(section);
    });
  }

  function applyAppConfigTexts() {
    const appTitle = APP_CONFIG.app?.title;
    const appSubtitle = APP_CONFIG.app?.subtitle;
    if (appTitle) {
      const el = document.getElementById("app-title");
      if (el) el.textContent = appTitle;
      document.title = `${appTitle} — Bibliotek & leseflate uten OCR`;
    }
    if (appSubtitle) {
      const el = document.getElementById("app-subtitle");
      if (el) el.textContent = appSubtitle;
    }
    const searchBtn = document.getElementById("open-search-dialog-btn");
    if (searchBtn && APP_CONFIG.nbSearch === false) searchBtn.hidden = true;
  }

  applyAppConfigTexts();
  renderLibraryShelves();

  // Søk direkte i Nasjonalbibliotekets åpne Public Domain-bøker
  if (nbSearchForm && nbSearchInput && nbSearchResults) {
    nbSearchForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const q = nbSearchInput.value.trim();
      if (!q) return;

      nbSearchResults.removeAttribute("hidden");
      const showSearchMessage = (text) => {
        const p = document.createElement("p");
        p.className = "panel-hint";
        p.textContent = text;
        nbSearchResults.replaceChildren(p);
      };
      showSearchMessage(`Søker etter «${q}» …`);

      try {
        const url = `https://api.nb.no/catalog/v1/items?q=${encodeURIComponent(
          q
        )}&filter=${NB_OPEN_CONTENT_FILTER}&filter=mediatype:b%C3%B8ker&size=12`;
        const resp = await fetch(url);
        const data = await resp.json();
        // Bare bøker som kan vises utenfor NB sine lokaler (fritt eller Bokhylla med norsk IP)
        const items = (data?._embedded?.items || []).filter(
          (it) => it?.accessInfo?.accessAllowedFrom !== "NB"
        );

        if (items.length === 0) {
          showSearchMessage(`Fant ingen frie bøker eller Bokhylla-bøker for «${q}».`);
          return;
        }

        nbSearchResults.innerHTML = "";
        items.forEach((it) => {
          const m = it.metadata || {};
          const urn = m.identifiers?.urn;
          if (!urn) return;
          const title = m.title || "Uten tittel";
          const author = (m.creators || []).join(", ") || "Ukjent forfatter";
          const year = m.originInfo?.issued || "";
          const pages = m.pageCount ? `${m.pageCount} s.` : "";
          const thumb =
            it._links?.thumbnail_large?.href ||
            `https://www.nb.no/services/image/resolver/${urn}_C1/full/0,220/0/native.jpg`;

          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "book-card";
          btn.dataset.urn = urn;
          btn.dataset.page = "7";
          btn.innerHTML = `
            <div class="book-cover">
              <img src="${thumb}" alt="" loading="lazy" />
              <span class="book-tag">IIIF ${year ? "• " + year : ""}</span>
            </div>
            <div class="book-card-body">
              <h3></h3>
              <p class="book-author"></p>
              <span class="book-meta-note"></span>
            </div>
          `;
          const accessFrom = it.accessInfo?.accessAllowedFrom;
          btn.querySelector(".book-tag").textContent = [
            accessFrom === "NORWAY" ? "Bokhylla" : "Fri",
            year,
          ]
            .filter(Boolean)
            .join(" • ");
          btn.title =
            accessFrom === "NORWAY"
              ? "Bokhylla: kan leses fra norske IP-adresser"
              : "Fritt tilgjengelig";
          btn.querySelector("h3").textContent = title;
          btn.querySelector(".book-author").textContent = author;
          btn.querySelector(".book-meta-note").textContent = [year, pages]
            .filter(Boolean)
            .join(" • ");
          btn.addEventListener("click", () => {
            searchDialog?.close();
            openDocument({ nbUrn: urn }, { title, author: (m.creators || []).join(", "), cover: thumb });
          });
          nbSearchResults.appendChild(btn);
        });
      } catch (err) {
        showSearchMessage(`Feil ved søk mot NB.no: ${err.message}`);
      }
    });
  }

  function updateZenPageLabel() {
    if (state.search) renderSearchBar();
    if (state.iiifBook) {
      const shown = displayPageIndex();
      const page = state.iiifBook.pages[shown];
      const total = state.iiifBook.pages.length;
      const idx = shown + 1;
      const pct = Math.round((idx / Math.max(1, total)) * 100);
      if (zenPageIndicator) {
        zenPageIndicator.textContent = `${state.iiifBook.title} • ${page ? page.label : ""}`;
      }
      if (bookTitleLabel) {
        bookTitleLabel.textContent = state.iiifBook.title;
      }
      if (bookProgressLabel) {
        bookProgressLabel.textContent = `${page ? page.label : ""} • ${idx} / ${total} (${pct}%)`;
      }
    } else {
      if (zenPageIndicator) {
        zenPageIndicator.textContent = APP_CONFIG.app?.title || "Tilereflow";
      }
      if (bookTitleLabel) {
        bookTitleLabel.textContent = state.currentDoc?.title || APP_CONFIG.app?.title || "Tilereflow";
      }
      if (bookProgressLabel) {
        bookProgressLabel.textContent = `${state.detectedWords.length} ord • Trykk på siden for meny`;
      }
    }
  }

  function canTurnBookPage(delta) {
    if (!state.iiifBook) return false;
    const nextIdx = displayPageIndex() + delta;
    return nextIdx >= 0 && nextIdx < state.iiifBook.pages.length;
  }

  function turnBookPage(delta, { fromPull = false } = {}) {
    if (!canTurnBookPage(delta)) return false;
    state.iiifBook.currentIndex = displayPageIndex() + delta;
    state.scrollToEndOnNextPage = fromPull && delta < 0;
    loadCurrentIiifBookPage();
    updateZenPageLabel();
    flashPageIndicator();
    return true;
  }

  // -------------------------------------------------------------------------
  // Dra forbi slutten for å bla (berøring, styreflate og musehjul)
  //
  // Boksiden er den aktive enheten. Inne i siden rulles det fritt; rullingen stopper ved
  // slutten (eller toppen), og først et NYTT drag videre forbi kanten blar om. Treghet
  // (momentum) fra en rulling som startet midt på siden blar aldri om.
  // -------------------------------------------------------------------------
  const pageIndicator = document.createElement("div");
  pageIndicator.className = "page-pull-indicator";
  pageIndicator.setAttribute("aria-hidden", "true");
  pageIndicator.innerHTML = '<span class="page-pull-text"></span><span class="page-pull-bar"><span></span></span>';
  readerView?.appendChild(pageIndicator);
  const pageIndicatorText = pageIndicator.querySelector(".page-pull-text");
  const pageIndicatorBar = pageIndicator.querySelector(".page-pull-bar > span");
  // Sidetall annonseres for skjermlesere etter sideskift
  const pageAnnouncer = document.createElement("div");
  pageAnnouncer.className = "visually-hidden";
  pageAnnouncer.setAttribute("aria-live", "polite");
  readerView?.appendChild(pageAnnouncer);

  // -------------------------------------------------------------------------
  // Kontinuerlig rulling (Aa → Flere valg → Bla: Kontinuerlig)
  //
  // Bare én side er analysert om gangen (sourceCanvas og state gjelder den «levende» siden).
  // Når neste side er analysert, fryses de forrige: ordbrikkene deres er ferdig tegnet og blir
  // liggende over (eller under) med et sideskille. Frosne sider tegnes ikke om, og sider langt
  // unna fjernes, så minnebruken holder seg til noen få sider (Safari på iPhone).
  // -------------------------------------------------------------------------
  const CONTINUOUS_STORAGE_KEY = "tilereflow_scroll_mode";
  const CONTINUOUS_MIN_PAGES = 3; // så mange sider beholdes alltid

  function continuousActive() {
    return Boolean(state.continuousScroll && state.iiifBook && state.iiifBook.pages.length > 1);
  }

  /** Siden leseren ser på: i kontinuerlig modus kan det være en annen enn den som er analysert. */
  function displayPageIndex() {
    const book = state.iiifBook;
    if (!book) return 0;
    if (continuousActive() && Number.isInteger(state.visiblePage) && state.visiblePage < book.pages.length) {
      return state.visiblePage;
    }
    return book.currentIndex;
  }

  function continuousDividers() {
    return Array.from(liquidReader.querySelectorAll(":scope > .liquid-page-divider"));
  }

  /** Avstand fra toppen av rullen til elementet (uavhengig av offsetParent). */
  function readerOffsetOf(el) {
    return el.getBoundingClientRect().top - liquidReader.getBoundingClientRect().top + liquidReader.scrollTop;
  }

  function computeVisiblePage() {
    const dividers = continuousDividers();
    if (dividers.length === 0) return null;
    const probe = liquidReader.scrollTop + liquidReader.clientHeight * 0.35;
    let page = Number(dividers[0].dataset.page);
    for (const d of dividers) {
      if (readerOffsetOf(d) <= probe) page = Number(d.dataset.page);
      else break;
    }
    return page;
  }

  /** Holder siden leseren ser på i ro mens sider legges til eller fjernes over den. */
  function withScrollAnchor(fn) {
    const v = computeVisiblePage();
    const anchor =
      continuousDividers().find((d) => Number(d.dataset.page) === v) || continuousDividers()[0];
    const before = anchor ? anchor.getBoundingClientRect().top : 0;
    fn();
    if (anchor && anchor.isConnected) {
      liquidReader.scrollTop += anchor.getBoundingClientRect().top - before;
    }
    // Justeringen er ikke en rulling fra leseren (ellers snus retningen og feil side lastes)
    state.lastScrollTop = liquidReader.scrollTop;
  }

  function removeContinuousPage(page) {
    liquidReader.querySelectorAll(`:scope > [data-page="${page}"]`).forEach((node) => {
      node.querySelectorAll("canvas").forEach((c) => {
        c.width = 0;
        c.height = 0;
      });
      node.remove();
    });
  }

  /**
   * Fjerner sider som ligger langt utenfor skjermen (mer enn to skjermhøyder over eller tre
   * under). Målt i piksler, ikke i sider, så korte sider (titler, blanke) ikke ryddes bort
   * like etter at de er lastet. Grensene ligger utenfor der nye sider lastes, så det ikke
   * blir en runddans av lasting og rydding.
   */
  function trimContinuousPages() {
    const dividers = continuousDividers();
    if (dividers.length <= CONTINUOUS_MIN_PAGES) return;
    const ch = liquidReader.clientHeight;
    const viewTop = liquidReader.scrollTop;
    const v = computeVisiblePage();
    const far = [];
    dividers.forEach((d, i) => {
      const page = Number(d.dataset.page);
      if (page === v) return;
      const top = readerOffsetOf(d);
      const bottom = i + 1 < dividers.length ? readerOffsetOf(dividers[i + 1]) : liquidReader.scrollHeight;
      if (bottom < viewTop - ch * 2 || top > viewTop + ch * 4) far.push(page);
    });
    if (far.length === 0) return;
    withScrollAnchor(() => far.forEach(removeContinuousPage));
  }

  /** Vanlig bladning: neste opptegning erstatter alt i leseren. */
  function resetContinuousChain() {
    state.liveRenderKey = null;
    state.visiblePage = null;
    state.scrollDir = undefined; // ny rull: last neste side først
    state.lastScrollTop = 0;
    state.continuousLoading = false;
    clearTimeout(state.continuousGuardTimer);
  }

  function liveRenderKey() {
    return `${state.currentDoc?.key || ""}|${state.iiifBook ? state.iiifBook.currentIndex : -1}`;
  }

  /**
   * Kalles først i renderLiquidWords. Avgjør om den nye opptegningen skal legges under/over
   * sidene som alt står i leseren, eller erstatte dem.
   */
  function beginContinuousRender() {
    const cont = continuousActive();
    const where = cont ? state.continuousAppend : null;
    state.continuousAppend = null;
    state.continuousLoading = false;
    clearTimeout(state.continuousGuardTimer);
    const page = state.iiifBook ? state.iiifBook.currentIndex : -1;
    const key = liveRenderKey();
    let resume = null;
    if (where) {
      // Siden kan alt finnes (dobbel innlasting): ta den bort før den legges inn på nytt
      removeContinuousPage(page);
      liquidReader
        .querySelectorAll(":scope > :not(.frozen-page)")
        .forEach((node) => node.classList.add("frozen-page"));
    } else {
      if (cont && key === state.liveRenderKey && liquidReader.querySelector(":scope > .frozen-page")) {
        // Ny opptegning av samme side etter en innstilling: husk hvor leseren er
        const v = computeVisiblePage();
        const d = continuousDividers().find((x) => Number(x.dataset.page) === v);
        if (v !== null && d) resume = { page: v, offset: liquidReader.scrollTop - readerOffsetOf(d) };
      }
      releaseWordCanvases();
      liquidReader.innerHTML = "";
    }
    state.liveRenderKey = cont ? key : null;
    return { cont, where, page, resume };
  }

  /** Setter inn den ferdige siden (med sideskille i kontinuerlig modus) og justerer rulleposisjonen. */
  function finishContinuousRender(fragment, place) {
    const { cont, where, page, resume } = place;
    liquidReader.classList.toggle("continuous-pages", cont);
    if (!cont) {
      liquidReader.appendChild(fragment);
      evaluateSmartLineFlow();
      return;
    }
    const divider = document.createElement("div");
    divider.className = "liquid-page-divider";
    const label = state.iiifBook.pages[page]?.label || `Side ${page + 1}`;
    divider.textContent = label;
    divider.setAttribute("role", "separator");
    divider.setAttribute("aria-label", `${label} (${page + 1} av ${state.iiifBook.pages.length})`);
    fragment.prepend(divider);
    for (const node of fragment.children) node.dataset.page = String(page);

    if (where) {
      withScrollAnchor(() => {
        if (where === "before") liquidReader.prepend(fragment);
        else liquidReader.appendChild(fragment);
        evaluateSmartLineFlow();
      });
      state.keepScrollOnRender = true;
    } else {
      liquidReader.appendChild(fragment);
      evaluateSmartLineFlow();
      state.visiblePage = page;
      if (Number.isFinite(state.continuousResumeOffset)) {
        liquidReader.scrollTop = Math.max(0, state.continuousResumeOffset);
        state.keepScrollOnRender = true;
      }
      state.continuousResumeOffset = null;
      if (resume) {
        if (resume.page === page) {
          liquidReader.scrollTop = Math.max(0, resume.offset);
        } else {
          // Leseren så på en frossen side: analyser den på nytt med de nye innstillingene
          const target = resume.page;
          setTimeout(() => {
            if (!state.iiifBook) return;
            state.continuousResumeOffset = resume.offset;
            state.iiifBook.currentIndex = target;
            loadCurrentIiifBookPage();
          }, 0);
        }
      }
    }
    setTimeout(() => {
      trimContinuousPages();
      scheduleContinuousCheck(400);
    }, 0);
  }

  function loadContinuousPage(idx, where) {
    if (!state.iiifBook || idx < 0 || idx >= state.iiifBook.pages.length) return;
    state.continuousLoading = true;
    state.continuousAppend = where;
    // Mislykket henting skal ikke låse rullen
    clearTimeout(state.continuousGuardTimer);
    state.continuousGuardTimer = setTimeout(() => {
      state.continuousLoading = false;
      state.continuousAppend = null;
    }, 20000);
    state.iiifBook.currentIndex = idx;
    loadCurrentIiifBookPage();
  }

  /** Laster neste (eller forrige) side når leseren nærmer seg slutten (eller toppen) av rullen. */
  function maybeLoadContinuousNeighbour() {
    if (!continuousActive() || state.continuousLoading) return;
    if (document.body.dataset.appScreen !== "reader") return;
    trimContinuousPages();
    const pages = continuousDividers().map((d) => Number(d.dataset.page));
    if (pages.length === 0) return;
    const min = Math.min(...pages);
    const max = Math.max(...pages);
    const ch = liquidReader.clientHeight;
    const st = liquidReader.scrollTop;
    const remaining = liquidReader.scrollHeight - st - ch;
    const dir = state.scrollDir ?? 1; // før første rulling: last neste side
    if (remaining < ch * 2 && dir >= 0 && max + 1 < state.iiifBook.pages.length) {
      loadContinuousPage(max + 1, "after");
    } else if (st < ch * 0.75 && dir < 0 && min > 0) {
      loadContinuousPage(min - 1, "before");
    }
  }

  function continuousPullBack() {
    state.scrollDir = -1;
    maybeLoadContinuousNeighbour();
  }

  function scheduleContinuousCheck(delay) {
    clearTimeout(state.continuousCheckTimer);
    state.continuousCheckTimer = setTimeout(maybeLoadContinuousNeighbour, delay);
  }

  function onContinuousScroll() {
    if (!continuousActive()) return;
    const st = liquidReader.scrollTop;
    if (st !== state.lastScrollTop) state.scrollDir = st > (state.lastScrollTop ?? 0) ? 1 : -1;
    state.lastScrollTop = st;
    const v = computeVisiblePage();
    if (v !== null && v !== state.visiblePage) {
      state.visiblePage = v;
      const book = state.iiifBook;
      updateZenPageLabel();
      if (pageSelect) pageSelect.value = String(v);
      const label = book.pages[v]?.label || "";
      pageAnnouncer.textContent = label ? `${label} · ${v + 1} / ${book.pages.length}` : `Side ${v + 1}`;
      updateCurrentReadingEntry({ pageIndex: v, pageLabel: label });
    }
    // Analysen av en ny side tar litt tid: vent til rullingen stopper, med mindre slutten er nær
    const remaining = liquidReader.scrollHeight - st - liquidReader.clientHeight;
    const nearEdge =
      (state.scrollDir >= 0 && remaining < liquidReader.clientHeight * 0.3) ||
      (state.scrollDir < 0 && st < liquidReader.clientHeight * 0.3);
    if (nearEdge) maybeLoadContinuousNeighbour();
    else scheduleContinuousCheck(220);
  }

  liquidReader.addEventListener(
    "scroll",
    // Rullehendelser kommer høyst én gang per bilde; arbeidet er noen få getBoundingClientRect
    onContinuousScroll,
    { passive: true }
  );

  const scrollModeButtons = document.querySelectorAll("[data-scroll-mode]");
  function syncScrollModeButtons() {
    scrollModeButtons.forEach((b) => {
      const on = (b.dataset.scrollMode === "continuous") === Boolean(state.continuousScroll);
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function setScrollMode(continuous) {
    if (Boolean(state.continuousScroll) === continuous) return;
    const shown = displayPageIndex();
    state.continuousScroll = continuous;
    try {
      localStorage.setItem(CONTINUOUS_STORAGE_KEY, continuous ? "continuous" : "pages");
    } catch (err) {
      // Blokkert lagring: valget gjelder bare denne økten
    }
    syncScrollModeButtons();
    if (state.iiifBook) {
      // Tegn siden leseren ser på, på nytt i den nye modusen
      state.iiifBook.currentIndex = shown;
      loadCurrentIiifBookPage();
    }
  }

  // Leserens eget valg går foran; ellers config.js (standard: kontinuerlig)
  const defaultContinuous = APP_CONFIG.scrollMode !== "pages";
  try {
    const saved = localStorage.getItem(CONTINUOUS_STORAGE_KEY);
    state.continuousScroll = saved ? saved === "continuous" : defaultContinuous;
  } catch (err) {
    state.continuousScroll = defaultContinuous;
  }
  syncScrollModeButtons();
  scrollModeButtons.forEach((btn) =>
    btn.addEventListener("click", () => setScrollMode(btn.dataset.scrollMode === "continuous"))
  );

  let pageIndicatorTimer = null;

  const PULL_THRESHOLD_TOUCH = 110; // px fingeren må dra forbi kanten
  const PULL_THRESHOLD_WHEEL = 160; // akkumulert deltaY for styreflate/hjul (ca. to hakk på et musehjul)
  const WHEEL_GESTURE_GAP_MS = 260; // pause som skiller to rullebevegelser
  // Et musehjul sender ett hakk om gangen med pauser imellom; hakk forbi kanten innen denne
  // tiden legges sammen (ellers startet hvert hakk på null, og man måtte snurre fort og mye)
  const WHEEL_NOTCH_KEEP_MS = 900;

  function isScrolledToEnd(dir) {
    if (dir > 0) {
      return liquidReader.scrollTop + liquidReader.clientHeight >= liquidReader.scrollHeight - 3;
    }
    return liquidReader.scrollTop <= 3;
  }

  function showPull(dir, progress, verb) {
    if (pageIndicatorTimer) {
      clearTimeout(pageIndicatorTimer);
      pageIndicatorTimer = null;
    }
    const p = Math.max(0, Math.min(1, progress));
    const ready = p >= 1;
    const target = dir > 0 ? "neste side" : "forrige side";
    pageIndicatorText.textContent = ready ? `Slipp for ${target}` : `${verb} videre for ${target}`;
    pageIndicatorBar.style.transform = `scaleX(${p.toFixed(3)})`;
    pageIndicator.classList.toggle("at-top", dir < 0);
    pageIndicator.classList.toggle("is-ready", ready);
    pageIndicator.classList.add("is-visible");
    // Liten gummistrikk-effekt på boksiden (ikke ved redusert bevegelse)
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const shift = -dir * Math.min(36, p * 36);
    liquidReader.style.transition = "none";
    liquidReader.style.transform = `translateY(${shift.toFixed(1)}px)`;
  }

  function releasePull() {
    liquidReader.style.transition = "transform 0.22s ease";
    liquidReader.style.transform = "";
    pageIndicator.classList.remove("is-visible", "is-ready");
  }

  function flashPageIndicator() {
    if (!state.iiifBook) return;
    releasePull();
    const idx = displayPageIndex();
    const total = state.iiifBook.pages.length;
    const label = state.iiifBook.pages[idx]?.label;
    const text = label ? `${label} · ${idx + 1} / ${total}` : `Side ${idx + 1} av ${total}`;
    pageIndicatorText.textContent = text;
    pageAnnouncer.textContent = text;
    pageIndicatorBar.style.transform = "scaleX(0)";
    pageIndicator.classList.remove("at-top", "is-ready");
    pageIndicator.classList.add("is-visible", "is-flash");
    if (pageIndicatorTimer) clearTimeout(pageIndicatorTimer);
    pageIndicatorTimer = setTimeout(() => {
      pageIndicator.classList.remove("is-visible", "is-flash");
      pageIndicatorTimer = null;
    }, 1300);
  }

  // Berøring: bruker touch-hendelser fordi pointer-hendelser avbrytes når nettleseren ruller
  const touchPull = { active: false, dir: 0, startX: 0, startY: 0, amount: 0, atTop: false, atBottom: false };

  liquidReader.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) {
        touchPull.active = false;
        return;
      }
      const t = e.touches[0];
      touchPull.active = true;
      touchPull.dir = 0;
      touchPull.amount = 0;
      touchPull.startX = t.clientX;
      touchPull.startY = t.clientY;
      touchPull.atTop = isScrolledToEnd(-1);
      touchPull.atBottom = isScrolledToEnd(1);
    },
    { passive: true }
  );

  liquidReader.addEventListener(
    "touchmove",
    (e) => {
      if (!touchPull.active || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - touchPull.startX;
      const dy = t.clientY - touchPull.startY;
      if (Math.abs(dy) < Math.abs(dx) * 1.2) return;
      if (continuousActive()) {
        // Neste side ligger alt under; dra ned øverst i rullen henter forrige side
        if (dy > 24 && touchPull.atTop) continuousPullBack();
        return;
      }
      let dir = 0;
      if (dy < 0 && touchPull.atBottom) dir = 1;
      else if (dy > 0 && touchPull.atTop) dir = -1;
      if (!dir || !canTurnBookPage(dir)) {
        if (touchPull.dir) releasePull();
        touchPull.dir = 0;
        return;
      }
      touchPull.dir = dir;
      touchPull.amount = Math.abs(dy);
      showPull(dir, touchPull.amount / PULL_THRESHOLD_TOUCH, "Dra");
    },
    { passive: true }
  );

  function endTouchPull() {
    if (!touchPull.active) return;
    touchPull.active = false;
    if (touchPull.dir && touchPull.amount >= PULL_THRESHOLD_TOUCH) {
      turnBookPage(touchPull.dir, { fromPull: true });
    } else if (touchPull.dir) {
      releasePull();
    }
    touchPull.dir = 0;
  }
  liquidReader.addEventListener("touchend", endTouchPull, { passive: true });
  liquidReader.addEventListener("touchcancel", () => {
    touchPull.active = false;
    touchPull.dir = 0;
    releasePull();
  }, { passive: true });

  // Styreflate og musehjul
  const wheelPull = { lastTime: 0, startedAtTop: false, startedAtBottom: false, pullY: 0, pullDir: 0, pullTime: 0, sumX: 0, sumY: 0, swallow: false, idleTimer: null };

  liquidReader.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey) return; // knipezoom på styreflate
      if (continuousActive()) {
        // Vanlig rulling; neste side lastes inn under. Rulling oppover helt øverst henter forrige side.
        if (e.deltaY < 0 && isScrolledToEnd(-1)) continuousPullBack();
        return;
      }
      const now = performance.now();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? liquidReader.clientHeight : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      const newGesture = now - wheelPull.lastTime > WHEEL_GESTURE_GAP_MS;
      wheelPull.lastTime = now;

      if (newGesture) {
        wheelPull.swallow = false;
        // Fortsettelse av et drag forbi kanten (neste hakk på musehjulet): behold fremdriften
        const sameDir = Math.sign(dy) === wheelPull.pullDir;
        if (!(sameDir && now - wheelPull.pullTime < WHEEL_NOTCH_KEEP_MS)) {
          wheelPull.pullY = 0;
          wheelPull.pullDir = 0;
        }
        wheelPull.sumX = 0;
        wheelPull.sumY = 0;
        wheelPull.startedAtTop = isScrolledToEnd(-1);
        wheelPull.startedAtBottom = isScrolledToEnd(1);
      }
      // Etter et sideskift: svelg resten av bevegelsen (treghet) til det kommer en pause
      if (wheelPull.swallow) return;

      if (wheelPull.idleTimer) clearTimeout(wheelPull.idleTimer);
      wheelPull.idleTimer = setTimeout(() => {
        wheelPull.pullY = 0;
        wheelPull.pullDir = 0;
        releasePull();
      }, WHEEL_GESTURE_GAP_MS + 40);

      // Sideveis sveip med to fingre på styreflaten
      wheelPull.sumX += dx;
      wheelPull.sumY += dy;
      if (Math.abs(wheelPull.sumX) > 160 && Math.abs(wheelPull.sumX) > Math.abs(wheelPull.sumY) * 1.5) {
        const dir = wheelPull.sumX > 0 ? 1 : -1;
        wheelPull.swallow = true;
        turnBookPage(dir);
        return;
      }

      let dir = 0;
      if (dy > 0 && wheelPull.startedAtBottom) dir = 1;
      else if (dy < 0 && wheelPull.startedAtTop) dir = -1;
      if (!dir || !canTurnBookPage(dir)) return;
      wheelPull.pullY += Math.abs(dy);
      wheelPull.pullDir = dir;
      wheelPull.pullTime = now;
      if (wheelPull.pullY >= PULL_THRESHOLD_WHEEL) {
        wheelPull.swallow = true;
        wheelPull.pullY = 0;
        wheelPull.pullDir = 0;
        turnBookPage(dir, { fromPull: true });
        return;
      }
      showPull(dir, wheelPull.pullY / PULL_THRESHOLD_WHEEL, "Rull");
      // Vent på neste hakk før fremdriften nullstilles
      clearTimeout(wheelPull.idleTimer);
      wheelPull.idleTimer = setTimeout(() => {
        wheelPull.pullY = 0;
        wheelPull.pullDir = 0;
        releasePull();
      }, WHEEL_NOTCH_KEEP_MS);
    },
    { passive: true }
  );

  // Sveip venstre/høyre og trykk for tidsstyrte piller
  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartTime = 0;
  let wasAtTopOnTouchStart = false;
  let wasAtBottomOnTouchStart = false;

  liquidReader.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    touchStartX = e.clientX;
    touchStartY = e.clientY;
    touchStartTime = performance.now();
    wasAtTopOnTouchStart = liquidReader.scrollTop <= 6;
    wasAtBottomOnTouchStart =
      liquidReader.scrollTop + liquidReader.clientHeight >=
      liquidReader.scrollHeight - 8;
  });

  liquidReader.addEventListener("pointerup", (e) => {
    const dx = e.clientX - touchStartX;
    const dy = e.clientY - touchStartY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const dt = performance.now() - touchStartTime;

    // 1. Horisontalt sveip (venstre = neste side, høyre = forrige side)
    if (absX >= 58 && absX > absY * 1.35 && dt < 850) {
      if (dx < 0) {
        turnBookPage(1);
      } else {
        turnBookPage(-1);
      }
      return;
    }

    // 2. Vertikal bladning (dra forbi slutten) håndteres av touch- og wheel-lytterne over

    // 3. Kort trykk på boksiden:
    // - Hvis Aa-skuffen er åpen og brukeren trykker på selve boksiden (utenom ord når LAB er åpen), lukk skuffen og pillene!
    // - Trykk i venstre ytterkant (0..12%) -> Forrige side
    // - Trykk i høyre ytterkant (88..100%) -> Neste side
    // - Trykk ellers på siden -> Vis de flytende pillene i 4.2 sekunder (eller skjul dem hvis de allerede vises)!
    if (absX < 12 && absY < 12 && dt < 380) {
      if (e.target.closest(".figure-tile")) return;
      const aaOpen = aaSettingsSheet && !aaSettingsSheet.hasAttribute("hidden");
      if (aaOpen) {
        const labOpen = document.getElementById("trace-lab-details")?.hasAttribute("open");
        const clickedWord = e.target.closest(".word-token");
        // Hvis LAB-flisen er åpen og man klikker på et ord, oppdateres bare 3-delers lupen
        if (labOpen && clickedWord) return;
        hideTransientHudPills();
        return;
      }

      const rect = liquidReader.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      const relY = (e.clientY - rect.top) / Math.max(1, rect.height);

      if (relY > 0.16 && relX <= 0.12 && state.iiifBook) {
        turnBookPage(-1);
      } else if (relY > 0.16 && relX >= 0.88 && state.iiifBook) {
        turnBookPage(1);
      } else if (readerView?.classList.contains("hud-visible")) {
        hideTransientHudPills();
      } else {
        showTransientHudPills(HUD_DISPLAY_DURATION_MS);
      }
    }
  });

  // Piltaster venstre/høyre for å bla, Escape for å lukke skuffer/piller
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (cropInspectorSheet && !cropInspectorSheet.hasAttribute("hidden")) {
        cropInspectorSheet.setAttribute("hidden", "");
      }
      hideTransientHudPills();
      return;
    }
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if (document.body.dataset.appScreen !== "reader") return;
    if (e.key === "ArrowRight") {
      if (turnBookPage(1)) e.preventDefault();
    } else if (e.key === "ArrowLeft") {
      if (turnBookPage(-1)) e.preventDefault();
    } else if (e.key === " " || e.key === "PageDown" || e.key === "PageUp") {
      // Mellomrom / PageDown: en skjerm videre, og ny side når siden er lest til slutt
      if (tag === "BUTTON" && e.key === " ") return;
      const dir = e.key === "PageUp" || (e.key === " " && e.shiftKey) ? -1 : 1;
      e.preventDefault();
      if (isScrolledToEnd(dir) && !continuousActive()) {
        turnBookPage(dir, { fromPull: true });
      } else {
        liquidReader.scrollBy({ top: dir * liquidReader.clientHeight * 0.88, behavior: "smooth" });
      }
    }
  });

  // =========================================================================
  // 8c. SØK I BOKEN: TREFF FRA IIIF CONTENT SEARCH SOM MARKERTE ORDBRIKKER
  //
  // En delingslenke kan ha &q=<ord eller "frase"> (f.eks. fra konkordansen i neo-dhlab).
  // Bokens søketjeneste (service i manifestet, hos NB /catalog/v1/contentsearch/<id>/search)
  // gir ordbokser (#xywh i canvas-piksler) for hvert treff. Ordbrikker med midtpunktet inni en
  // slik boks får gul markering, og «forrige/neste treff» blar gjennom alle treff i boken.
  // Tilgangen styres av tilbyderen; svarer ikke tjenesten, vises bare en melding.
  // =========================================================================
  const SEARCH_MAX_QUERY_LENGTH = 200;
  const SEARCH_MAX_RESULT_PAGES = 10; // øvre grense for «next»-sider i søkesvaret
  const SEARCH_MAX_HITS = 5000;
  const searchBar = document.getElementById("search-hit-bar");
  const searchLabel = document.getElementById("search-hit-label");
  const searchPrevBtn = document.getElementById("search-prev-btn");
  const searchNextBtn = document.getElementById("search-next-btn");
  const searchCloseBtn = document.getElementById("search-close-btn");

  /** Søketjenesten i et IIIF-manifest (Search API 0/1 i v2, SearchService1/2 i v3), eller null. */
  function iiifSearchServiceUrl(manifest) {
    const services = [].concat(manifest?.service || []);
    for (const svc of services) {
      const id = svc?.["@id"] || svc?.id;
      const kind = `${svc?.profile || ""} ${svc?.type || svc?.["@type"] || ""}`;
      if (id && /search/i.test(kind) && /^https?:\/\//i.test(id)) return String(id);
    }
    return null;
  }

  /** Husker søket fra lenken; det kjøres når bokens manifest er lastet. */
  function requestBookSearch(key, q, pageIndex) {
    clearBookSearch();
    state.search = { key, q, startPage: pageIndex, status: "pending", hits: [], current: -1, pendingScroll: null };
    renderSearchBar();
  }

  function maybeStartPendingSearch() {
    const search = state.search;
    const book = state.iiifBook;
    if (!search || search.status !== "pending" || !book || book.docKey !== search.key) return;
    if (!book.searchService) {
      search.status = "unavailable";
      renderSearchBar();
      return;
    }
    search.status = "loading";
    renderSearchBar();
    runBookSearch(search, book).catch((err) => {
      if (state.search !== search) return;
      search.status = "error";
      search.error = err?.message || String(err);
      renderSearchBar();
    });
  }

  async function runBookSearch(search, book) {
    const resources = new Map();
    const rawHits = [];
    let url = `${book.searchService}${book.searchService.includes("?") ? "&" : "?"}q=${encodeURIComponent(search.q)}`;
    for (let n = 0; url && n < SEARCH_MAX_RESULT_PAGES; n++) {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      // Search API 0/1: resources (annotasjoner) + hits (grupperer annotasjoner per treff)
      for (const r of data.resources || []) {
        const id = r?.["@id"] || r?.id;
        if (id) resources.set(id, r);
      }
      if (Array.isArray(data.hits) && data.hits.length) {
        for (const h of data.hits) rawHits.push([].concat(h.annotations || []));
      } else {
        // Uten hits (eller Search API 2: items): hver annotasjon er ett treff
        for (const r of data.resources || data.items || []) rawHits.push([r?.["@id"] || r?.id || r]);
      }
      for (const r of data.items || []) {
        const id = r?.id;
        if (id) resources.set(id, r);
      }
      const next = data.next || data.within?.next;
      url = typeof next === "string" ? next : next?.["@id"] || next?.id || null;
      if (rawHits.length >= SEARCH_MAX_HITS) break;
    }
    if (state.search !== search) return;

    const pageByCanvas = new Map();
    book.pages.forEach((p, idx) => {
      if (p.canvasId) pageByCanvas.set(p.canvasId, idx);
    });
    const hits = [];
    for (const annotationIds of rawHits.slice(0, SEARCH_MAX_HITS)) {
      const boxes = [];
      for (const a of annotationIds) {
        const res = typeof a === "string" ? resources.get(a) : a;
        const target = searchAnnotationTarget(res) || (typeof a === "string" ? a : "");
        const box = parseSearchTarget(target, pageByCanvas, book.pages);
        if (box) boxes.push(box);
      }
      if (boxes.length === 0) continue;
      hits.push({ page: boxes[0].page, boxes: boxes.filter((b) => b.page === boxes[0].page) });
    }
    hits.sort((a, b) => a.page - b.page || a.boxes[0].y - b.boxes[0].y || a.boxes[0].x - b.boxes[0].x);

    search.hits = hits;
    search.byPage = new Map();
    hits.forEach((h, i) => {
      if (!search.byPage.has(h.page)) search.byPage.set(h.page, []);
      search.byPage.get(h.page).push(i);
    });
    search.status = "ready";
    // Første treff på siden lenken pekte på (ellers ingen valgt: «neste» går fra siden man står på)
    const startPage = Number.isInteger(search.startPage) ? search.startPage : book.currentIndex;
    const onStart = search.byPage.get(startPage);
    search.current = onStart ? onStart[0] : -1;
    renderSearchBar();
    // Siden kan allerede være tegnet: merk brikkene der nå og rull til treffet
    if (onStart) search.pendingScroll = search.current;
    remarkLiveSearchHits();
    afterSearchHitRender();
  }

  /** «on» (v0/v1) eller «target» (v2) i en søkeannotasjon, som streng. */
  function searchAnnotationTarget(res) {
    if (!res) return "";
    const t = res.on ?? res.target;
    if (typeof t === "string") return t;
    const first = Array.isArray(t) ? t[0] : t;
    if (typeof first === "string") return first;
    if (first?.selector?.value && (first.full || first.source)) {
      const src = first.full || first.source;
      return `${typeof src === "string" ? src : src["@id"] || src.id}#${first.selector.value}`;
    }
    return first?.["@id"] || first?.id || "";
  }

  /** «<canvas>#xywh=x,y,w,h» → { page, x, y, w, h } i canvas-piksler, eller null. */
  function parseSearchTarget(target, pageByCanvas, pages) {
    const m = String(target).match(/^([^#]*)#xywh=(?:pixel:)?(-?[\d.]+),(-?[\d.]+),([\d.]+),([\d.]+)/);
    if (!m) return null;
    let page = pageByCanvas.get(m[1]);
    if (page === undefined) {
      // NB: annotasjons-ID-en ender på samme sidehale som bilde-ID-en (…_0011)
      const tail = m[1].split("_").pop();
      const idx = pages.findIndex((p) => p.tailId && p.tailId === tail);
      if (idx < 0) return null;
      page = idx;
    }
    return { page, x: +m[2], y: +m[3], w: +m[4], h: +m[5] };
  }

  /** Treffboksene på siden som er analysert nå, skalert til analyseoppløsningen. */
  function searchHitBoxesForRenderedPage() {
    const search = state.search;
    const book = state.iiifBook;
    if (!search || search.status !== "ready" || !book || book.docKey !== search.key) return null;
    const pageIdx = book.currentIndex;
    const ids = search.byPage.get(pageIdx);
    if (!ids) return null;
    const page = book.pages[pageIdx];
    const scale = page?.canvasWidth ? sourceCanvas.width / page.canvasWidth : 1;
    const boxes = [];
    for (const hitIdx of ids) {
      for (const b of search.hits[hitIdx].boxes) {
        // Litt slingringsmonn: søkeboksene og ordbrikkene er målt hver for seg
        const pad = b.h * 0.15;
        boxes.push({ hitIdx, x: (b.x - pad) * scale, y: (b.y - pad) * scale, w: (b.w + 2 * pad) * scale, h: (b.h + 2 * pad) * scale });
      }
    }
    return boxes;
  }

  /** Gir ordbrikken klassen search-hit (og data-hit) når et av ordene ligger i en treffboks. */
  function markSearchHitToken(token, pageHits, ...words) {
    if (!pageHits) return;
    for (const word of words) {
      if (!word) continue;
      const box = pageHits.find(
        (b) =>
          wordCenterInside(word, b) ||
          wordCenterInside({ x: b.x + b.w / 2 - 0.5, y: b.y + b.h / 2 - 0.5, w: 1, h: 1 }, word)
      );
      if (box) {
        token.classList.add("search-hit");
        token.classList.toggle("search-hit-current", box.hitIdx === state.search.current);
        token.dataset.hit = String(box.hitIdx);
        return;
      }
    }
  }

  /** Merker brikkene på den levende siden på nytt (når søkesvaret kommer etter tegningen). */
  function remarkLiveSearchHits() {
    const pageHits = searchHitBoxesForRenderedPage();
    if (!pageHits) return;
    const byId = new Map(state.detectedWords.map((w) => [String(w.id), w]));
    liquidReader.querySelectorAll(":scope > .word-token:not(.frozen-page)").forEach((token) => {
      const word = byId.get(token.dataset.wordId);
      if (!word) return;
      markSearchHitToken(token, pageHits, word, token.classList.contains("hyphen-merged-token") ? word.joinWithNextWord : null);
    });
  }

  /** Etter tegning: rull til treffet som venter (når siden er ferdig plassert). */
  function afterSearchHitRender() {
    const search = state.search;
    if (!search || search.pendingScroll === null) return;
    const hit = search.hits[search.pendingScroll];
    if (!hit || !state.iiifBook || hit.page !== state.iiifBook.currentIndex) return;
    const hitIdx = search.pendingScroll;
    search.pendingScroll = null;
    // applyLoadedImageToCanvases setter scrollTop synkront etter tegningen; vent til etter det
    // Umiddelbar rulling (myk rulling kan avbrytes av at siden legges på plass), og en ny sjekk
    // litt senere i tilfelle naboside eller blekk ble lagt til i mellomtiden
    // (setTimeout, ikke requestAnimationFrame: det står stille i en skjult fane)
    setTimeout(() => {
      if (!scrollToSearchHit(hitIdx, { reportMissing: true, smooth: false })) return;
      setTimeout(() => {
        if (state.search?.current !== hitIdx) return;
        const el = liquidReader.querySelector(".word-token.search-hit-current");
        if (!el) return;
        const r = el.getBoundingClientRect();
        const box = liquidReader.getBoundingClientRect();
        if (r.bottom < box.top || r.top > box.bottom) scrollToSearchHit(hitIdx, { smooth: false });
      }, 500);
    }, 0);
  }

  function scrollToSearchHit(hitIdx, { reportMissing = false, smooth = true } = {}) {
    liquidReader.querySelectorAll(".word-token.search-hit-current").forEach((el) => el.classList.remove("search-hit-current"));
    const tokens = [...liquidReader.querySelectorAll(`.word-token[data-hit="${hitIdx}"]`)].filter(
      (el) => el.offsetParent !== null // sammensydde og originale orddelingsbrikker vises ikke samtidig
    );
    tokens.forEach((el) => el.classList.add("search-hit-current"));
    if (tokens.length === 0) {
      if (reportMissing) showShareToast("Fant ikke treffet blant ordbrikkene på siden");
      return false;
    }
    tokens[0].scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
    return true;
  }

  /** Går til treff nummer hitIdx: rull hvis brikken er i leseren, ellers bla til siden. */
  function goToSearchHit(hitIdx) {
    const search = state.search;
    const book = state.iiifBook;
    if (!search || search.status !== "ready" || !book) return;
    const hit = search.hits[hitIdx];
    if (!hit) return;
    search.current = hitIdx;
    renderSearchBar();
    if (scrollToSearchHit(hitIdx)) return;
    if (hit.page === book.currentIndex && book.docKey === search.key && state.currentDoc?.loaded) {
      showShareToast("Fant ikke treffet blant ordbrikkene på siden");
      return;
    }
    search.pendingScroll = hitIdx;
    book.currentIndex = hit.page;
    loadCurrentIiifBookPage();
    updateZenPageLabel();
    flashPageIndicator();
  }

  function stepSearchHit(dir) {
    const search = state.search;
    if (!search || search.status !== "ready" || search.hits.length === 0) return;
    let target;
    if (search.current >= 0) {
      target = search.current + dir;
    } else {
      // Ingen treff valgt ennå: første treff etter (eller siste før) siden man står på
      const page = displayPageIndex();
      target =
        dir > 0
          ? search.hits.findIndex((h) => h.page >= page)
          : search.hits.findLastIndex((h) => h.page <= page);
    }
    if (target >= 0 && target < search.hits.length) goToSearchHit(target);
  }

  function renderSearchBar() {
    if (!searchBar) return;
    const search = state.search;
    searchBar.hidden = !search;
    document.getElementById("reader-view")?.classList.toggle("has-search-bar", Boolean(search));
    if (!search) return;
    // Frasen vises uten egne anførselstegn (de står i guillemetene rundt)
    const plain = search.q.replace(/^["“”«»']+|["“”«»']+$/g, "") || search.q;
    const q = plain.length > 40 ? `${plain.slice(0, 39)}…` : plain;
    let text;
    if (search.status === "pending" || search.status === "loading") text = `Søker etter «${q}» …`;
    else if (search.status === "unavailable") text = "Søk i teksten er ikke tilgjengelig for dette dokumentet";
    else if (search.status === "error") text = `Søket ga ikke svar (${search.error}). Teksten kan være utilgjengelig.`;
    else if (search.hits.length === 0) text = `Ingen treff for «${q}»`;
    else if (search.current >= 0) text = `«${q}»: treff ${search.current + 1} av ${search.hits.length}`;
    else text = `«${q}»: ${search.hits.length} treff`;
    searchLabel.textContent = text;
    const ready = search.status === "ready" && search.hits.length > 0;
    const page = displayPageIndex();
    searchPrevBtn.disabled =
      !ready || (search.current >= 0 ? search.current <= 0 : !search.hits.some((h) => h.page <= page));
    searchNextBtn.disabled =
      !ready ||
      (search.current >= 0 ? search.current >= search.hits.length - 1 : !search.hits.some((h) => h.page >= page));
  }

  function clearBookSearch() {
    if (!state.search) return;
    state.search = null;
    liquidReader.querySelectorAll(".word-token.search-hit").forEach((el) => {
      el.classList.remove("search-hit", "search-hit-current");
      delete el.dataset.hit;
    });
    renderSearchBar();
  }

  searchPrevBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    stepSearchHit(-1);
  });
  searchNextBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    stepSearchHit(1);
  });
  searchCloseBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    clearBookSearch();
  });

  // =========================================================================
  // 9. OPPDATERINGSMELDING (SOM I NEO-DHLAB)
  // =========================================================================

  function initUpdateNotification() {
    const banner = document.getElementById("update-banner");
    const titleEl = document.getElementById("update-banner-title");
    const summaryEl = document.getElementById("update-banner-summary");
    const reloadBtn = document.getElementById("update-reload-btn");
    const dismissBtn = document.getElementById("update-dismiss-btn");
    const versionBadge = document.getElementById("app-version-badge");

    if (versionBadge) {
      versionBadge.textContent = `v${APP_VERSION}`;
    }
    if (!banner) return;

    const STORAGE_KEY = "tilereflow_seen_version";
    try {
      const lastSeen = localStorage.getItem(STORAGE_KEY);
      if (lastSeen && lastSeen !== APP_VERSION) {
        // Vis kvitteringsmelding når brukeren nettopp har lastet inn en nyere versjon
        titleEl.textContent = `Oppdatert til v${APP_VERSION}!`;
        summaryEl.textContent = APP_RELEASE_SUMMARY;
        reloadBtn.hidden = true;
        dismissBtn.textContent = "Flott!";
        banner.removeAttribute("hidden");
      }
      localStorage.setItem(STORAGE_KEY, APP_VERSION);
    } catch (_e) {
      // Ignorer hvis localStorage er blokkert
    }

    reloadBtn.addEventListener("click", () => {
      const url = new URL(window.location.href);
      url.searchParams.set("v", String(Date.now()));
      window.location.replace(url.toString());
    });

    dismissBtn.addEventListener("click", () => {
      banner.setAttribute("hidden", "");
    });

    async function checkRemoteVersion() {
      try {
        const resp = await fetch(`version.json?t=${Date.now()}`, {
          cache: "no-store",
        });
        if (!resp.ok) return;
        const data = await resp.json();
        if (data?.version && data.version !== APP_VERSION) {
          titleEl.textContent = `Ny versjon (v${data.version}) er klar!`;
          summaryEl.textContent =
            data.summary || "En ny oppdatering er rullet ut på GitHub Pages.";
          reloadBtn.hidden = false;
          dismissBtn.textContent = "Senere";
          banner.removeAttribute("hidden");
        }
      } catch (_err) {
        // Ignorer nettverksfeil i bakgrunnssjekk
      }
    }

    // Sjekk ved oppstart (etter 4 sek), når fanen får fokus igjen, og hvert 45. sekund
    setTimeout(checkRemoteVersion, 4000);
    setInterval(checkRemoteVersion, 45000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        checkRemoteVersion();
      }
    });
  }

  initUpdateNotification();

  // Standardutseende fra config.js, deretter lesernes egne lagrede valg (bare i denne nettleseren)
  applyAppearanceValues(APP_CONFIG.appearance);
  loadAppearanceSettings();
  syncAppearanceControls();
  applyAppearanceVariables();

  // Feilsøkingskrok: med ?debug i URL-en kan konsollen lese tilstanden (window.__tilereflow)
  if (/[?&]debug\b/.test(window.location.search)) {
    window.__tilereflow = {
      state,
      sourceCanvas,
      rerun: runSegmentationAndRender,
      loadPage: (urn, idx) => handleIiifInput(urn, idx),
      openReader: () => openReaderScreen(),
      openUrl: (url, idx = null) => handleIiifInput(url, idx),
      openItem: (id) => openLibraryItem(libraryItemsById.get(id), { showReader: false }),
      detectFigures,
    };
  }

  // Åpne det som ble lest sist (eller startboken fra config.js) i bakgrunnen; biblioteket vises først
  renderReadingList();
  const mostRecent = readingList[0];
  const startItem = APP_CONFIG.startItem ? libraryItemsById.get(APP_CONFIG.startItem) : null;
  const sharedHash = /^#(list|open|add)=/.test(location.hash) ? location.hash : null;
  const opensShared = sharedHash ? /^#open=/.test(sharedHash) : false;
  if (sharedHash) {
    // Delt lenke: en side åpnes i leseren, en liste vises først i et vindu
    handleShareHash(sharedHash).finally(clearShareHash);
  }
  // Installert app startet fra «Åpne med» (manifest.webmanifest → file_handlers): filen kommer
  // via launchQueue, så sist leste bok skal ikke lastes i bakgrunnen og komme i veien
  const launchedWithFile = new URLSearchParams(location.search).get("launch") === "file";
  if (launchedWithFile) history.replaceState(null, "", location.pathname + location.hash);
  if ("launchQueue" in window) {
    window.launchQueue.setConsumer(async (params) => {
      const handle = params.files?.[0];
      if (!handle) return;
      try {
        const file = await handle.getFile();
        if (isJsonFile(file)) importListFile(file);
        else openLocalFile(file);
      } catch (err) {
        statsBar.innerHTML = `<span class="stat-chip" style="color: var(--accent-warm)">Kunne ikke åpne filen (${err?.message || err}).</span>`;
      }
    });
  }
  if (opensShared || launchedWithFile) {
    // dokumentet fra lenken eller filen lastes allerede
  } else if (mostRecent) {
    openDocument(mostRecent.source, {}, { showReader: false });
  } else if (startItem) {
    openLibraryItem(startItem, { showReader: false });
  } else if (!("startItem" in APP_CONFIG)) {
    // Uten config.js: Sult som før
    handleIiifInput(HAMSUN_SULT_URN, HAMSUN_SULT_DEFAULT_PAGE_INDEX);
  }
})();
