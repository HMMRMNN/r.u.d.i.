import { AIRFIELDS } from "./airfields.js";
import { CLASSIC_TYPES, CLASSIC_WATCH, CLASSIC_NOT } from "./classics.js";
import { CLASSIC_KNOWN } from "./classics-known.js";
/**
 * R.U.D.I. Worker Platform
 *
 * Zentraler Cloudflare Worker fuer das R.U.D.I. E-Ink-Dashboard-System:
 * Wetter, Gleitschirm, Schnee, Flugradar, Training, Pizza-Bilanz,
 * Steuerung/Zeitplan fuer mehrere Displays.
 *
 * Endpoints: siehe die "Not found"-Antwort (default-Zweig unten) fuer
 * die vollstaendige, immer aktuelle Liste.
 *
 * Benötigt: KV-Namespace-Binding "RUDI_KV" (Workers KV, im Dashboard
 * unter Settings -> Variables -> KV Namespace Bindings anlegen und
 * unter dem Namen RUDI_KV an diesen Worker binden).
 *
 * Cron: im Dashboard unter Settings -> Triggers -> Cron Triggers,
 * z.B. "0 18 * * *" (taeglich, fuer Health-Check + Pizza-Fahrterkennung).
 */

/**
 * Versionskennung. Erscheint in /health.
 *
 * Zweck: eindeutig erkennbar machen, WELCHER Code gerade laeuft.
 * Am 23.08.2026 kostete es mehrere Runden, weil eine Fehlermeldung
 * aus einer laengst ersetzten Codezeile stammte -- ohne Kennung war
 * von aussen nicht unterscheidbar, ob ein Fix nicht wirkte oder
 * schlicht nicht deployt war. Bei jeder Aenderung hochzaehlen.
 *
 * v14 (25.08.2026): Radrennen-Seite (racing.html) und der komplette
 * dazugehoerige Scraper/Zweitquellen-Code (PCS + cyclinguptodate.com
 * KI-Extraktion) komplett entfernt -- auf Nutzerwunsch. Zeitplan-
 * System umgebaut: keine automatische Bedingungspruefung (Rennen
 * laeuft/Winter) mehr, stattdessen vollstaendig manuelle monatliche
 * Rotation (siehe monthlyRotation in DEFAULT_SCHEDULE).
 *
 * v15 (25.08.2026): Pizza-Bilanz (pizza.html) ergaenzt -- zeigt nach
 * einer neu erkannten Radfahrt (via intervals.icu) automatisch fuer
 * 24h eine Infografik mit "verdienten" Pizzastuecken. WICHTIG: nutzt
 * bewusst NICHT das alte conditionalWindows-System (das gibt's seit
 * v14 nicht mehr) -- stattdessen ein eigener, separater Mechanismus
 * (siehe pizza:state in KV, maybeInsertPizzaWindow), der additiv zur
 * rein manuellen Monats-Rotation eine Fahrt-Feier einschiebt, ohne
 * das monatliche Raster selbst wieder automatisch zu machen.
 *
 * v16 (25.08.2026): Tour-de-France-Femmes-Sonderfunktion (/tdf-femmes,
 * /tdf-femmes/refresh -- der allererste Baustein dieses Projekts,
 * inzwischen laengst durch das generische Renn-/Zeitplansystem
 * ueberholt) komplett entfernt, auf Nutzerwunsch. training.html als
 * eigene Seite ergaenzt (Backend war schon kompatibel, siehe /training).
 */
const WORKER_VERSION = "2026-08-25-cleanup-v16";

const CONFIG = Object.freeze({
  allowedOrigins: new Set([
    "https://hmmrmnn.github.io",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
  ]),
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    try {
      switch (pathname) {
        case "/health":
          return await healthResponse(request, env);

        // Additiv: schickt sofort eine Telegram-Probe-Nachricht, zum
        // Testen ob die Einrichtung (TELEGRAM_BOT_TOKEN/_CHAT_ID) läuft,
        // ohne auf den nächsten Gesundheitscheck/Flying-Bulls-Fund warten
        // zu müssen. Alter Pfadname /ntfy/test bleibt als Alias
        // funktionsfähig (falls irgendwo noch verlinkt), macht aber
        // dasselbe wie /telegram/test.
        case "/telegram/test":
        case "/ntfy/test":
          return await handleNtfyTest(request, env);

        // Additiv: proxied paraglidable.com serverseitig, um CORS-Probleme
        // im Browser zu umgehen. Key bleibt serverseitig.
        case "/paraglidable":
          return await handleParaglidable(request, env);

        // Additiv: Live-Windmessungen von Holfuy-Stationen an den
        // relevanten Startplätzen (Hochfelln, Kössen). Key bleibt
        // serverseitig als Secret, genau wie bei Paraglidable.
        case "/holfuy":
          return await handleHolfuy(request, env);

        // Additiv: Gleitschirm-Live-Tracking via Open Glider Network.
        case "/paragliders":
          return await handleParagliders(request, env);

        // Additiv (auf Nutzerwunsch): Chiemsee-Wassertemperatur von der
        // offiziellen bayerischen Messstation (Gewässerkundlicher
        // Dienst, Station "Stock"). Nur als HTML-Tabelle verfügbar,
        // kein JSON -- wird hier serverseitig ausgelesen und kurz
        // gecacht (KV), um die Behördenseite nicht bei jedem
        // Seitenaufruf neu zu belasten.
        case "/chiemsee/watertemp":
          return await handleChiemseeWaterTemp(request, env);

        // Additiv (auf Nutzerwunsch): Langzeit-Verlauf (Tageswerte,
        // seit 1. Januar) statt nur der letzten Stunden -- andere
        // Unterseite bei GKD Bayern mit anderer Tabellenstruktur
        // (Tagesmittel/-max/-min statt 15-Min-Werte).
        case "/chiemsee/watertemp/history":
          return await handleChiemseeWaterTempHistory(request, env);

        // Additiv (auf Nutzerwunsch, 21.12.2026): Pegelstand des Chiemsees,
        // gleiche GKD-Messstation "Stock" wie die Wassertemperatur.
        case "/chiemsee/waterlevel":
          return await handleChiemseeWaterLevel(request, env);

        // Additiv (auf Nutzerwunsch): DWD-Unwetterwarnungen für den
        // Landkreis Traunstein (Grassau liegt darin) -- über den
        // offiziellen ArcGIS-FeatureServer des DWD, gefiltert nach
        // Landkreis statt per Geometrie-Berechnung (einfacher, robuster).
        case "/warnings/traunstein":
          return await handleWeatherWarnings(request, env);

        // Aktuelles Bild der terra-hd-Fotowebcams (Staffn-Alm,
        // Zeppelinhöhe, Reifinger See), mit CORS-Header durchgereicht
        // (siehe handleWebcam).
        case "/webcam/staffn":
        case "/webcam/grassau-zeppelin":
        case "/webcam/grassau-reifinger-see":
          return await handleWebcam(request, pathname.slice("/webcam/".length));

        // Additiv (auf Nutzerwunsch): DHV-Wettertext für die Nordalpen
        // (Gleitschirm/Drachen-Flugwetter, 2x täglich aktualisiert) --
        // reiner Textbericht, kein JSON, daher Auslesen der HTML-Seite.
        case "/dhv/nordalpen":
          return await handleDhvNordalpen(request, env);

        // Additiv (auf Nutzerwunsch): DWD-Segelflugwetterbericht für den
        // süddeutschen Alpenraum (3-Tages-Prognose der Luftfahrt-
        // beratungszentrale München) -- ebenfalls reiner Textbericht.
        case "/dwd/segelflugwetter":
          return await handleDwdSegelflugwetter(request, env);

        // Additiv: Flugradar-Proxy (A.L.V.I.N.html) -- leitet an die alte
        // aviradar-api serverseitig weiter, kein CORS-Risiko mehr.
        case "/flights/aircraft":
          return await handleFlightProxy(request, env, "/aircraft");

        case "/flights/route":
          return await handleFlightProxy(request, env, "/route");

        // Live-Positionen direkt von adsb.lol (Schlüssel ADSB_LOL_KEY), nur
        // solange der Flugradar im Desktop offen ist. Rückfall: /aircraft.
        case "/flights/live":
          return await handleFlightLive(request, env, ctx);

        // Klassiker-Radar: entdeckte und beobachtete alte Flugzeuge
        case "/classics":
          return await handleClassics(request, env);
        // Abgeschlossene Klassiker-Flüge für die Klassiker-Seite, nur lesend
        case "/classics/archive":
          return await handleClassicsArchive(request, env);

        // Tatsächlich geflogene Spur des laufenden Flugs (OpenSky
        // /tracks/all), nur für das im Desktop angeklickte Flugzeug.
        case "/flights/track":
          return await handleFlightTrack(request, env, ctx);

        case "/flights/airline-logo":
          return await handleFlightProxy(request, env, "/airline-logo");

        // Additiv: Bestmögliche Identifikation (Land/Betreiber/Kategorie)
        // aus Rufzeichen-Mustern, Registrierungsformat und ICAO-Hexcode --
        // nötig für military-radar.html, wenn Typ/Registrierung fehlen
        // (bei Militärflugzeugen häufig, aus OPSEC-Gründen).
        case "/flights/identify":
          return await handleFlightProxy(request, env, "/identify");

        // Additiv: Server-seitiger Proxy für adsbexchange-Typ-Silhouetten
        // (military-radar.html) -- reine externe Domain, kein Service
        // Binding nötig wie bei /flights/*. Grund: adsbexchange.com sendet
        // vermutlich keine CORS-Header, wodurch der Browser weder das Bild
        // direkt per crossOrigin laden noch dessen Pixel auslesen kann
        // (siehe echter Testfall: blauer statt transparenter Hintergrund,
        // Farbton unbekannt). Der Worker holt das Bild stattdessen selbst
        // (kein CORS zwischen Servern) und reicht es mit eigenen,
        // freizügigen CORS-Headern weiter -- dann kann der Browser die
        // echten Pixel auslesen und den tatsächlichen Hintergrund erkennen,
        // egal welche Farbe es ist.
        case "/flights/silhouette":
          return await handleSilhouetteProxy(request);

        // Additiv: Lawinenlagebericht Bayern (Region Chiemgauer Alpen),
        // offizielle CAAML-XML-Quelle des Lawinenwarndienst Bayern,
        // geparst zu simplem JSON. Nur in der Wintersaison (ca. Dez-Apr)
        // mit echten Daten befüllt -- im Sommer liefert die Quelle 404,
        // was hier sauber abgefangen wird.
        case "/avalanche":
          return await handleAvalanche(request, env);

        // Messstationen (Schneehöhe, Neuschnee, Temperatur, Wind) im
        // Umkreis von Grassau, aus dem offenen Stationsnetz von
        // avalanche.report (LWD Tirol, Hydrografischer Dienst Tirol).
        case "/snow/stations":
          return await handleSnowStations(request, env);

        // Additiv: Steuerungs-/Zeitplan-System, damit der Screenshot-
        // Workflow nicht mehr fest verdrahtet ist. /route entscheidet
        // bei jedem Lauf, welche Seite gerade dran ist.
        case "/route":
          return await handleGetRoute(request, env);

        case "/route/override":
          return await handleSetOverride(request, env);

        case "/route/schedule":
          return request.method === "POST"
            ? await handleSetSchedule(request, env)
            : await handleGetSchedule(request, env);

        // Additiv: Mehr-Display-Verwaltung.
        case "/displays":
          return request.method === "POST"
            ? await handleAddDisplay(request, env)
            : await handleGetDisplays(request, env);

        case "/displays/remove":
          return await handleRemoveDisplay(request, env);

        // Additiv: Standort für Flugradar-Seiten, serverseitig gespeichert.
        case "/location":
          return request.method === "POST" || url.searchParams.get("lat")
            ? await handleSetLocation(request, env)
            : await handleGetLocation(request, env);

        // Additiv: zentrale Seiten-Registry. Neue Seiten werden hier
        // einmal registriert (per control.html-Formular oder direkt per
        // Aufruf) -- control.html und index.html lesen diese Liste dann
        // automatisch, ohne dass Code angefasst werden muss.
        case "/channels":
          return request.method === "POST"
            ? await handleAddChannel(request, env)
            : await handleGetChannels(request, env);

        case "/channels/remove":
          return await handleRemoveChannel(request, env);

        case "/channels/reset":
          return await handleResetChannels(request, env);

        // Additiv: Trainings-Auswertung via intervals.icu
        // (nur Radfahren, eigene Daten).
        case "/training":
          return await handleTraining(request, env);

        case "/training/goal":
          return await handleTrainingGoal(request, env);

        // Pizza-Infografik nach einer neu erkannten Fahrt.
        case "/pizza":
          return await handlePizza(request, env);

        // Heizöl: Tank-Messwerte (GET/POST) und Preise für 83224.
        case "/heizoel":
          return await handleHeizoel(request, env);

        case "/heizoel/preise":
          return await handleHeizoelPrices(request, env);

        // Strom: Zählerstände (HT/NT getrennt) des Zweitarifzählers
        case "/strom":
          return await handleStrom(request, env);

        // Gemessene Tagesmitteltemperaturen (DWD-Station über Bright Sky)
        // für die Verbrauchsanalyse je Gradtag auf der Heizöl-Seite.
        case "/heizoel/temperaturen":
          return await handleHeizoelTemperatures(request, env);

        // Interessante-Flugzeuge-Alarm: /check von außen anstoßen
        // (z.B. alle 5 Min via cron-job.org), /flightalert liest nur
        // den zuletzt erkannten Zustand.
        case "/flightalert/check":
          return await handleFlightAlertCheck(request, env);

        case "/flightalert":
          return await handleFlightAlert(request, env);

        // Additiv (auf Nutzerwunsch): von checkForFlyingBulls gepflegter
        // Live-/Letzter-Flug-Zustand für flyingbulls.html -- siehe dort.
        case "/flyingbulls/status":
          return await handleFlyingBullsStatus(request, env);
        // Prüfansicht der OGN-Ergänzung (Blaník), nur lesend
        case "/flyingbulls/ogn":
          return await handleFlyingBullsOgn(request);

        case "/flyingbulls/archive":
          return await handleFlyingBullsArchive(request, env);

        // Additiv (auf Nutzerwunsch): aus dem Archiv abgeleitete
        // Kennzahlen (Flugstunden, Distanz, meistgeflogenes Flugzeug, ...)
        // -- siehe computeFlyingBullsStats.
        case "/flyingbulls/stats":
          return await handleFlyingBullsStats(request, env);

        // Additiv (auf Nutzerwunsch): einmaliger/manueller Nachtrag alter
        // Flüge über OpenSky Network -- siehe Kommentar bei backfillFlyingBulls.
        case "/flyingbulls/backfill":
          return await handleFlyingBullsBackfill(request, env);

        // Additiv: Gegenstück zu /flyingbulls/backfill für den Fall,
        // dass OpenSky Cloudflares Netzwerk blockt -- siehe Kommentar
        // bei handleFlyingBullsArchiveImport. Nur per POST + Token.
        case "/flyingbulls/archive/import":
          return await handleFlyingBullsArchiveImport(request, env);

        // Diagnose: zeigt die echten Feldnamen von intervals.icu.
        case "/training/debug":
          return await handleTrainingDebug(request, env);

        // Additiv: löst den GitHub-Actions-Workflow manuell aus (statt
        // auf den nächsten Cron-Lauf zu warten), für den "Jetzt
        // aktualisieren"-Button in control.html.
        case "/refresh":
          return await handleRefresh(request, env);

        default:
          return jsonResponse(
            {
              error: "Not found",
              endpoints: ["/paraglidable", "/holfuy", "/paragliders", "/flights/aircraft", "/flights/route", "/flights/track", "/flights/airline-logo", "/flights/identify", "/flights/silhouette", "/avalanche", "/snow/stations", "/route", "/route/override", "/route/schedule", "/displays", "/displays/remove", "/location", "/channels", "/channels/remove", "/channels/reset", "/training", "/training/goal", "/pizza", "/heizoel", "/heizoel/preise", "/flightalert", "/flightalert/check", "/classics", "/classics/archive", "/flyingbulls/status", "/flyingbulls/ogn", "/flyingbulls/archive", "/flyingbulls/backfill", "/flyingbulls/archive/import", "/training/debug", "/refresh", "/health"],
            },
            404,
            request
          );
      }
    } catch (error) {
      return jsonResponse(
        { error: "Internal worker error", detail: errorMessage(error) },
        500,
        request
      );
    }
  },

  /**
   * Cron trigger: zwei Zeitpläne, siehe wrangler.toml für Details.
   * controller.cron verrät, welcher der beiden Pläne gerade ausgelöst
   * hat -- jeder macht nur seinen eigenen Teil, damit der 2-Minuten-
   * Plan nicht unnötig auch Health-Check/Pizza-Erkennung mitschleppt.
   */
  async scheduled(controller, env, ctx) {
    if (controller.cron === "*/2 * * * *") {
      // Flying-Bulls-/Interessante-Flugzeuge-Erkennung -- siehe
      // Kommentar in wrangler.toml, warum das jetzt zusätzlich zum
      // externen /flightalert/check-Trigger (cron-job.org) läuft.
      ctx.waitUntil(
        checkForInterestingFlight(env).catch((error) => {
          logEvent("flightalert_cron_failed", { error: errorMessage(error) });
        })
      );
      return;
    }

    // Täglicher Plan: prüft alle angebundenen Dienste und schickt bei
    // Problemen eine ntfy.sh-Benachrichtigung.
    ctx.waitUntil(
      runHealthCheck(env)
        .then((result) => sendAlertIfUnhealthy(env, result))
        .catch((error) => {
          logEvent("healthcheck_run_failed", { error: errorMessage(error) });
        })
    );

    // Neue Radfahrten auch dann erkennen, wenn gerade niemand die
    // Trainingsseite aufruft -- sonst würde das Pizza-Fenster erst
    // beim nächsten manuellen Aufruf starten, nicht direkt nach der
    // Fahrt.
    ctx.waitUntil(
      fetchTrainingActivities(env)
        .then((acts) => checkForNewRide(env, acts))
        .catch((error) => logEvent("pizza_check_failed", { error: errorMessage(error) }))
    );

    // Heizölpreis für 83224 einmal täglich mitschreiben (eigener Verlauf).
    ctx.waitUntil(
      recordHeizoelPrice(env).catch((error) => logEvent("heizoel_price_record_failed", { error: errorMessage(error) }))
    );
  },
};

/* =========================================================
   PARAGLIDABLE PROXY FOR R.U.D.I. -- WEATHER PAGE

   Additiv. Proxied api.paraglidable.com serverseitig, damit der
   Browser-Fetch nicht an CORS scheitert (paraglidable.com ist nicht
   zwingend für Cross-Origin-Requests von Drittseiten freigegeben).
   Der API-Key bleibt als Cloudflare-Secret serverseitig, taucht nie
   im öffentlichen HTML/JS auf.

   Benötigt: Secret PARAGLIDABLE_KEY (wrangler secret put PARAGLIDABLE_KEY)

   Example:
     GET /paraglidable
   ========================================================= */

/* =========================================================
   HOLFUY LIVE-WIND PROXY FOR R.U.D.I. -- WEATHER PAGE

   Additiv. Fragt die Holfuy-Live-API für die relevanten Startplätze ab
   und reicht sie CORS-sauber weiter. Key bleibt als Cloudflare-Secret
   serverseitig.

   Benötigt: Secret HOLFUY_KEY (im Cloudflare-Dashboard eintragen,
   sobald der Key von Holfuy per Mail da ist)

   Stationen (fest einprogrammiert, da sich das selten ändert):
     604  -- Hochfelln Süd (Startplatz)
     1868 -- Kössen Gipfel / Weststartplatz
     1869 -- Kössen Mittelstation

   Landeplatz (500) bewusst ausgelassen, laut Nutzerwunsch nicht
   benötigt.
   ========================================================= */

const HOLFUY_STATIONS = [
  { id: 604, label: "Hochfelln Süd" },
  { id: 1868, label: "Kössen Gipfel" },
  { id: 1266, label: "Wildkogel Bramberg" },
];

/* =========================================================
   FLUGRADAR-PROXY FÜR R.U.D.I. (A.L.V.I.N.html)

   Additiv. Leitet Anfragen serverseitig an aviradar-api.marvinradar.
   workers.dev weiter, statt dass der Browser die alte API direkt
   cross-origin anspricht -- damit spielt es keine Rolle, welche
   Origin die alte API erlaubt (die Anfrage kommt ja von unserem
   Worker, nicht mehr vom Browser des Nutzers).
   ========================================================= */

const AVIRADAR_API = "https://aviradar-api.marvinradar.workers.dev";

// terra-hd.com sendet keinen CORS-Header, webcam-staffn.html muss die
// Pixel aber im Browser lesen, um das Foto fürs E-Ink-Display zu rastern,
// und desktop.html braucht den Last-Modified-Header für den Zeitstempel.
// Feste Liste von Ziel-URLs, damit das kein offener Proxy ist.
const WEBCAM_URLS = {
  staffn: "https://terra-hd.com/staffn/img/current/1200.jpg",
  "grassau-zeppelin": "https://terra-hd.com/grassau-zeppelin/img/current/1200.jpg",
  "grassau-reifinger-see": "https://terra-hd.com/grassau-reifinger-see/img/current/1200.jpg",
};

async function handleWebcam(request, slug) {
  // terra-hd schickt kein Cache-Control, Cloudflare hat das Bild deshalb
  // an manchen Standorten stundenlang zwischengespeichert. Der Zeitstempel
  // als Query und cacheTtl 0 erzwingen jedes Mal das aktuelle Bild.
  const upstream = await fetch(`${WEBCAM_URLS[slug]}?t=${Date.now()}`, {
    headers: { Accept: "image/jpeg,image/*" },
    cf: { cacheTtl: 0, cacheEverything: false },
  });
  if (!upstream.ok) {
    return jsonResponse({ error: `Webcam HTTP ${upstream.status}` }, 502, request);
  }

  const headers = {
    "Content-Type": upstream.headers.get("Content-Type") || "image/jpeg",
    "Cache-Control": "no-store",
    ...corsHeaders(request),
  };
  const lastModified = upstream.headers.get("Last-Modified");
  if (lastModified) headers["Last-Modified"] = lastModified;
  return new Response(upstream.body, { status: 200, headers });
}

const SILHOUETTE_TYPE_PATTERN = /^[A-Z0-9]{1,8}$/;

async function handleSilhouetteProxy(request) {
  const url = new URL(request.url);
  const type = (url.searchParams.get("type") || "").toUpperCase().trim();

  // Nur bekannt harmlose Zeichen zulassen (Typ-Codes sind immer
  // Buchstaben/Ziffern) -- verhindert, dass dieser Proxy für beliebige
  // fremde URLs missbraucht werden könnte.
  if (!SILHOUETTE_TYPE_PATTERN.test(type)) {
    return new Response("Invalid type", { status: 400 });
  }

  try {
    const upstream = await fetch(`https://globe.adsbexchange.com/aircraft_sil/${type}.png`, {
      headers: { Accept: "image/png,image/*" },
    });

    if (!upstream.ok) {
      return new Response("Not found", { status: 404 });
    }

    const body = await upstream.arrayBuffer();
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": upstream.headers.get("Content-Type") || "image/png",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch (error) {
    return new Response("Upstream error", { status: 502 });
  }
}

async function handleFlightProxy(request, env, subpath) {
  const url = new URL(request.url);
  const target = `${AVIRADAR_API}${subpath}${url.search}`;

  // WICHTIG: normales fetch() auf eine andere .workers.dev-URL im
  // selben Account löst Cloudflare-Fehler 1042 aus (Worker-zu-Worker-
  // Aufrufe über die öffentliche URL sind aus Sicherheitsgründen
  // blockiert). Das Service Binding (env.AVIRADAR_API_BINDING) umgeht
  // das -- muss einmalig im Cloudflare-Dashboard eingerichtet werden
  // (Settings -> Bindings -> Add -> Service binding).
  if (!env.AVIRADAR_API_BINDING) {
    return jsonResponse(
      {
        error: "AVIRADAR_API_BINDING ist nicht konfiguriert",
        hint: "Im Cloudflare-Dashboard: rudi-Worker -> Settings -> Bindings -> Add -> Service binding -> Ziel-Worker: aviradar-api",
      },
      503,
      request
    );
  }

  try {
    const response = await env.AVIRADAR_API_BINDING.fetch(
      new Request(target, {
        headers: { Accept: "application/json, image/*" },
      })
    );

    // arrayBuffer statt text() -- text() beschädigt Binärdaten (z.B.
    // PNG/JPEG bei /airline-logo). arrayBuffer gibt die Bytes 1:1
    // weiter, egal ob JSON oder Bild.
    let body = await response.arrayBuffer();
    const headers = new Headers();
    headers.set("Content-Type", response.headers.get("Content-Type") || "application/json; charset=utf-8");
    Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
    headers.set("Cache-Control", "no-store");

    // WICHTIG (Fix 04.09.2026, auf Nutzerwunsch, nach doppelter
    // Listenpflege-Warnung): Statt die Widebody-/Airline-/Flying-Bulls-
    // Listen ZUSÄTZLICH in jeder Frontend-Seite zu duplizieren (Risiko:
    // laufen mit der Zeit auseinander), reichert der Proxy hier JEDES
    // Flugzeug einmalig mit isSpecial/specialReason an -- dieselbe
    // Funktion (classifyInterestingAircraft), die auch der Flugzeug-
    // Alarm nutzt. Frontend-Seiten fragen nur noch das fertige Ergebnis
    // ab, kennen die Kriterien selbst nicht mehr. Nur für /aircraft
    // relevant, bei allen anderen Pfaden (/route, /identify, /airline-
    // logo, Bilder) unverändert durchgereicht.
    if (subpath === "/aircraft" && response.ok) {
      try {
        const data = JSON.parse(new TextDecoder().decode(body));
        if (Array.isArray(data.ac)) {
          data.ac = data.ac.map(enrichAircraft);
        }
        body = new TextEncoder().encode(JSON.stringify(data));
      } catch (error) {
        // Parsen fehlgeschlagen (unerwartetes Format o.ä.) -- lieber die
        // ursprünglichen, unangereicherten Bytes ausliefern als gar
        // nichts. isSpecial fehlt dann einfach, kein harter Fehler.
        logEvent("aircraft_enrichment_failed", { error: errorMessage(error) });
      }
    }

    // WICHTIG (Fix 04.09.2026): den echten Datenzeitstempel vom
    // aviradar-api-Worker durchreichen, statt ihn stillschweigend zu
    // verwerfen -- ohne das zeigten die Seiten immer "wann hat der
    // Browser gerade abgefragt" statt "wann sind die Daten wirklich von"
    // (seit dem D1-lenient-Fix vom selben Tag können Daten bis zu einer
    // Stunde alt sein, das muss sichtbar sein).
    const fetchedAt = response.headers.get("X-MARVIN-Fetched-At");
    if (fetchedAt) headers.set("X-MARVIN-Fetched-At", fetchedAt);
    const dataAge = response.headers.get("X-MARVIN-Data-Age-Seconds");
    if (dataAge) headers.set("X-MARVIN-Data-Age-Seconds", dataAge);

    return new Response(body, { status: response.status, headers });
  } catch (error) {
    return jsonResponse(
      { error: "Flugradar-API nicht erreichbar", detail: errorMessage(error) },
      502,
      request
    );
  }
}

/* =========================================================
   GLEITSCHIRM-LIVE-TRACKING FÜR R.U.D.I. (paragliders-live.html)

   Additiv. Fragt das Open Glider Network (OGN) ab -- ein kostenloses,
   offenes Tracking-Netzwerk, das u.a. FANET-Signale empfängt (das
   Protokoll, das die meisten modernen Gleitschirm-Varios wie
   Skytraxx, XCTrack, Flymaster nutzen).

   Quelle: live.glidernet.org/lxml.php (offizielle OGN-API, XML)

   VERIFIZIERT (25.08.2026) an echten Live-Daten genau aus dieser
   Region -- ein Pilot exakt am Wildkogel-Startplatz (einer unserer
   Holfuy-Stationen) mit Typ-Code 7 (Gleitschirm), plausibler Höhe
   (2075m) und plausibler Steigrate (+1.4 m/s):
     47.406620,12.241720,...,2075,...,7,Wildkogel,...

   Feld-Reihenfolge im "a"-Attribut (Komma-getrennt), VERIFIZIERT am
   26.12.2026 am Quellcode der offiziellen Live-Karte (github.com/
   glidernet/ogn-live, ogn.js: lat, lon, cn, ps, alt, tim, ddf, track,
   speed, vz, typ, rec, fid, crc):
     0: Breitengrad
     1: Längengrad
     2: Kürzel/Wettbewerbsnummer
     3: Geräte-ID/Registrierung
     4: Höhe in Metern
     5: Uhrzeit (HH:MM:SS) in der Zeitzone, die die Abfrage mit "z"
        bestellt (z = Stunden Versatz zu UTC; wir schicken z=0)
     6: Sekunden seit der letzten Position ("ddf"; die Karte wertet
        < 600 als online)
     7: Kurs in Grad
     8: Geschwindigkeit in km/h
     9: Steigrate in m/s
     10: Flugzeugtyp-Code (7 = Gleitschirm)
     11: Empfangsstation (Name)
     12: FLARM-/Geräte-ID

   EHRLICHER VORBEHALT: Bei einigen Trackern (u.a. mehrere an
   bekannten Gleitschirm-Startplätzen wie Kitzbühel) wurden Typ-Codes
   wie 23 statt 7 beobachtet -- vermutlich ein zusätzliches Flag
   (z.B. "stealth mode", laut OGN-Protokoll-Doku ein Bit im selben
   Byte). Der Filter unten prüft deshalb (typCode % 16 === 7), um
   auch solche Fälle zu erfassen -- nie an genug Fällen verifiziert,
   um das mit Sicherheit auszuschließen.

   Startplatz-Koordinaten unten: Wildkogel exakt aus echten Live-Daten
   übernommen. Hochfelln und Kössen sind Schätzungen nach bestem
   geografischen Wissen, NICHT einzeln verifiziert -- falls sie auf
   der Karte spürbar falsch liegen, bitte melden.
   ========================================================= */

// Exakt vom Nutzer vorgegeben: 47°46'32.3"N 12°27'18.7"E
const GRASSAU_CENTER = { lat: 47.7756389, lon: 12.4551944, label: "Grassau" };
const PARAGLIDER_RADIUS_KM = 15;

// Nur die nächsten 10 Piloten anzeigen (Liste bliebe sonst bei viel
// Flugbetrieb unübersichtlich).
const MAX_PILOTS_SHOWN = 10;

// WICHTIG (Fix 27.08.2026, nach Nutzer-Meldung "Piloten auf OGN
// sichtbar, aber nicht bei uns"): Die vorherige Höhen-Heuristik
// (MIN_AIRBORNE_ALTITUDE_M) hat echte, aber niedrig fliegende Piloten
// fälschlich rausgefiltert -- z.B. kurz nach dem Start. Ersetzt durch
// eine Geschwindigkeits-Schwelle, die deutlich zuverlässiger zwischen
// "fliegt" und "steht/liegt im Auto" unterscheidet.
//
// Geschwindigkeit steht in Feld 8 (km/h). Bis 26.12.2026 wurde hier
// Feld 7 gelesen -- das ist der Kurs in Grad (die zwei Beispiele, auf
// die sich die alte Zuordnung stützte, 0 und 103, waren Kurswinkel).
// Der Am-Boden-Filter war damit Zufall: Kurs unter 8 Grad = "am Boden".
const MIN_AIRBORNE_SPEED_KMH = 8;

// Nur Positionen, die höchstens 10 Minuten alt sind (Feld 6, wie die
// OGN-Karte selbst) -- siehe ognAgeSeconds().
const MAX_AGE_SECONDS = 10 * 60;

// Vario im Auto (auf Nutzerwunsch, 30.12.2026): gemessen am selben Tag ein
// "Gleitschirm" mit 76 km/h in 558 m, 3,6 km südlich von Grassau auf
// Talboden-Höhe, danach keine Position mehr. Unter 700 m und schneller als
// 55 km/h gilt ein Tracker deshalb nicht als Gleitschirm. Beide Schwellen
// sind gewählt, nicht gemessen: Der Talboden rund um Grassau liegt bei etwa
// 500-650 m, ein Schirm im Landeanflug ist langsam.
const PARAGLIDER_CAR_MIN_SPEED_KMH = 55;
const PARAGLIDER_CAR_MAX_ALT_M = 700;

// OGN-Abfrage (auf Nutzerwunsch, 30.12.2026; gemessen am selben Tag: 4 von
// 9 Abrufen hingen 25-30 s ohne Antwort): höchstens 8 s warten wie bei der
// Blaník-Abfrage, Ergebnis 30 s zwischenspeichern. Fällt OGN aus, gilt das
// letzte Ergebnis (höchstens 5 Minuten alt) mit nachgerechnetem Alter.
const PARAGLIDER_OGN_TIMEOUT_MS = 8000;
const PARAGLIDER_CACHE_SECONDS = 30;
const PARAGLIDER_STALE_MAX_SECONDS = 5 * 60;

// Koordinaten VERIFIZIERT (25.08.2026, geofinder.ch bzw. Wikipedia für
// Unterberghorn/Kössen) -- keine Schätzungen mehr.
const KNOWN_LAUNCH_SITES = [
  { name: "Hochfelln", lat: 47.762418, lon: 12.559310 },
  { name: "Kössen", lat: 47.620560, lon: 12.436110 },
  { name: "Wildkogel", lat: 47.406620, lon: 12.241720 },
  { name: "Hochplatte", lat: 47.750874, lon: 12.404959 },
  { name: "Kampenwand", lat: 47.755811, lon: 12.367497 },
  { name: "Hochgern", lat: 47.750351, lon: 12.515429 },
  { name: "Geigelstein", lat: 47.707740, lon: 12.334315 },
];

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function bearingDeg(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

// Zahl aus einem OGN-Feld; leeres Feld = unbekannt (nicht 0)
const ognNum = (v) => (v === undefined || String(v).trim() === "" ? NaN : Number(v));

// Alter einer OGN-Position in Sekunden. Feld 6 ("ddf") rechnet der OGN-
// Server selbst aus, unabhängig von jeder Zeitzone. Fehlt es, zählt die
// Uhrzeit aus Feld 5: Sie kommt in der Zeitzone, die die Abfrage mit "z"
// bestellt -- wir schicken z=0, also UTC.
//
// Vorgeschichte (Fix 26.12.2026, nach Nutzer-Meldung "zwei Gleitschirme in
// der Luft, aber nicht angezeigt"): Die Abfragen schickten z=2 (UTC+2) und
// rechneten mit Berliner Zeit. Im Sommer (MESZ = UTC+2) passte das zufällig
// -- daher die Diagnose vom 27.08.2026 "OGN liefert Berliner Zeit" --, seit
// der Zeitumstellung am 25.10.2026 lag jede Position eine Stunde "in der
// Zukunft" und wurde verworfen (gemessen: 15:06 UTC, OGN-Zeit 17:06).
function ognAgeSeconds(parts) {
  const ddf = ognNum(parts[6]);
  if (Number.isFinite(ddf) && ddf >= 0) return Math.round(ddf);
  const tm = String(parts[5] || "").match(/^(\d{2}):(\d{2}):(\d{2})$/);
  if (!tm) return null;
  const now = new Date();
  const nowSec = now.getUTCHours() * 3600 + now.getUTCMinutes() * 60 + now.getUTCSeconds();
  let age = nowSec - (Number(tm[1]) * 3600 + Number(tm[2]) * 60 + Number(tm[3]));
  if (age < -3600) age += 86400; // Mitternacht (Uhrzeit ohne Datum)
  return age;
}

function parseOgnMarkers(xml) {
  const rows = [];
  const matches = xml.match(/<m a="[^"]*"\/>/g) || [];

  for (const raw of matches) {
    const attr = raw.match(/a="([^"]*)"/);
    if (!attr) continue;

    const parts = attr[1].split(",");
    if (parts.length < 11) continue;

    const lat = ognNum(parts[0]);
    const lon = ognNum(parts[1]);
    const altitude = ognNum(parts[4]);
    const trackDeg = ognNum(parts[7]);
    const speedKmh = ognNum(parts[8]);
    const climbRate = ognNum(parts[9]);
    const typeCode = parseInt(parts[10], 10);

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    // Siehe Kommentar oben -- erfasst Typ 7 direkt und mit Flag-Bit (23).
    if (Number.isNaN(typeCode) || typeCode % 16 !== 7) continue;

    // WICHTIG (Fix 26.08.2026, nach Nutzer-Meldung: Piloten wurden
    // angezeigt, obwohl abends um 20 Uhr nachweislich niemand mehr in
    // der Luft war): OGN's eigenes "online/offline"-Flag (Parameter
    // "a") ist großzügiger als gedacht. Verlässlicher: das Alter JEDER
    // Position selbst prüfen und alles verwerfen, was nicht frisch ist.
    const ageSeconds = ognAgeSeconds(parts);
    if (ageSeconds == null || ageSeconds > MAX_AGE_SECONDS || ageSeconds < -60) continue;

    rows.push({
      lat,
      lon,
      callsign: parts[2] || parts[3] || "?",
      altitude: Number.isFinite(altitude) ? Math.round(altitude) : null,
      speedKmh: Number.isFinite(speedKmh) ? Math.round(speedKmh) : null,
      trackDeg: Number.isFinite(trackDeg) ? Math.round(trackDeg) : null,
      climbRate: Number.isFinite(climbRate) ? climbRate : null,
      receiver: parts[11] || null,
      ageSeconds,
    });
  }

  return rows;
}

/**
 * Liest die aktuelle Wassertemperatur der offiziellen bayerischen
 * Messstation "Stock / Chiemsee" (Gewässerkundlicher Dienst Bayern)
 * aus -- die Seite bietet keine JSON-API, nur eine HTML-Tabelle, daher
 * wird hier der jüngste Messwert per Regex herausgelesen. 30 Minuten
 * Edge-Cache, damit die Behördenseite nicht bei jedem Seitenaufruf neu
 * belastet wird (Messwerte ändern sich ohnehin nur alle 15 Min).
 * WICHTIG: fragiler als eine echte API -- bricht, falls die Behörde
 * die Seitenstruktur ändert. Bei Fehlschlag liefert die Funktion einen
 * klaren Fehler statt eines falschen Werts.
 */
/**
 * Liest aktuelle DWD-Unwetterwarnungen für den Landkreis Traunstein
 * (Grassau liegt darin) über den offiziellen ArcGIS-FeatureServer des
 * DWD aus. Filtert per Attribut (NAME_kreis) statt per Geometrie --
 * einfacher als Punkt-in-Polygon-Berechnung, auf Landkreis-Ebene
 * genau genug für unseren Zweck. 15 Minuten Edge-Cache (der Dienst
 * selbst aktualisiert laut eigener Doku alle 30 Minuten).
 * WICHTIG: noch nicht live gegen die echte API getestet (nur
 * Dokumentation/Schema geprüft) -- erster echter Test steht nach
 * Deploy noch aus.
 */
/**
 * Wandelt HTML in lesbaren Klartext um -- für Textberichte (DHV, DWD),
 * bei denen wir den eigentlichen Fließtext brauchen, nicht einzelne
 * Werte. Grob, aber für Fließtext-Extraktion ausreichend.
 */
function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/\r/g, "")
    .replace(/<br\s*\/?>/gi, "\n")
    // </pre>: der DWD-Segelflugbericht setzt Kopfzeilen in einzelne
    // <pre>-Blöcke, ohne Umbruch klebten sie aneinander ("Münchenam").
    .replace(/<\/(p|div|h[1-6]|li|tr|pre)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&auml;/g, "ä").replace(/&ouml;/g, "ö").replace(/&uuml;/g, "ü")
    .replace(/&Auml;/g, "Ä").replace(/&Ouml;/g, "Ö").replace(/&Uuml;/g, "Ü")
    .replace(/&szlig;/g, "ß")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Liest den DHV-Wettertext für die Nordalpen aus (Gleitschirm/Drachen-
 * Flugwetter, 2x täglich aktualisiert: morgens 7-8h, abends 18-19h).
 * Reiner Fließtext, kein JSON -- Extraktion zwischen der "Nordalpen"-
 * und der nächsten ("Südalpen"-)Überschrift. 3 Stunden Edge-Cache,
 * passend zur Aktualisierungsrate der Quelle.
 */
async function handleDhvNordalpen(request, env) {
  const cache = caches.default;
  const cacheKey = new Request(`${new URL(request.url).origin}/__rudi_cache/dhv-nordalpen-v2`, { method: "GET" });
  const cached = await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
    headers.set("X-RUDI-Cache", "HIT");
    return new Response(cached.body, { status: 200, headers });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch("https://www.dhv.de/wetter/dhv-wetter/", {
      headers: { "User-Agent": "R.U.D.I.-Dashboard/1.0", Accept: "text/html" }, signal: controller.signal,
    });
    if (!response.ok) throw new Error(`DHV returned HTTP ${response.status}`);
    const text = htmlToText(await response.text());

    const startIdx = text.indexOf("Nordalpen");
    const endIdx = text.indexOf("Südalpen", startIdx);
    if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) throw new Error("Could not locate Nordalpen section");
    const nordalpenText = text.slice(startIdx + "Nordalpen".length, endIdx).trim();

    const standMatch = text.match(/Stand:\s*([^\n]+)/);
    const nextMatch = text.match(/Nächste Aktualisierung:\s*([^\n]+)/);

    // Tag-für-Tag-Auswertung (auf Nutzerwunsch: immer alle Tage komplett).
    // Der Text wird an den Tagesüberschriften "Wochentag. Datum: Titel"
    // zerlegt; "Thermik:"- und "Wind:"-Zeilen sind optional (DHV lässt
    // sie bei späteren Tagen oft weg), alle übrigen Zeilen bilden die
    // vollständige Beschreibung.
    const headerPattern = /^(Mo|Di|Mi|Do|Fr|Sa|So)\.\s+(\d{2}\.\d{2}\.\d{4}):\s*(.+)$/gm;
    const headers = [...nordalpenText.matchAll(headerPattern)];
    const days = headers.map((m, i) => {
      const body = nordalpenText.slice(m.index + m[0].length, i + 1 < headers.length ? headers[i + 1].index : nordalpenText.length);
      const lines = body.split("\n").map((l) => l.trim()).filter(Boolean);
      const pick = (label) => {
        const line = lines.find((l) => l.startsWith(`${label}:`));
        return line ? line.slice(label.length + 1).trim() : null;
      };
      return {
        weekday: m[1], date: m[2], headline: m[3].trim(),
        description: lines.filter((l) => !/^(Thermik|Wind):/.test(l)).join(" "),
        thermik: pick("Thermik"),
        wind: pick("Wind"),
      };
    });

    const payload = {
      region: "Nordalpen",
      text: nordalpenText,
      days,
      stand: standMatch ? standMatch[1].trim() : null,
      naechsteAktualisierung: nextMatch ? nextMatch[1].trim() : null,
      source: "DHV (Deutscher Gleitschirm- und Drachenflugverband)",
      sourceUrl: "https://www.dhv.de/wetter/dhv-wetter/",
    };

    const result = jsonResponse(payload, 200, request, { "Cache-Control": "public, max-age=10800" });
    await cache.put(cacheKey, result.clone());
    return result;
  } catch (error) {
    logEvent("dhv_nordalpen_failed", { error: errorMessage(error) });
    return jsonResponse({ error: "DHV Nordalpen text unavailable", detail: errorMessage(error) }, 502, request);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Liest den DWD-Segelflugwetterbericht für Süddeutschland/Alpen aus
 * (3-Tages-Prognose der Luftfahrtberatungszentrale München, GAFOR-
 * Gebiete 71-84). Reiner Fließtext. 6 Stunden Edge-Cache (Quelle wird
 * laut DWD einmal täglich aktualisiert).
 */
async function handleDwdSegelflugwetter(request, env) {
  const cache = caches.default;
  const cacheKey = new Request(`${new URL(request.url).origin}/__rudi_cache/dwd-segelflugwetter`, { method: "GET" });
  const cached = await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
    headers.set("X-RUDI-Cache", "HIT");
    return new Response(cached.body, { status: 200, headers });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch("https://www.dwd.de/DE/fachnutzer/luftfahrt/teaser/luftsportberichte/fbdl60_edzm_node.html", {
      headers: { "User-Agent": "R.U.D.I.-Dashboard/1.0", Accept: "text/html" }, signal: controller.signal,
    });
    if (!response.ok) throw new Error(`DWD returned HTTP ${response.status}`);
    const text = htmlToText(await response.text());

    // Anker: Berichtstext beginnt bei "3-Tage-Prognose für Sichtflug",
    // endet meist bei der Unterschriftszeile ("Flugwetterzentrale"/
    // "Luftfahrtberatungszentrale ... /Hr" bzw. "/Fr"). Grosszügiger
    // Fallback auf feste Länge, falls die Endmarke nicht gefunden wird.
    const startIdx = text.indexOf("3-Tage-Prognose für Sichtflug");
    if (startIdx === -1) throw new Error("Could not locate Segelflugwetter report start");
    const afterStart = text.slice(startIdx);
    const endMatch = afterStart.match(/(Luftfahrtberatungszentrale|Flugwetterzentrale)[^\n]*\/(Hr|Fr)\.?/);
    const reportText = endMatch
      ? afterStart.slice(0, endMatch.index + endMatch[0].length).trim()
      : afterStart.slice(0, 4000).trim();

    const payload = {
      region: "Süddeutschland / Alpen (LBZ München)",
      text: reportText,
      source: "DWD (Deutscher Wetterdienst)",
      sourceUrl: "https://www.dwd.de/DE/fachnutzer/luftfahrt/teaser/luftsportberichte/fbdl60_edzm_node.html",
    };

    const result = jsonResponse(payload, 200, request, { "Cache-Control": "public, max-age=21600" });
    await cache.put(cacheKey, result.clone());
    return result;
  } catch (error) {
    logEvent("dwd_segelflugwetter_failed", { error: errorMessage(error) });
    return jsonResponse({ error: "DWD Segelflugwetter text unavailable", detail: errorMessage(error) }, 502, request);
  } finally {
    clearTimeout(timeout);
  }
}

async function handleWeatherWarnings(request, env) {
  const cache = caches.default;
  const cacheKey = new Request(
    `${new URL(request.url).origin}/__rudi_cache/warnings-traunstein`,
    { method: "GET" }
  );

  const cached = await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
    headers.set("X-RUDI-Cache", "HIT");
    return new Response(cached.body, { status: 200, headers });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const queryUrl = new URL("https://services2.arcgis.com/jUpNdisbWqRpMo35/ArcGIS/rest/services/aea519/FeatureServer/1/query");
    queryUrl.searchParams.set("where", "NAME_kreis='Traunstein'");
    queryUrl.searchParams.set("outFields", "EVENT,HEADLINE,DESCRIPTION,INSTRUCTION,SEVERITY,ONSET,EXPIRES,NAME_kreis");
    queryUrl.searchParams.set("returnGeometry", "false");
    queryUrl.searchParams.set("f", "json");

    const response = await fetch(queryUrl.toString(), {
      headers: { Accept: "application/json" }, signal: controller.signal,
    });
    if (!response.ok) throw new Error(`DWD ArcGIS returned HTTP ${response.status}`);
    const data = await response.json();
    if (data.error) throw new Error(`DWD ArcGIS error: ${data.error.message || "unknown"}`);

    const features = Array.isArray(data.features) ? data.features : [];
    const warnings = features
      .map((f) => f.attributes)
      .filter((a) => a && a.EVENT) // Leere Kreisumriss-Einträge ohne aktive Warnung überspringen
      .map((a) => ({
        event: a.EVENT,
        headline: a.HEADLINE,
        description: a.DESCRIPTION,
        instruction: a.INSTRUCTION,
        severity: a.SEVERITY,
        onset: a.ONSET,
        expires: a.EXPIRES,
      }));

    const payload = { kreis: "Traunstein", warnings, count: warnings.length };
    const result = jsonResponse(payload, 200, request, { "Cache-Control": "public, max-age=900" });
    await cache.put(cacheKey, result.clone());
    return result;
  } catch (error) {
    logEvent("weather_warnings_failed", { error: errorMessage(error) });
    return jsonResponse({ error: "Weather warnings unavailable", detail: errorMessage(error) }, 502, request);
  } finally {
    clearTimeout(timeout);
  }
}

// Pegel Stock / Chiemsee (GKD Bayern, Messstelle 18400503). Kennwerte laut
// GKD-Statistik 1907-2024 (gkd.bayern.de/en/lakes/waterlevel/inn/
// stock-18400503/statistics): Pegelnullpunkt 517,34 m NHN (DHHN2016),
// Mittelwasser 518,18 m (Winter 518,05 m, Sommer 518,30 m), höchster
// Stand 519,98 m am 03.06.2013.
const CHIEMSEE_GAUGE = {
  station: "Stock / Chiemsee",
  pnpM: 517.34,
  mwM: 518.18,
  mwPeriod: "1907–2024",
  hhwM: 519.98,
  hhwDate: "03.06.2013",
  url: "https://www.gkd.bayern.de/de/seen/wasserstand/inn/stock-18400503/messwerte",
  daysUrl: "https://www.gkd.bayern.de/de/seen/wasserstand/inn/stock-18400503/jahreswerte",
  statsUrl: "https://www.gkd.bayern.de/en/lakes/waterlevel/inn/stock-18400503/statistics",
};

// Liest die Messwert-Tabelle der GKD-Seite: Datum + Uhrzeit, danach die
// erste Zelle, die nur eine Zahl enthält. Seen führt der GKD in m NHN
// (z. B. 517,89); falls die Seite stattdessen cm über Pegelnull zeigt,
// wird umgerechnet. Werte außerhalb 515-522 m gelten als Lesefehler.
function parseChiemseeWaterLevel(html) {
  const pattern = /(\d{2})\.(\d{2})\.(\d{4})\s*(\d{2}):(\d{2})[^<]*<[\s\S]{0,200}?>\s*(\d{1,3}(?:,\d{1,3})?)[^<\d]{0,12}</g;
  const seen = new Set();
  const readings = [];
  for (const m of html.matchAll(pattern)) {
    const [, dd, mo, yyyy, hh, mi, value] = m;
    const measuredAt = `${dd}.${mo}.${yyyy} ${hh}:${mi}`;
    if (seen.has(measuredAt)) continue;
    const raw = Number(value.replace(",", "."));
    if (!Number.isFinite(raw)) continue;
    const levelM = raw >= 400 ? raw : CHIEMSEE_GAUGE.pnpM + raw / 100;
    if (levelM < 515 || levelM > 522) continue;
    seen.add(measuredAt);
    // Zeitstempel nur für Abstände zwischen Messungen (Ortszeit der Seite)
    readings.push({ measuredAt, ts: Date.UTC(+yyyy, +mo - 1, +dd, +hh, +mi), levelM: Math.round(levelM * 100) / 100, unit: raw >= 400 ? "m NHN" : "cm" });
  }
  return readings.sort((a, b) => b.ts - a.ts);
}

// Tageswerte der letzten Tage (GKD-Seite "Jahreswerte", Aufbau wie bei der
// Wassertemperatur: Datum, Mittel, Max, Min). Gemessen am 21.12.2026: die
// Messwerte-Seite zeigt nur die letzten ~2 Stunden, die Jahreswerte-Seite
// 7 Tage. Spaltenreihenfolge egal: kleinster Wert = Min, größter = Max.
function parseChiemseeLevelDays(html) {
  const pattern = /(\d{2}\.\d{2}\.\d{4})[\s\S]{1,100}?(\d{3},\d{1,3})[\s\S]{1,60}?(\d{3},\d{1,3})[\s\S]{1,60}?(\d{3},\d{1,3})/g;
  const days = new Map();
  for (const m of html.matchAll(pattern)) {
    const vals = [m[2], m[3], m[4]].map((v) => Number(v.replace(",", "."))).sort((a, b) => a - b);
    if (days.has(m[1]) || !vals.every((v) => v >= 515 && v <= 522)) continue;
    const [dd, mo, yyyy] = m[1].split(".").map(Number);
    days.set(m[1], { date: m[1], ts: Date.UTC(yyyy, mo - 1, dd), minM: vals[0], meanM: vals[1], maxM: vals[2] });
  }
  return [...days.values()].sort((a, b) => a.ts - b.ts);
}

async function fetchGkdHtml(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { headers: { "User-Agent": "R.U.D.I.-Dashboard/1.0", Accept: "text/html" }, signal: controller.signal });
    if (!response.ok) throw new Error(`GKD Bayern returned HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

async function handleChiemseeWaterLevel(request, env) {
  const debug = new URL(request.url).searchParams.get("debug") === "1";
  const cache = caches.default;
  const cacheKey = new Request(`${new URL(request.url).origin}/__rudi_cache/chiemsee-waterlevel`, { method: "GET" });
  if (!debug) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const headers = new Headers(cached.headers);
      Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
      headers.set("X-RUDI-Cache", "HIT");
      return new Response(cached.body, { status: 200, headers });
    }
  }

  let html = "";
  try {
    const [main, daysPage] = await Promise.allSettled([fetchGkdHtml(CHIEMSEE_GAUGE.url), fetchGkdHtml(CHIEMSEE_GAUGE.daysUrl)]);
    if (main.status === "rejected") throw main.reason;
    html = main.value;
    const readings = parseChiemseeWaterLevel(html);
    if (!readings.length) throw new Error("Could not find water level values in page");

    const latest = readings[0];
    // Tageswerte (7 Tage); ohne sie nur die kurze Reihe der Messwerte-Seite
    const days = daysPage.status === "fulfilled" ? parseChiemseeLevelDays(daysPage.value) : [];
    const today = latest.measuredAt.slice(0, 10);
    const yesterday = [...days].reverse().find((d) => d.date !== today) || null;
    // Änderung: gegenüber dem gestrigen Tagesmittel (gemessen); fehlt es,
    // gegenüber der ältesten Messung der Messwerte-Seite.
    const ref = readings[readings.length - 1];
    const refHours = Math.round((latest.ts - ref.ts) / 3600e3);
    const change = yesterday
      ? { cm: Math.round((latest.levelM - yesterday.meanM) * 100), label: "gegenüber gestern (Tagesmittel)", hours: null }
      : refHours > 0 ? { cm: Math.round((latest.levelM - ref.levelM) * 100), label: `in ${refHours} h`, hours: refHours } : null;
    // Verlauf: volle Stunden, älteste zuerst, höchstens 7 Tage
    const history = readings
      .filter((r) => r.measuredAt.endsWith(":00") && latest.ts - r.ts <= 7 * 86400e3)
      .reverse()
      .map(({ measuredAt, levelM }) => ({ measuredAt, levelM }));

    const payload = {
      station: CHIEMSEE_GAUGE.station,
      levelM: latest.levelM,
      measuredAt: latest.measuredAt,
      cmAbovePnp: Math.round((latest.levelM - CHIEMSEE_GAUGE.pnpM) * 100),
      changeCm: change ? change.cm : null,
      changeLabel: change ? change.label : null,
      changeHours: change ? change.hours : null,
      meanM: CHIEMSEE_GAUGE.mwM,
      meanPeriod: CHIEMSEE_GAUGE.mwPeriod,
      diffMeanCm: Math.round((latest.levelM - CHIEMSEE_GAUGE.mwM) * 100),
      pnpM: CHIEMSEE_GAUGE.pnpM,
      highestM: CHIEMSEE_GAUGE.hhwM,
      highestDate: CHIEMSEE_GAUGE.hhwDate,
      history,
      days: days.map(({ ts, ...d }) => d),
      pageUnit: latest.unit,
      source: "Gewässerkundlicher Dienst Bayern",
      sourceUrl: CHIEMSEE_GAUGE.url,
      statsUrl: CHIEMSEE_GAUGE.statsUrl,
    };
    if (debug) payload.debug = { readings: readings.length, first: readings.slice(0, 3), days: days.length, daysError: daysPage.status === "rejected" ? errorMessage(daysPage.reason) : null };
    const result = jsonResponse(payload, 200, request, { "Cache-Control": "public, max-age=1800" });
    if (!debug) await cache.put(cacheKey, result.clone());
    return result;
  } catch (error) {
    logEvent("chiemsee_waterlevel_failed", { error: errorMessage(error) });
    const body = { error: "Water level unavailable", detail: errorMessage(error) };
    // Prüfansicht: Ausschnitt der (öffentlichen) GKD-Seite, um den Parser
    // an eine geänderte Tabelle anzupassen
    if (debug && html) {
      const at = Math.max(0, html.search(/Wasserstand|Messwerte|<table/i));
      body.snippet = htmlToText(html.slice(at, at + 6000)).replace(/\n{2,}/g, "\n").slice(0, 1500);
    }
    return jsonResponse(body, 502, request);
  }
}

async function handleChiemseeWaterTemp(request, env) {
  const cache = caches.default;
  const cacheKey = new Request(
    `${new URL(request.url).origin}/__rudi_cache/chiemsee-watertemp`,
    { method: "GET" }
  );

  const cached = await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
    headers.set("X-RUDI-Cache", "HIT");
    return new Response(cached.body, { status: 200, headers });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(
      "https://www.gkd.bayern.de/de/seen/wassertemperatur/inn/stock-18400503/messwerte",
      { headers: { "User-Agent": "R.U.D.I.-Dashboard/1.0", Accept: "text/html" }, signal: controller.signal }
    );
    if (!response.ok) throw new Error(`GKD Bayern returned HTTP ${response.status}`);
    const html = await response.text();

    // Sucht ALLE Datum+Uhrzeit+Wert-Kombinationen (nicht nur die erste)
    // für einen Verlauf, nicht nur den aktuellsten Messwert. "g"-Flag
    // + matchAll statt einzelnem match().
    const rowPattern = /(\d{2}\.\d{2}\.\d{4})\s*(\d{2}:\d{2})\s*Uhr[\s\S]{1,200}?(\d{1,2},\d)/g;
    const matches = [...html.matchAll(rowPattern)];
    if (!matches.length) throw new Error("Could not find water temperature value in page");

    const readings = matches.map((m) => {
      const [, dateStr, timeStr, tempStr] = m;
      return { measuredAt: `${dateStr} ${timeStr}`, temperatureC: Number(tempStr.replace(",", ".")) };
    }).filter((r) => Number.isFinite(r.temperatureC));

    if (!readings.length) throw new Error("Parsed temperature values are not valid numbers");

    // Seite listet neueste zuerst -- für einen Verlaufsgraph
    // chronologisch (älteste zuerst) sinnvoller. Auf die letzten 24
    // Werte begrenzt (bei 15-Min-Takt der Station ~6 Stunden).
    const history = readings.slice(0, 24).reverse();
    const latest = readings[0];

    const payload = {
      station: "Stock / Chiemsee",
      temperatureC: latest.temperatureC,
      measuredAt: latest.measuredAt,
      history,
      source: "Gewässerkundlicher Dienst Bayern",
      sourceUrl: "https://www.gkd.bayern.de/de/seen/wassertemperatur/inn/stock-18400503/messwerte",
    };

    const result = jsonResponse(payload, 200, request, { "Cache-Control": "public, max-age=1800" });
    await cache.put(cacheKey, result.clone());
    return result;
  } catch (error) {
    logEvent("chiemsee_watertemp_failed", { error: errorMessage(error) });
    return jsonResponse({ error: "Water temperature unavailable", detail: errorMessage(error) }, 502, request);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Liest Tageswerte der Chiemsee-Wassertemperatur seit 1. Januar aus
 * der "Jahresgrafik"-Unterseite (andere Tabellenstruktur als die
 * 15-Minuten-Werte: Datum + Tagesmittel + Tagesmaximum + Tagesminimum).
 * Für einen Monate-/Saison-Trend statt nur der letzten paar Stunden.
 * 6 Stunden Edge-Cache -- Tageswerte ändern sich ohnehin nur einmal
 * täglich.
 */
async function handleChiemseeWaterTempHistory(request, env) {
  const cache = caches.default;
  const cacheKey = new Request(
    `${new URL(request.url).origin}/__rudi_cache/chiemsee-watertemp-history`,
    { method: "GET" }
  );

  const cached = await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
    headers.set("X-RUDI-Cache", "HIT");
    return new Response(cached.body, { status: 200, headers });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(
      "https://www.gkd.bayern.de/de/seen/wassertemperatur/inn/stock-18400503/jahreswerte",
      { headers: { "User-Agent": "R.U.D.I.-Dashboard/1.0", Accept: "text/html" }, signal: controller.signal }
    );
    if (!response.ok) throw new Error(`GKD Bayern returned HTTP ${response.status}`);
    const html = await response.text();

    // Zeilenformat: Datum, Mittelwert, Maximum, Minimum -- alle als
    // deutsche Kommazahlen, mit beliebigen HTML-Tags dazwischen.
    const rowPattern = /(\d{2}\.\d{2}\.\d{4})[\s\S]{1,100}?(\d{1,2},\d)[\s\S]{1,60}?(\d{1,2},\d)[\s\S]{1,60}?(\d{1,2},\d)/g;
    const matches = [...html.matchAll(rowPattern)];
    if (!matches.length) throw new Error("Could not find water temperature history in page");

    const readings = matches.map((m) => ({
      date: m[1],
      meanC: Number(m[2].replace(",", ".")),
      maxC: Number(m[3].replace(",", ".")),
      minC: Number(m[4].replace(",", ".")),
    })).filter((r) => Number.isFinite(r.meanC));

    if (!readings.length) throw new Error("Parsed temperature history values are not valid numbers");

    // Seite listet neueste zuerst -- für einen Verlaufsgraph
    // chronologisch sinnvoller (älteste zuerst).
    const history = readings.reverse();

    const payload = {
      station: "Stock / Chiemsee",
      history,
      source: "Gewässerkundlicher Dienst Bayern",
      sourceUrl: "https://www.gkd.bayern.de/de/seen/wassertemperatur/inn/stock-18400503/jahreswerte",
    };

    const result = jsonResponse(payload, 200, request, { "Cache-Control": "public, max-age=21600" });
    await cache.put(cacheKey, result.clone());
    return result;
  } catch (error) {
    logEvent("chiemsee_watertemp_history_failed", { error: errorMessage(error) });
    return jsonResponse({ error: "Water temperature history unavailable", detail: errorMessage(error) }, 502, request);
  } finally {
    clearTimeout(timeout);
  }
}

async function handleParagliders(request, env) {
  const debug = new URL(request.url).searchParams.get("debug") === "1";

  const latDelta = PARAGLIDER_RADIUS_KM / 111;
  const lonDelta = PARAGLIDER_RADIUS_KM / (111 * Math.cos((GRASSAU_CENTER.lat * Math.PI) / 180));

  const latMax = GRASSAU_CENTER.lat + latDelta;
  const latMin = GRASSAU_CENTER.lat - latDelta;
  const lonMax = GRASSAU_CENTER.lon + lonDelta;
  const lonMin = GRASSAU_CENTER.lon - lonDelta;

  // WICHTIG (Fix 25.08.2026, nach Nutzer-Meldung "sehe die Piloten
  // nicht auf live.glidernet.org"): a=0 statt a=1 -- der Parameter "a"
  // steuert laut OGN-API-Doku, ob auch OFFLINE-Tracker mitgeliefert
  // werden. Mit a=1 zeigten wir vermutlich veraltete/nicht mehr aktive
  // Tracker, die die echte Live-Karte korrekt ausblendet.
  // z=0: Uhrzeiten in UTC (z ist der Zeitzonen-Versatz in Stunden, siehe
  // ognAgeSeconds -- bis 26.12.2026 stand hier z=2).
  const url = `http://live.glidernet.org/lxml.php?a=0&b=${latMax}&c=${latMin}&d=${lonMax}&e=${lonMin}&z=0`;

  // Zwischenspeicher (siehe PARAGLIDER_CACHE_SECONDS): frisch für alle
  // Seiten, "last" als Ersatz, wenn OGN hängt. Die Diagnose fragt immer live.
  const freshKey = new Request("https://rudi-cache.internal/ogn/paragliders/v1");
  const lastKey = new Request("https://rudi-cache.internal/ogn/paragliders/last/v1");
  if (!debug) {
    try {
      const hit = await caches.default.match(freshKey);
      if (hit) return jsonResponse(await hit.json(), 200, request);
    } catch {}
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PARAGLIDER_OGN_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "text/xml",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`OGN HTTP ${response.status}`);
    }

    const xml = await response.text();

    // Diagnose-Zahlen VOR jeder eigenen Filterung -- damit sichtbar
    // wird, ob OGN selbst schon nichts liefert (dann ist's a=0 oder
    // die Bounding Box) oder ob unsere eigenen Filter (Typ/Frische/
    // Geschwindigkeit) zu viel aussieben.
    const rawMarkerCount = (xml.match(/<m a="[^"]*"\/>/g) || []).length;
    const paragliderCandidates = (xml.match(/<m a="[^"]*"\/>/g) || [])
      .map((raw) => {
        const attr = raw.match(/a="([^"]*)"/);
        if (!attr) return null;
        const parts = attr[1].split(",");
        const typeCode = parseInt(parts[10], 10);
        if (Number.isNaN(typeCode) || typeCode % 16 !== 7) return null;
        return {
          timeStrUtc: parts[5] || null,
          ageSecondsRaw: parts[6] || null,
          trackRaw: parts[7] || null,
          speedRaw: parts[8] || null,
          altitude: parts[4] || null,
        };
      })
      .filter(Boolean);

    const parsed = parseOgnMarkers(xml);

    // Nochmal hart auf den Radius filtern -- die Bounding Box ist ein
    // Rechteck, das an den Ecken über den eigentlichen Kreis hinausragt.
    const inRadius = parsed
      .map((p) => ({
        ...p,
        distanceKm: Math.round(haversineKm(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, p.lat, p.lon) * 10) / 10,
        bearingDeg: Math.round(bearingDeg(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, p.lat, p.lon)),
      }))
      .filter((p) => p.distanceKm <= PARAGLIDER_RADIUS_KM);
    // "Am Boden" rausfiltern: über Geschwindigkeit statt Höhe (siehe
    // ausführlicher Hinweis bei MIN_AIRBORNE_SPEED_KMH oben) -- ein
    // geparkter/liegender Tracker zeigt ~0 km/h, ein tatsächlich
    // fliegender Gleitschirm so gut wie nie, selbst kurz nach dem
    // Start. speedKmh == null (Feld fehlt/unklar) wird NICHT
    // ausgeschlossen, um bei fehlendem Wert nicht versehentlich
    // echte Piloten rauszuwerfen.
    const airborne = inRadius.filter((p) => p.speedKmh == null || p.speedKmh >= MIN_AIRBORNE_SPEED_KMH);
    // Vario im Auto: Autotempo am Talboden (siehe PARAGLIDER_CAR_MIN_SPEED_KMH)
    const isCar = (p) => p.speedKmh != null && p.speedKmh > PARAGLIDER_CAR_MIN_SPEED_KMH &&
      p.altitude != null && p.altitude < PARAGLIDER_CAR_MAX_ALT_M;
    const pilots = airborne
      .filter((p) => !isCar(p))
      // Nächste zuerst (nicht mehr nach Höhe sortiert), dann auf die
      // angefragten Top 10 begrenzen.
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, MAX_PILOTS_SHOWN);

    const body = {
      center: GRASSAU_CENTER,
      radiusKm: PARAGLIDER_RADIUS_KM,
      launchSites: KNOWN_LAUNCH_SITES,
      pilots,
      fetchedAt: new Date().toISOString(),
    };
    try {
      const cached = (maxAge) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${maxAge}` } });
      await caches.default.put(freshKey, cached(PARAGLIDER_CACHE_SECONDS));
      await caches.default.put(lastKey, cached(PARAGLIDER_STALE_MAX_SECONDS));
    } catch {}

    return jsonResponse(
      {
        ...body,
        ...(debug && {
          debug: {
            rawMarkerCountFromOgn: rawMarkerCount,
            afterTypeCodeFilter: paragliderCandidates.length,
            paragliderCandidateRawValues: paragliderCandidates,
            currentServerTimeUtc: new Date().toISOString(),
            afterAllOwnFilters_beforeRadius: parsed.length,
            afterRadiusFilter: inRadius.length,
            afterGroundFilter: airborne.length,
            carFiltered: airborne.filter(isCar).map((p) => ({ callsign: p.callsign, speedKmh: p.speedKmh, altitude: p.altitude, distanceKm: p.distanceKm })),
            queryUrl: url,
          },
        }),
      },
      200,
      request
    );
  } catch (error) {
    // OGN hängt oder liefert einen Fehler: letztes gutes Ergebnis, sofern
    // höchstens 5 Minuten alt; das Alter jeder Position wird nachgerechnet,
    // was dann älter als 10 Minuten ist, fällt weg
    try {
      const last = await caches.default.match(lastKey);
      if (last) {
        const prev = await last.json();
        const staleSeconds = Math.max(0, Math.round((Date.now() - Date.parse(prev.fetchedAt)) / 1000));
        if (Number.isFinite(staleSeconds) && staleSeconds <= PARAGLIDER_STALE_MAX_SECONDS) {
          const pilots = (prev.pilots || [])
            .map((p) => ({ ...p, ageSeconds: (p.ageSeconds ?? 0) + staleSeconds }))
            .filter((p) => p.ageSeconds <= MAX_AGE_SECONDS);
          return jsonResponse({ ...prev, pilots, stale: true, staleSeconds, staleReason: errorMessage(error) }, 200, request);
        }
      }
    } catch {}
    return jsonResponse(
      { error: "OGN nicht erreichbar", detail: errorMessage(error) },
      502,
      request
    );
  } finally {
    clearTimeout(timer);
  }
}

async function handleHolfuy(request, env) {
  if (!env.HOLFUY_KEY) {
    return jsonResponse(
      { error: "HOLFUY_KEY is not configured" },
      503,
      request
    );
  }

  const cache = caches.default;
  const cacheKey = new Request(
    `${new URL(request.url).origin}/__rudi_cache/holfuy`,
    { method: "GET" }
  );

  const cached = await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
    headers.set("X-RUDI-Cache", "HIT");
    return new Response(cached.body, { status: 200, headers });
  }

  const results = await Promise.all(
    HOLFUY_STATIONS.map(async (station) => {
      try {
        const url = `https://api.holfuy.com/live/?s=${station.id}&pw=${env.HOLFUY_KEY}&m=JSON&tu=C&su=km%2Fh`;
        const response = await fetch(url, {
          headers: { Accept: "application/json" },
        });

        if (!response.ok) {
          return { ...station, error: `HTTP ${response.status}` };
        }

        const data = await response.json();
        return {
          ...station,
          wind: data.wind?.speed ?? null,
          gust: data.wind?.gust ?? null,
          direction: data.wind?.direction ?? null,
          temperature: data.temperature ?? null,
          dateTime: data.dateTime ?? null,
        };
      } catch (error) {
        return { ...station, error: errorMessage(error) };
      }
    })
  );

  const payload = { stations: results, fetchedAt: new Date().toISOString() };

  const cacheResponse = new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      // Holfuy-Stationen senden minütlich -- 60s Cache reicht, schont
      // aber unnötige Mehrfachabrufe bei mehreren Seitenaufrufen.
      "Cache-Control": "public, max-age=60",
    },
  });

  await cache.put(cacheKey, cacheResponse.clone());

  const headers = new Headers(cacheResponse.headers);
  Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
  headers.set("X-RUDI-Cache", "MISS");

  return new Response(cacheResponse.body, { status: 200, headers });
}

/* =========================================================
   LAWINENLAGEBERICHT BAYERN (CAAML) FOR R.U.D.I. -- SNOW PAGE

   Additiv. Holt den offiziellen CAAML-XML-Lagebericht des
   Lawinenwarndienst Bayern und extrahiert die Gefahrenstufe für die
   Region "Chiemgauer Alpen" (bzw. Ost/West, falls die Region seit der
   10er-Unterteilung getrennt geführt wird).

   Quelle: https://static.lawinen-warnung.eu/bulletins/latest/DE-BY_de.xml
   (offiziell verlinkt von lawinenwarndienst.bayern.de/presse/)

   WICHTIG -- ehrlicher Hinweis: Nur in der Wintersaison (ca. Dezember
   bis April) mit echten Daten befüllt. Außerhalb der Saison liefert
   die Quelle 404 -- das wird hier sauber als "keine aktuelle
   Warnung/Saison beendet" behandelt, nicht als Fehler.

   Der genaue Regionsname/-code in der XML-Datei wurde nie live
   verifiziert (Quelle war beim Bau dieses Codes 404, außerhalb der
   Saison) -- die Suchbegriffe unten ("Chiemgau") sind ein plausibler
   Best-Guess nach dem CAAML/EAWS-Standard, sollten aber beim ersten
   Live-Test in der nächsten Wintersaison verifiziert werden.
   ========================================================= */

// Quellen (seit Dezember 2026 umgestellt, die alte XML-Adresse liefert
// nichts mehr): Lageberichte im CAAMLv6-JSON-Format über den
// EAWS-Verteiler von avalanche.report -- Bayern als Tagesdatei, Tirol
// (Euregio) als "latest". Beide deutschsprachig.
const AVALANCHE_BY_URL = (date) => `https://static.avalanche.report/eaws_bulletins/${date}/${date}-DE-BY.de.json`;
const AVALANCHE_TIROL_URL = "https://static.avalanche.report/bulletins/latest/AT-07_de_CAAMLv6.json";
// Regionen rund um Grassau: Chiemgauer Alpen West (Hochplatte,
// Kampenwand, Hochgern, Hochfelln), Ost (Winklmoos, Unternberg) und
// auf Tiroler Seite Kaisergebirge/Waidringer Alpen (Kössen, Unterberg).
const AVALANCHE_REGION_IDS = [
  { id: "DE-BY-51", name: "Chiemgauer Alpen West", link: "https://lawinenwarndienst.bayern.de/" },
  { id: "DE-BY-52", name: "Chiemgauer Alpen Ost", link: "https://lawinenwarndienst.bayern.de/" },
  { id: "AT-07-06", name: "Kaisergebirge – Waidringer Alpen", link: "https://lawinen.report/bulletin/latest" },
];
const DANGER_LEVEL = { low: 1, moderate: 2, considerable: 3, high: 4, very_high: 5 };
const AVALANCHE_PROBLEM_DE = {
  new_snow: "Neuschnee",
  wind_slab: "Triebschnee",
  persistent_weak_layers: "Altschnee",
  wet_snow: "Nassschnee",
  gliding_snow: "Gleitschnee",
  cornices: "Wechten",
  favourable_situation: "Günstige Situation",
  no_distinct_avalanche_problem: "Kein ausgeprägtes Lawinenproblem",
};
const TENDENCY_DE = { increasing: "zunehmend", steady: "gleichbleibend", decreasing: "abnehmend" };

function berlinDateOffset(days) {
  const d = new Date(Date.now() + days * 86400000);
  return d.toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
}

async function fetchJsonOrNull(url) {
  const response = await fetch(url, { headers: { Accept: "application/json" }, cf: { cacheTtl: 0 } });
  if (!response.ok) return null;
  return response.json();
}

function elevationLabel(elevation) {
  if (!elevation) return null;
  const fmt = (v) => (v === "treeline" ? "Waldgrenze" : `${v} m`);
  if (elevation.lowerBound && elevation.upperBound) return `${fmt(elevation.lowerBound)}–${fmt(elevation.upperBound)}`;
  if (elevation.lowerBound) return `über ${fmt(elevation.lowerBound)}`;
  if (elevation.upperBound) return `unter ${fmt(elevation.upperBound)}`;
  return null;
}

function summarizeBulletin(bulletin, region) {
  const ratings = (bulletin.dangerRatings || []).map((d) => ({
    level: DANGER_LEVEL[d.mainValue] ?? null,
    elevation: elevationLabel(d.elevation),
    period: d.validTimePeriod || "all_day",
  })).filter((d) => d.level);
  const tendency = Array.isArray(bulletin.tendency) ? bulletin.tendency[0] : null;
  return {
    id: region.id,
    name: region.name,
    link: region.link,
    maxLevel: ratings.length ? Math.max(...ratings.map((d) => d.level)) : null,
    ratings,
    problems: (bulletin.avalancheProblems || []).map((p) => ({
      type: p.problemType,
      label: AVALANCHE_PROBLEM_DE[p.problemType] || p.problemType,
      aspects: p.aspects || [],
      elevation: elevationLabel(p.elevation),
      period: p.validTimePeriod || "all_day",
    })),
    highlights: bulletin.highlights || bulletin.avalancheActivity?.highlights || null,
    activity: bulletin.avalancheActivity?.comment || null,
    snowpack: bulletin.snowpackStructure?.comment || null,
    tendency: tendency ? { type: TENDENCY_DE[tendency.tendencyType] || null, text: tendency.highlights || tendency.comment || null } : null,
    validFrom: bulletin.validTime?.startTime || null,
    validTo: bulletin.validTime?.endTime || null,
    published: bulletin.publicationTime || null,
    provider: bulletin.source?.provider?.name || (region.id.startsWith("AT-07") ? "Lawinenwarndienst Tirol" : "Lawinenwarndienst Bayern"),
  };
}

async function handleAvalanche(request, env) {
  const cache = caches.default;
  const cacheKey = new Request(`${new URL(request.url).origin}/__rudi_cache/avalanche-v2`, { method: "GET" });
  const cached = await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
    headers.set("X-RUDI-Cache", "HIT");
    return new Response(cached.body, { status: 200, headers });
  }

  let payload;
  try {
    // Bayern veröffentlicht am Nachmittag schon die Datei für morgen --
    // die jüngste vorhandene Tagesdatei nehmen.
    let bavaria = null;
    for (const offset of [1, 0, -1]) {
      bavaria = await fetchJsonOrNull(AVALANCHE_BY_URL(berlinDateOffset(offset))).catch(() => null);
      if (bavaria?.bulletins?.length) break;
    }
    const tirol = await fetchJsonOrNull(AVALANCHE_TIROL_URL).catch(() => null);
    const all = [...(bavaria?.bulletins || []), ...(tirol?.bulletins || [])];
    const regions = AVALANCHE_REGION_IDS.map((region) => {
      const bulletin = all.find((b) => (b.regions || []).some((r) => r.regionID === region.id));
      return bulletin ? summarizeBulletin(bulletin, region) : null;
    }).filter(Boolean);

    const west = regions.find((r) => r.id === "DE-BY-51");
    payload = regions.length
      ? {
          available: Boolean(west?.maxLevel),
          // Rückwärtskompatibel (snow.html, Übersicht): eine Stufe für
          // Chiemgauer Alpen West, jeweils die höchste des Tages.
          dangerLevel: west?.maxLevel ?? null,
          region: "Chiemgauer Alpen West",
          regions,
          source: "Lawinenwarndienst Bayern / Lawinenwarndienst Tirol (EAWS, avalanche.report)",
        }
      : { available: false, reason: "Kein aktueller Lagebericht (evtl. außerhalb der Saison)", region: "Chiemgauer Alpen", regions: [] };
  } catch (error) {
    payload = { available: false, reason: errorMessage(error), region: "Chiemgauer Alpen", regions: [] };
  }

  const cacheResponse = new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=900" },
  });
  await cache.put(cacheKey, cacheResponse.clone());
  const headers = new Headers(cacheResponse.headers);
  Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
  headers.set("X-RUDI-Cache", "MISS");
  return new Response(cacheResponse.body, { status: 200, headers });
}

/**
 * GET /snow/stations -- Messstationen im Umkreis von 45 km um Grassau
 * (offenes Stationsnetz von avalanche.report: LWD Tirol, Hydrografischer
 * Dienst Tirol u. a.). HS = Schneehöhe, HSD24 = Schneehöhendifferenz
 * 24 h (Neuschnee), LT = Lufttemperatur, WG/WR/WG_BOE = Wind.
 */
const SNOW_STATIONS_URL = "https://static.avalanche.report/weather_stations/stations.geojson";
async function handleSnowStations(request, env) {
  const cache = caches.default;
  const cacheKey = new Request(`${new URL(request.url).origin}/__rudi_cache/snow-stations`, { method: "GET" });
  const cached = await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
    return new Response(cached.body, { status: 200, headers });
  }
  let payload;
  try {
    const data = await fetchJsonOrNull(SNOW_STATIONS_URL);
    if (!data?.features) throw new Error("Stationsdaten nicht verfügbar");
    const num = (v) => (Number.isFinite(Number(v)) && v !== null ? Number(v) : null);
    const stations = data.features.map((f) => {
      const [lon, lat, elevation] = f.geometry?.coordinates || [];
      const p = f.properties || {};
      return {
        name: p.name,
        lat, lon, elevation: num(elevation),
        distanceKm: Math.round(haversineKm(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, lat, lon) * 10) / 10,
        region: p["LWD-Region"] || null,
        snowCm: num(p.HS),
        newSnow24Cm: num(p.HSD24),
        newSnow48Cm: num(p.HSD48),
        tempC: num(p.LT),
        windKmh: num(p.WG),
        gustKmh: num(p.WG_BOE),
        windDirDeg: num(p.WR),
        time: p.date || null,
        operator: p.operator || null,
      };
    })
      .filter((s) => Number.isFinite(s.distanceKm) && s.distanceKm <= 45)
      .filter((s) => s.snowCm !== null || s.windKmh !== null)
      .sort((a, b) => a.distanceKm - b.distanceKm);
    payload = { available: stations.length > 0, stations, source: "avalanche.report (LWD Tirol u. a.)" };
  } catch (error) {
    payload = { available: false, reason: errorMessage(error), stations: [] };
  }
  const cacheResponse = new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=900" },
  });
  await cache.put(cacheKey, cacheResponse.clone());
  const headers = new Headers(cacheResponse.headers);
  Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
  return new Response(cacheResponse.body, { status: 200, headers });
}

/* =========================================================
   TRAININGS-AUSWERTUNG FUER R.U.D.I. -- TRAINING.HTML

   Additiv. Zeigt eigene Rad-Aktivitaeten aus intervals.icu:
   Wochen-/Monatsbilanz, letzte Fahrten, Jahresziel-Fortschritt und
   Trendvergleich.

   WARUM INTERVALS.ICU STATT STRAVA: Strava verlangt OAuth mit
   ablaufenden Tokens und Browser-Autorisierung. intervals.icu bietet
   dieselben Daten (es synchronisiert u.a. von Strava/Garmin) hinter
   einem simplen API-Key -- kein Token-Ablauf, keine Erneuerungslogik,
   nichts, was nach sechs Stunden still kaputtgeht.

   EINMALIGE EINRICHTUNG:
   1. intervals.icu -> Settings -> ganz unten "Developer Settings"
      -> API-Key erzeugen
   2. Athlete-ID steht auf derselben Seite (Format: i12345)
   3. Beides als Cloudflare-Secrets hinterlegen:
      INTERVALS_API_KEY, INTERVALS_ATHLETE_ID

   VERIFIZIERT (24.08.2026, offizielle API-Doku):
     Basis:  https://intervals.icu/api/v1
     Auth:   Header "Authorization: ApiKey API_KEY:<key>"
     Abruf:  /athlete/{id}/activities?oldest=JJJJ-MM-TT&newest=JJJJ-MM-TT
   NICHT verifiziert: die exakten Feldnamen der Antwort. Sie folgen
   der Strava-Konvention (distance, moving_time, total_elevation_gain,
   start_date_local, type), da intervals.icu von dort synchronisiert --
   getestet wurde das hier aber nicht. Falls Werte auf 0 stehen,
   zuerst /training aufrufen und die Rohantwort pruefen.

   Daten werden 20 Minuten in KV zwischengespeichert -- das Display
   aktualisiert ohnehin nur alle 15 Minuten (Lehre aus dem
   adsb.lol-429-Problem: nicht oefter fragen als noetig).
   ========================================================= */

const INTERVALS_API = "https://intervals.icu/api/v1";
const TRAINING_CACHE_MINUTES = 20;
const TRAINING_DEFAULT_GOAL_KM = 3000;

// Alle Rad-Varianten zaehlen mit, alles andere (Laufen, Schwimmen,
// Wandern) bleibt draussen.
const BIKE_TYPES = new Set([
  "Ride",
  "VirtualRide",
  "GravelRide",
  "MountainBikeRide",
  "EBikeRide",
  "EMountainBikeRide",
  "Velomobile",
  "Handcycle",
]);

/**
 * Beide dokumentierten Authentifizierungs-Formate, in Reihenfolge
 * der Verlaesslichkeit der Quelle.
 *
 * KORRIGIERT (24.08.2026, nach HTTP 401): Zuerst wurde nur der Header
 * "ApiKey API_KEY:<key>" genutzt -- der stammt aus Drittanbieter-
 * Dokumentationen. Das offizielle intervals.icu-Forum zeigt dagegen
 * HTTP Basic Auth ("curl -u API_KEY:<key>", Benutzername woertlich
 * "API_KEY"). Statt auf eine Variante zu wetten, werden beide
 * probiert -- kostet einen Fehlversuch, dafuer ist es egal, welche
 * Form der Server tatsaechlich erwartet.
 */
function intervalsAuthHeaders(env) {
  const key = env.INTERVALS_API_KEY;

  return [
    // HTTP Basic -- Form aus dem offiziellen Forum.
    { Authorization: `Basic ${btoa(`API_KEY:${key}`)}` },
    // Alternative Header-Form aus der API-Beschreibung.
    { Authorization: `ApiKey API_KEY:${key}` },
  ];
}

/**
 * Holt Rad-Aktivitaeten ab Jahresbeginn des Vorjahres.
 * Das Vorjahr kommt mit, damit der Trendvergleich
 * "Vorjahr zum selben Zeitpunkt" moeglich ist.
 */
async function fetchTrainingActivities(env) {
  if (!env.INTERVALS_API_KEY || !env.INTERVALS_ATHLETE_ID) {
    throw new Error("INTERVALS_API_KEY / INTERVALS_ATHLETE_ID sind nicht gesetzt");
  }

  const now = new Date();
  const oldest = `${now.getUTCFullYear() - 1}-01-01`;
  const newest = now.toISOString().slice(0, 10);

  const url = `${INTERVALS_API}/athlete/${env.INTERVALS_ATHLETE_ID}/activities`
    + `?oldest=${oldest}&newest=${newest}`;

  let lastError = null;

  for (const authHeader of intervalsAuthHeaders(env)) {
    const response = await fetch(url, {
      headers: { ...authHeader, Accept: "application/json" },
    });

    if (response.status === 401 || response.status === 403) {
      // Falsches Format oder falscher Key -- naechste Variante testen.
      lastError = new Error(`Zugriff abgelehnt (HTTP ${response.status})`);
      continue;
    }

    if (!response.ok) {
      throw new Error(`intervals.icu HTTP ${response.status}`);
    }

    const data = await response.json();

    if (!Array.isArray(data)) {
      throw new Error("Unerwartete Antwort (keine Liste)");
    }

    return data.filter((a) => BIKE_TYPES.has(a.type || a.sport_type));
  }

  throw new Error(
    `${lastError ? errorMessage(lastError) : "Zugriff abgelehnt"} -- beide Auth-Formate abgelehnt. `
    + "API-Key und Athlete-ID im Dashboard pruefen (ID mit fuehrendem i, z.B. i562023)."
  );
}

/**
 * Kalorienverbrauch einer Aktivitaet.
 *
 * Erst nach einem echten Kalorienfeld suchen (Schreibweise variiert),
 * sonst aus der geleisteten Arbeit herleiten: Beim Radfahren liegt
 * der Wirkungsgrad des Menschen bei rund 20-25 %, wodurch sich die
 * mechanische Arbeit in Kilojoule und der Energieverbrauch in
 * Kilokalorien naeherungsweise 1:1 entsprechen -- eine gaengige
 * Faustformel, keine exakte Messung.
 *
 * Ohne Leistungsmesser und ohne Kalorienfeld bleibt es bei 0; dann
 * zeigt das Display den Pizza-Wert gar nicht erst an, statt eine
 * erfundene Zahl auszuweisen.
 */
function activityCalories(a) {
  const direct = a.calories ?? a.icu_calories ?? a.kcal;
  if (direct != null && direct > 0) return direct;

  const joules = a.icu_joules ?? a.joules;
  if (joules != null && joules > 0) return joules / 1000;

  const kj = a.icu_kj ?? a.kilojoules;
  if (kj != null && kj > 0) return kj;

  return 0;
}

/**
 * Berechnet Wochen-, Monats- und Jahreswerte plus Vergleichszeitraeume.
 *
 * Alle Zeitgrenzen bewusst in Europe/Berlin, nicht UTC -- sonst
 * landet eine Feierabendrunde am Sonntagabend in der falschen Woche
 * (dieselbe Zeitzonen-Falle wie bei den Screenshot-Zeitstempeln).
 */
/**
 * Gibt den ersten gueltigen Zahlenwert aus mehreren Kandidaten zurueck
 * -- fuer Felder, deren genaue Schreibweise bei intervals.icu nicht
 * live verifiziert ist (siehe activityCalories fuer dasselbe Muster).
 */
function numericFirst(...candidates) {
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Rundet auf eine Nachkommastelle, laesst null/undefined unveraendert. */
function round1(value) {
  return value === null || value === undefined ? null : Math.round(value * 10) / 10;
}

function summarizeTrainingActivities(activities) {
  const berlinNow = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Berlin" }));

  const startOfDay = (d) => {
    const copy = new Date(d);
    copy.setHours(0, 0, 0, 0);
    return copy;
  };

  // Wochenstart Montag (nicht Sonntag).
  const dayIndex = (berlinNow.getDay() + 6) % 7;
  const weekStart = startOfDay(new Date(berlinNow));
  weekStart.setDate(weekStart.getDate() - dayIndex);

  const lastWeekStart = new Date(weekStart);
  lastWeekStart.setDate(lastWeekStart.getDate() - 7);

  const monthStart = new Date(berlinNow.getFullYear(), berlinNow.getMonth(), 1);
  const yearStart = new Date(berlinNow.getFullYear(), 0, 1);

  const lastYearStart = new Date(berlinNow.getFullYear() - 1, 0, 1);
  // Gleicher Kalendertag im Vorjahr -- fairer Vergleich statt
  // "ganzes Vorjahr gegen ein halbes aktuelles".
  const lastYearSamePoint = new Date(berlinNow);
  lastYearSamePoint.setFullYear(berlinNow.getFullYear() - 1);

  const empty = () => ({ km: 0, elevation: 0, seconds: 0, count: 0, kcal: 0 });

  const buckets = {
    week: empty(),
    lastWeek: empty(),
    month: empty(),
    year: empty(),
    lastYearToDate: empty(),
  };

  const add = (bucket, a) => {
    bucket.km += (a.distance || 0) / 1000;
    bucket.elevation += a.total_elevation_gain || 0;
    bucket.seconds += a.moving_time || 0;
    bucket.count += 1;
    bucket.kcal += activityCalories(a);
  };

  for (const a of activities) {
    const localDate = a.start_date_local || a.start_date;
    if (!localDate) continue;
    // start_date_local ist bereits Ortszeit -- ein "Z" am Ende waere
    // irrefuehrend, deshalb abschneiden.
    const when = new Date(String(localDate).replace("Z", ""));
    if (Number.isNaN(when.getTime())) continue;

    if (when >= weekStart) add(buckets.week, a);
    else if (when >= lastWeekStart) add(buckets.lastWeek, a);

    if (when >= monthStart) add(buckets.month, a);
    if (when >= yearStart) add(buckets.year, a);

    if (when >= lastYearStart && when <= lastYearSamePoint) {
      add(buckets.lastYearToDate, a);
    }
  }

  const round = (b) => ({
    km: Math.round(b.km),
    elevation: Math.round(b.elevation),
    hours: Math.round((b.seconds / 3600) * 10) / 10,
    count: b.count,
    kcal: Math.round(b.kcal),
  });

  const recent = activities
    .slice()
    .sort((a, b) =>
      String(b.start_date_local || b.start_date).localeCompare(String(a.start_date_local || a.start_date))
    )
    .slice(0, 10)
    .map((a) => ({
      name: a.name || "Fahrt",
      date: String(a.start_date_local || a.start_date || "").slice(0, 10) || null,
      km: Math.round(((a.distance || 0) / 1000) * 10) / 10,
      elevation: Math.round(a.total_elevation_gain || 0),
      minutes: Math.round((a.moving_time || 0) / 60),
      // Schnitt aus Distanz und reiner Fahrzeit -- steht im Display
      // im Vordergrund, da der Aktivitaetsname meist nur "Cycling"
      // lautet und damit nichts aussagt.
      speed: a.moving_time
        ? Math.round(((a.distance || 0) / 1000) / (a.moving_time / 3600) * 10) / 10
        : null,
      kcal: Math.round(activityCalories(a)),
      // WICHTIG (auf Nutzerwunsch, "alles was intervals anbietet"):
      // zusaetzliche Kennzahlen pro Fahrt. Feldnamen nicht fuer alle
      // live verifiziert -- mehrere gaengige Schreibweisen defensiv
      // geprueft (gleiches Muster wie bei activityCalories), sonst
      // bleibt der Wert null und die Anzeige laesst das Feld einfach weg.
      avgWatts: round1(numericFirst(a.icu_average_watts, a.average_watts)),
      normalizedWatts: round1(numericFirst(a.icu_weighted_avg_watts, a.weighted_avg_watts)),
      avgHr: round1(numericFirst(a.average_heartrate, a.icu_average_heartrate)),
      maxHr: round1(numericFirst(a.max_heartrate, a.icu_max_heartrate)),
      avgCadence: round1(numericFirst(a.average_cadence, a.icu_average_cadence)),
      trainingLoad: round1(numericFirst(a.icu_training_load)),
      intensity: round1(numericFirst(a.icu_intensity, a.intensity)),
      lrBalance: round1(numericFirst(
        a.avg_lr_balance, a.icu_avg_lr_balance,
        a.left_right_balance, a.icu_left_right_balance
      )),
    }));

  return {
    week: round(buckets.week),
    lastWeek: round(buckets.lastWeek),
    month: round(buckets.month),
    year: round(buckets.year),
    lastYearToDate: round(buckets.lastYearToDate),
    recent,
  };
}

/**
 * Holt den aktuellen eFTP aus dem Athleten-Profil.
 *
 * WICHTIG (24.08.2026, aus der intervals.icu-Oberflaeche abgelesen):
 * Es gibt ZWEI eFTP-Werte, die leicht zu verwechseln sind:
 *   - der eFTP des Athleten (aktueller Stand, hier gesucht)
 *   - "Aktivitaet eFTP" (Schaetzung aus EINER einzelnen Fahrt)
 * Beispiel aus echten Daten: Athlet 195 W, Einzelfahrt 171 W. Wer
 * versehentlich den Aktivitaetswert nimmt, zeigt einen deutlich zu
 * niedrigen Wert an, der wie ein Formverlust aussieht, obwohl er nur
 * eine einzelne Fahrt beschreibt.
 *
 * Feldname nicht live verifiziert -- mehrere Schreibweisen werden
 * abgeklopft, sonst bleibt der Wert null und die Zeile entfaellt.
 */
async function fetchAthleteEftp(env) {
  const url = `${INTERVALS_API}/athlete/${env.INTERVALS_ATHLETE_ID}`;

  for (const authHeader of intervalsAuthHeaders(env)) {
    try {
      const response = await fetch(url, {
        headers: { ...authHeader, Accept: "application/json" },
      });

      if (response.status === 401 || response.status === 403) continue;
      if (!response.ok) return null;

      const data = await response.json();

      // Direkt am Profil, oder in den Sport-Einstellungen fuer Rad.
      const direct = data.icu_eftp ?? data.eftp ?? data.estimated_ftp;
      if (direct != null) return Math.round(direct);

      const settings = data.sportSettings || data.sport_settings;
      if (Array.isArray(settings)) {
        const bike = settings.find((s) =>
          Array.isArray(s.types)
            ? s.types.some((t) => BIKE_TYPES.has(t))
            : BIKE_TYPES.has(s.type)
        );
        const fromSettings = bike?.icu_eftp ?? bike?.eftp ?? bike?.estimated_ftp;
        if (fromSettings != null) return Math.round(fromSettings);
      }

      return null;
    } catch (error) {
      logEvent("athlete_eftp_failed", { error: errorMessage(error) });
      return null;
    }
  }

  return null;
}

/**
 * Holt die Wellness-Zeitreihe (Fitness/Ermuedung) der letzten 90 Tage.
 *
 * CTL = Fitness (langfristige Belastung), ATL = Ermuedung
 * (kurzfristig), Form = CTL - ATL. Positive Form heisst frisch,
 * negative heisst noch belastet vom Training.
 *
 * NICHT LIVE VERIFIZIERT: die Feldnamen (ctl, atl). Sie sind in der
 * intervals.icu-Community die gaengige Bezeichnung, geprueft habe ich
 * sie nicht. Fehlen sie, liefert die Funktion null statt zu werfen --
 * das Fenster zeigt dann den Rest weiter an, statt komplett
 * auszufallen.
 */
async function fetchTrainingWellness(env) {
  const now = new Date();
  const past = new Date(now);
  past.setDate(past.getDate() - 90);

  const url = `${INTERVALS_API}/athlete/${env.INTERVALS_ATHLETE_ID}/wellness`
    + `?oldest=${past.toISOString().slice(0, 10)}&newest=${now.toISOString().slice(0, 10)}`;

  for (const authHeader of intervalsAuthHeaders(env)) {
    try {
      const response = await fetch(url, {
        headers: { ...authHeader, Accept: "application/json" },
      });

      if (response.status === 401 || response.status === 403) continue;
      if (!response.ok) return null;

      const data = await response.json();
      if (!Array.isArray(data) || data.length === 0) return null;

      // Neueste zuerst sortieren, dann den juengsten Eintrag mit
      // echten Werten nehmen -- der heutige Tag kann noch leer sein.
      const sorted = data
        .slice()
        .sort((a, b) => String(b.id || b.date).localeCompare(String(a.id || a.date)));

      const latest = sorted.find((d) => d.ctl != null || d.atl != null);
      if (!latest) return null;

      const ctl = latest.ctl != null ? Math.round(latest.ctl) : null;
      const atl = latest.atl != null ? Math.round(latest.atl) : null;

      // Verlauf fuer die Mini-Kurve: taeglich, aelteste zuerst.
      const history = sorted
        .slice(0, 42)
        .reverse()
        .map((d) => (d.ctl != null ? Math.round(d.ctl) : null))
        .filter((v) => v != null);

      // Fitness-Entwicklung ueber 4 Wochen -- steigt oder faellt sie?
      const fourWeeksAgo = sorted.find((d, i) => i >= 28 && d.ctl != null);
      const ctlTrend = ctl != null && fourWeeksAgo?.ctl != null
        ? Math.round(ctl - fourWeeksAgo.ctl)
        : null;

      return {
        fitness: ctl,
        fatigue: atl,
        form: ctl != null && atl != null ? Math.round(ctl - atl) : null,
        ctlTrend,
        history,
        restingHR: latest.restingHR != null ? Math.round(latest.restingHR) : null,
        hrv: latest.hrv != null ? Math.round(latest.hrv) : null,
      };
    } catch (error) {
      logEvent("wellness_fetch_failed", { error: errorMessage(error) });
      return null;
    }
  }

  return null;
}

/**
 * Zieht Leistungswerte aus den Aktivitaeten selbst.
 *
 * Wieder defensiv: alle Felder optional behandeln. Wer ohne
 * Leistungsmesser faehrt, hat hier schlicht nichts stehen -- dann
 * zeigt das Fenster den Block einfach nicht an, statt Nullen.
 */
function summarizePower(activities) {
  const withPower = activities.filter(
    (a) => a.icu_weighted_avg_watts != null || a.icu_ftp != null
  );

  if (withPower.length === 0) return null;

  // Aktuellster FTP-Wert.
  const sortedByDate = withPower
    .slice()
    .sort((a, b) =>
      String(b.start_date_local || b.start_date).localeCompare(String(a.start_date_local || a.start_date))
    );

  // eFTP statt des manuell gesetzten FTP: der manuelle Wert aendert
  // sich nur, wenn man daran denkt, und sagt damit nichts ueber die
  // aktuelle Form. eFTP wird von intervals.icu laufend aus den
  // gefahrenen Daten geschaetzt und bewegt sich mit dem Training mit.
  //
  // NICHT LIVE VERIFIZIERT: der Feldname. "icu_eftp" ist die
  // naheliegende Vermutung; mehrere Schreibweisen werden deshalb
  // abgeklopft. Findet sich keine, bleibt die Zeile im Display
  // einfach weg, statt einen falschen Wert zu zeigen.
  // Rueckfallebene, falls das Athleten-Profil keinen eFTP liefert:
  // der BESTE Aktivitaets-eFTP der letzten 90 Tage. Der juengste
  // einzelne Wert waere irrefuehrend -- eine ruhige Ausfahrt liefert
  // eine niedrige Schaetzung, ohne dass die Form schlechter waere.
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 90);
  const cutoffIso = cutoff.toISOString().slice(0, 10);

  const eftpValue = sortedByDate
    .filter((a) => String(a.start_date_local || a.start_date || "") >= cutoffIso)
    .reduce((max, a) => {
      const v = a.icu_eftp ?? a.eftp ?? a.icu_estimated_ftp;
      return v != null && v > max ? v : max;
    }, 0) || null;

  // Beste normalisierte Leistung und hoechste Trainingsbelastung
  // im laufenden Jahr.
  const thisYear = String(new Date().getFullYear());
  const yearActs = withPower.filter((a) =>
    String(a.start_date_local || a.start_date || "").startsWith(thisYear)
  );

  const maxWatts = yearActs.reduce(
    (max, a) => Math.max(max, a.icu_weighted_avg_watts || 0),
    0
  );

  const maxLoad = yearActs.reduce(
    (max, a) => Math.max(max, a.icu_training_load || 0),
    0
  );

  const longest = activities.reduce(
    (max, a) => Math.max(max, (a.distance || 0) / 1000),
    0
  );

  // WICHTIG (auf Nutzerwunsch, "L/R-Wattverteilung"): Durchschnitt
  // ueber alle Aktivitaeten des laufenden Jahres, die einen Wert
  // dafuer melden (nicht jeder Leistungsmesser liefert das). Feldname
  // wie bei den Einzelfahrten defensiv geprueft.
  const lrValues = yearActs
    .map((a) => numericFirst(a.avg_lr_balance, a.icu_avg_lr_balance, a.left_right_balance, a.icu_left_right_balance))
    .filter((v) => v !== null);
  const avgLrBalance = lrValues.length
    ? Math.round((lrValues.reduce((sum, v) => sum + v, 0) / lrValues.length) * 10) / 10
    : null;

  const avgCadenceValues = yearActs
    .map((a) => numericFirst(a.average_cadence, a.icu_average_cadence))
    .filter((v) => v !== null);
  const avgCadence = avgCadenceValues.length
    ? Math.round(avgCadenceValues.reduce((sum, v) => sum + v, 0) / avgCadenceValues.length)
    : null;

  const avgHrValues = yearActs
    .map((a) => numericFirst(a.average_heartrate, a.icu_average_heartrate))
    .filter((v) => v !== null);
  const avgHr = avgHrValues.length
    ? Math.round(avgHrValues.reduce((sum, v) => sum + v, 0) / avgHrValues.length)
    : null;

  const maxHr = yearActs.reduce(
    (max, a) => Math.max(max, numericFirst(a.max_heartrate, a.icu_max_heartrate) || 0),
    0
  );

  return {
    eftp: eftpValue != null ? Math.round(eftpValue) : null,
    bestWatts: maxWatts > 0 ? Math.round(maxWatts) : null,
    bestLoad: maxLoad > 0 ? Math.round(maxLoad) : null,
    longestRideKm: longest > 0 ? Math.round(longest) : null,
    avgLrBalance,
    avgCadence,
    avgHr,
    maxHr: maxHr > 0 ? Math.round(maxHr) : null,
  };
}

/* =========================================================
   PIZZA-BILANZ (pizza.html)

   Additiv. Sobald eine bisher unbekannte Radfahrt in intervals.icu
   auftaucht, wird sie mit Zeitstempel in KV vermerkt. maybeInsertPizzaWindow
   (siehe Routing-Abschnitt) schiebt pizza.html dann 24 Stunden lang
   zusaetzlich in die Tagesrotation -- OHNE das ansonsten rein manuelle
   Monats-Raster selbst wieder automatisch zu machen (siehe Kommentar
   bei WORKER_VERSION).

   Die Pruefung laeuft sowohl beim Seitenaufruf (/training) als auch
   im Cron mit, damit eine Fahrt auch dann erkannt wird, wenn gerade
   niemand aufs Display schaut.
   ========================================================= */

const PIZZA_WINDOW_HOURS = 24;
const KCAL_PRO_PIZZASTUECK = 285;

async function checkForNewRide(env, activities) {
  if (!Array.isArray(activities) || activities.length === 0) return;

  const newest = activities
    .slice()
    .sort((a, b) =>
      String(b.start_date_local || b.start_date).localeCompare(String(a.start_date_local || a.start_date))
    )[0];

  if (!newest) return;

  // Kennung der Aktivitaet. Faellt "id" aus, dient Datum+Distanz als
  // Ersatz -- unwahrscheinlich, dass zwei Fahrten darin exakt
  // uebereinstimmen.
  const rideId = newest.id
    ? String(newest.id)
    : `${newest.start_date_local || newest.start_date}-${Math.round(newest.distance || 0)}`;

  const stored = await env.RUDI_KV.get("pizza:state", "json");

  if (stored && stored.rideId === rideId) return; // schon bekannt

  const kcal = Math.round(activityCalories(newest));

  await env.RUDI_KV.put(
    "pizza:state",
    JSON.stringify({
      rideId,
      detectedAt: new Date().toISOString(),
      date: String(newest.start_date_local || newest.start_date || "").slice(0, 10),
      km: Math.round(((newest.distance || 0) / 1000) * 10) / 10,
      elevation: Math.round(newest.total_elevation_gain || 0),
      minutes: Math.round((newest.moving_time || 0) / 60),
      kcal,
      slices: Math.floor(kcal / KCAL_PRO_PIZZASTUECK),
    })
  );

  logEvent("pizza_new_ride", { rideId, kcal });
}

async function handlePizza(request, env) {
  requireKv(env);

  const state = await env.RUDI_KV.get("pizza:state", "json");

  if (!state) {
    return jsonResponse({ active: false, reason: "Noch keine Fahrt erkannt" }, 200, request);
  }

  const ageHours = (Date.now() - Date.parse(state.detectedAt)) / 3600000;

  return jsonResponse(
    {
      active: ageHours < PIZZA_WINDOW_HOURS,
      ageHours: Math.round(ageHours * 10) / 10,
      kcalProStueck: KCAL_PRO_PIZZASTUECK,
      ...state,
    },
    200,
    request
  );
}

/* =========================================================
   INTERESSANTE-FLUGZEUGE-ALARM FÜR R.U.D.I. (nutzt A.L.V.I.N.html)

   Additiv. Wie das Pizza-Fenster, nur für Flugzeuge: Statt die
   Flugradar-Seite manuell im Monats-Raster einzutragen, taucht sie
   automatisch für ein Zeitfenster auf, sobald ein "interessantes"
   Flugzeug mit ECHTER Flugbahn-Hochrechnung innerhalb der nächsten
   ~30 Minuten in die Nähe von Grassau kommen wird.

   "Interessant" (nach Nutzerentscheidung, 26.08.2026):
     - Widebody/Langstrecken-Typen (siehe WIDEBODY_TYPES)
     - Ungewöhnliche Airlines (Callsign-Präfix nicht in den üblichen
       Linien, die hier ständig durchfliegen)
     - Militärtransporter (siehe MILITARY_TRANSPORT_TYPES) --
       AUSDRÜCKLICH OHNE Kampfjets, die fliegen zu schnell/unvorher-
       sehbar für eine sinnvolle 30-Min-Vorwarnung.

   WARUM FLUGBAHN-HOCHRECHNUNG STATT "IST GERADE NAH": Bei
   Reisegeschwindigkeit sind 30 Minuten ca. 400-450km -- weit
   außerhalb der Empfangsreichweite. Eine echte Vorwarnung braucht
   also: aktuelle Position + Kurs + Geschwindigkeit -> Position in
   30 Minuten -> Abstand davon zu Grassau.

   Nutzt den bereits bestehenden Service Binding AVIRADAR_API_BINDING
   (siehe handleFlightProxy) -- keine neue Anbindung nötig.

   BETRIEB: Dieser Endpunkt (/flightalert/check) muss regelmäßig von
   außen angestoßen werden (z.B. cron-job.org, alle 5 Minuten -- siehe
   Projektnotizen zum selben Muster bei /training). Der eigentliche
   Anzeige-Endpunkt /flightalert liest nur den zuletzt gespeicherten
   Zustand, kostet also nichts extra.
   ========================================================= */

const FLIGHT_ALERT_RADIUS_KM = 40;
const FLIGHT_ALERT_LOOKAHEAD_MINUTES = 30;
const FLIGHT_ALERT_WINDOW_MINUTES = 45; // 30 Min Vorlauf + ca. 15 Min nach der Passage

// ICAO-Typencodes für Widebody/Langstrecken-Flugzeuge. Nicht
// erschöpfend, aber deckt die gängigen Typen ab, die über Bayern
// auf Langstrecke unterwegs sind.
const WIDEBODY_TYPES = new Set([
  "B742", "B743", "B744", "B748",
  "B762", "B763", "B764",
  "B772", "B773", "B77L", "B77W",
  "B788", "B789", "B78X",
  "A306", "A30B", "A310",
  "A332", "A333", "A337", "A338", "A339",
  "A342", "A343", "A345", "A346",
  "A359", "A35K", "A388",
  "MD11", "IL96", "DC10",
]);

// Militärtransporter -- bewusst OHNE Kampfjets (siehe Kommentar oben).
const MILITARY_TRANSPORT_TYPES = new Set([
  "A400", "C130", "C17", "C5M", "C5", "KC135", "KC10", "KC30", "C295", "CN35",
]);

// Callsign-Präfixe der Airlines, die hier ständig/gewöhnlich
// durchfliegen -- alles ANDERE gilt als "ungewöhnliche Airline".
const COMMON_AIRLINE_PREFIXES = new Set([
  "DLH", "EWG", "CFG", "SWR", "AUA", "BAW", "AFR", "KLM", "BEL", "IBE",
  "ITY", "LOT", "SAS", "FIN", "RYR", "EZY", "WZZ", "THY", "UAE", "QTR",
  "ETD", "SIA", "UAL", "DAL", "AAL", "TAP", "VLG", "TVS", "OCN", "EJU",
  "TAY", "GPX", "AIZ", "WMT", "WUK", "CTN", "PGT", "AEE", "NOZ", "ROT",
  // Erweitert (26.08.2026), nach SunExpress-Fehltreffer nochmal gegen
  // unsere früheren echten ADS-B-Dumps über Bayern abgeglichen --
  // alles unten kam dort mehrfach vor, also regelmäßiger Verkehr,
  // keine echte Seltenheit.
  "SXS", // SunExpress -- der konkrete Fehltreffer-Auslöser
  "TOM", // TUI fly
  "NSZ", // Norwegian
  "BTI", // Air Baltic
  "CAI", // Corendon Airlines
  "ELY", // El Al
  "CCA", // Air China
  "KQA", // Kenya Airways
  "AIC", // Air India
  "LGL", // Luxair
  "ASL", // Air Serbia
  "FHY", // Freebird Airlines
  "MNE", // Montenegro Airlines
  "UBD", "ADZ", "AMQ", // bulgarische Charter (GullivAir/Bulgarian Air Charter Varianten)
]);

/**
 * Prüft, ob ein Flugzeug nach obigen Kriterien "interessant" ist.
 * Gibt einen kurzen Grund-String zurück, oder null.
 */
// WICHTIG (Fix 01.09.2026, nach echtem Fehlalarm: Rettungshubschrauber
// EC135 mit Rufzeichen "CHX14" hat einen A400M-Alarm überschrieben,
// weil "CHX" nicht auf der Airline-Liste stand). Hubschrauber fliegen
// organisatorisch (Polizei, Rettung, Bundeswehr-intern etc.), nicht
// mit echten Airline-Rufzeichen -- auch wenn ihr Callsign zufällig wie
// eins aussieht (3 Buchstaben + Zahl), ist "ungewöhnliche Airline"
// hier der falsche Test und erzeugt nur Rauschen. Nicht erschöpfend,
// deckt aber die gängigsten Typcodes ab.
const HELICOPTER_TYPE_PATTERN = /^(EC1|EC2|EC3|EC4|H60|H64|H65|AS3|AS5|A109|A139|A169|R22|R44|R66|B06|B47|S76|S92|AW09|AW1|AW6|BK17|UH1|UH60|CH47|MD5|MD9)/;

function classifyInterestingAircraft(ac) {
  const type = String(ac.t || "").toUpperCase();
  const callsign = String(ac.flight || "").trim().toUpperCase();
  const prefix = callsign.slice(0, 3);
  const isHelicopter = HELICOPTER_TYPE_PATTERN.test(type);

  // WICHTIG (Fix 26.08.2026, auf Nutzerwunsch): Militär-Erkennung jetzt
  // primär über das "dbFlags"-Feld der Flugzeugdatenbank (Bit 0 = 1
  // bedeutet militärisch) statt nur über eine Liste bekannter
  // Transporter-Typcodes. Das ist deutlich zuverlässiger -- erfasst
  // jetzt auch Kampfjets und Hubschrauber, nicht nur Transporter wie
  // A400M/C-130 (die MILITARY_TRANSPORT_TYPES-Liste bleibt als
  // Fallback, falls dbFlags bei einem Datensatz mal fehlt).
  const dbFlags = Number(ac.dbFlags) || 0;
  if (dbFlags & 1) {
    return `Militär (${type || callsign || "Typ unbekannt"})`;
  }

  if (MILITARY_TRANSPORT_TYPES.has(type)) {
    return `Militärtransporter (${type})`;
  }

  // WICHTIG (Fix 04.09.2026, auf Nutzerwunsch): Flying-Bulls-Prüfung
  // hier mit ergänzt, statt eine zweite, separate Liste in display.html
  // zu pflegen -- eine einzige Quelle der Wahrheit für "besonders",
  // die sowohl der Flugzeug-Alarm als auch der Stern in A.L.V.I.N.
  // nutzen (siehe handleFlightProxy für die Stern-Anreicherung).
  if (flyingBullsReg(ac)) {
    return "Flying Bulls";
  }

  if (WIDEBODY_TYPES.has(type)) {
    return `Widebody (${type})`;
  }

  if (!isHelicopter && callsign && prefix && !COMMON_AIRLINE_PREFIXES.has(prefix)) {
    return `Ungewöhnliche Airline (${prefix})`;
  }

  return null;
}

/**
 * Projeziert eine Position um die angegebenen Minuten vorwärts, anhand
 * Kurs (Grad) und Geschwindigkeit (Knoten). Vereinfachte ebene
 * Projektion -- auf den hier relevanten Distanzen (<500km) ist die
 * Abweichung vernachlässigbar.
 */
function projectPosition(lat, lon, trackDeg, groundSpeedKt, minutesAhead) {
  const speedKmh = groundSpeedKt * 1.852;
  const distanceKm = speedKmh * (minutesAhead / 60);
  const trackRad = (trackDeg * Math.PI) / 180;

  const dLatKm = distanceKm * Math.cos(trackRad);
  const dLonKm = distanceKm * Math.sin(trackRad);

  return {
    lat: lat + dLatKm / 111,
    lon: lon + dLonKm / (111 * Math.cos((lat * Math.PI) / 180)),
  };
}

// WICHTIG (Fix 04.09.2026, auf Nutzerwunsch): Gleiche Liste wie in
// display.html (siehe dort für Quelle/Vorbehalte) -- hier zusätzlich
// serverseitig für die Benachrichtigungsprüfung.
const FLYING_BULLS_REGISTRATIONS = new Set([
  "OE-CKW", "OE-ADM", "OE-AMM", "F-AYSB", "N991DM", "OE-EDM", "OE-EAS",
  "OE-LDM", "OE-ARN", "OE-ARO", "N50429", "N68RW", "N25Y",
  "N6123C", "OE-EFB", "F-AZSB", "OE-EMM", "OE-ERB", "OE-FSE", "OE-EMD",
  "OE-FAS", "OE-FRB", "OE-FDM", "D-ICDM", "OE-XTV", "N11FX", "OE-XDM",
  "OE-XSY", "D-HSDM", "D-HTDM", "D-HUDM", "OE-XFB", "N69KL",
  // Neu (Flotten-Seite flyingbulls.at, Stand 19.12.2026): Aérospatiale
  // SA.316B Alouette III, Baujahr 1966, ex Bundesheer
  "OE-XKF",
  // Jets und Reisemaschinen (auf Nutzerwunsch, 22.12.2026; Betreiber laut
  // Fotodatenbanken abpic/airhistory/JetPhotos/Flightradar24, HondaJet auch
  // auf flyingbulls.at): Citation Excel OE-GFB (The Flying Bulls GmbH),
  // Citation XLS+ OE-GRB (Red Bull, 10/2025), Citation Encore+ OE-GDM
  // (The Flying Bulls GmbH), Falcon 900EX OE-IDM (Red Bull), Falcon 8X
  // OE-LVM (The Flying Bulls), HondaJet Elite OE-FAA, King Air 300LW N497RB
  // (Red Bull, 08/2025; vom Nutzer auf dem Vorfeld gesehen). Nicht dabei:
  // OE-IRB (Sparfell/Lauda), OE-FFB (GlobeAir), OE-XRB (Heliservice).
  "OE-GFB", "OE-GRB", "OE-GDM", "OE-IDM", "OE-LVM", "OE-FAA", "N497RB",
  // Alle Maschinen, die zu Red Bull gehören (auf Nutzerwunsch, 22.12.2026):
  // Sikorsky S-58 N869RB (ex D-HAUG, Flying Bulls; key.aero/scramble.nl),
  // Extra 300LP OE-CRB (The Flying Bulls), Bo 105 N133EH/N154EH (Red Bull
  // North America, FAA-Register), Air-Race-Maschinen über denselben US-
  // Treuhänder wie die Bulls-Flotte (tar1090-db: 12 Maschinen, 9 davon
  // bekannte Bulls): Edge 540 N544AR (Hangar-7), Corvus Racer N806CR und
  // Edge 540 N806PB (Besenyei), Extra 300LC N26AM (McLeod, Red Bull 2024),
  // dazu das Red Bull Aerobatic Team (ex Flying Bulls Aerobatics Team,
  // Jaroměř, vier XtremeAir XA42). N996DM ist raus: frühere Kennung der
  // DC-6 (heute OE-LDM), laut Register inzwischen bei Zipline.
  "N869RB", "OE-CRB", "N133EH", "N154EH", "N544AR", "N806CR", "N806PB", "N26AM",
  "OK-FBA", "OK-FBB", "OK-FBC", "OK-FBD",
  // Red Bull Blanix Aerobatic Team: zwei LET L-13 Blaník (OE-0739 The Flying
  // Bulls GmbH, OE-5733 Red Bull). Segelflugzeuge senden meist nur FLARM,
  // deshalb zusätzlich das Open Glider Network (fetchFlyingBullsOgn).
  "OE-0739", "OE-5733",
  // Offizielles Foto des Blanix-Teams auf flyingbulls.at (2024): die beiden
  // Blaník tragen OE-0758 und OE-0759 (die älteren Kennungen bleiben drin)
  "OE-0758", "OE-0759",
]);

// Hexcodes der Flotte für die feine Flugspur (adsb.lol/OpenSky) auf der
// Desktop-Seite: tar1090-db, Stand 22.12.2026; OE-EFB gemessen am
// 17.12.2026 unter 440d1e (in der Datenbank fälschlich OE-IZB). Maschinen
// ohne Eintrag bekommen ihren Hexcode beim ersten Flug aus den Live-Daten.
const FLYING_BULLS_HEX = {
  "F-AYSB": "393cfb", "D-HSDM": "3e0282", "D-HTDM": "3e0526", "D-HUDM": "3e07ca", "OE-EMD": "440136",
  "OE-XFB": "44018b", "OE-EDM": "440264", "OE-EAS": "440323", "OE-CKW": "4405cd", "OE-XDM": "4405eb",
  "OE-XSY": "44066e", "OE-LDM": "4406bc", "OE-FRB": "4407f4", "OE-FAS": "4407f5", "OE-ARO": "440861",
  "OE-XTV": "440886", "OE-ARN": "4408a7", "OE-ADM": "4408e8", "OE-ERB": "440b85", "OE-EMM": "440c2f",
  "OE-FSE": "440c8f", "N11FX": "a02a6d", "N25Y": "a2574b", "N50429": "a64b8c", "N6123C": "a7f8f0",
  "N68RW": "a9026a", "N69KL": "a92949", "N991DM": "add6b1", "OE-EFB": "440d1e",
  "OE-GFB": "4403a2", "OE-GDM": "4407c0", "OE-IDM": "4400c7", "OE-LVM": "440d9e", "OE-FAA": "440a11",
  "N497RB": "a62b92", "N869RB": "abf1bf", "OE-CRB": "440383", "N133EH": "a086c2", "N154EH": "a0d977",
  "N544AR": "a6e6d8", "N806CR": "aaf869", "N806PB": "aaf96e", "N26AM": "a27cb0", "OK-FBA": "49d30f",
};
// Hexcode -> Registrierung: erkennt die Flotte auch, wenn die Datenbank
// hinter den Live-Daten die Kennung nicht oder falsch führt
const FLYING_BULLS_BY_HEX = new Map(Object.entries(FLYING_BULLS_HEX).map(([reg, hex]) => [hex, reg]));
// Registrierung einer Flying-Bulls-Maschine: Kennung, Rufzeichen oder Hexcode
function flyingBullsReg(ac) {
  const dbReg = String(ac.r || "").trim().toUpperCase();
  if (FLYING_BULLS_REGISTRATIONS.has(dbReg)) return dbReg;
  const callsign = String(ac.flight || "").trim().toUpperCase();
  if (callsign && FLYING_BULLS_BY_COMPACT.has(callsign)) return FLYING_BULLS_BY_COMPACT.get(callsign);
  return FLYING_BULLS_BY_HEX.get(String(ac.hex || "").trim().toLowerCase()) || null;
}
const withFlyingBullsHex = (item) => (item && !item.hex && FLYING_BULLS_HEX[item.reg] ? { ...item, hex: FLYING_BULLS_HEX[item.reg] } : item);

// Anreicherung für Flugradar, Militärseite und Übersicht: "besonders"
// (classifyInterestingAircraft) plus Flying Bulls und Klassiker (Warbirds,
// Oldtimer, classics.js) -- für die Sonderfarbe im Desktop-Flugradar (auf
// Nutzerwunsch, 22.12.2026).
function enrichAircraft(ac) {
  const reason = classifyInterestingAircraft(ac);
  const out = reason ? { ...ac, isSpecial: true, specialReason: reason } : ac;
  if (flyingBullsReg(ac)) {
    return { ...out, isFlyingBulls: true, isSpecial: true, specialReason: out.specialReason || "Flying Bulls" };
  }
  const classic = classicMatch(ac);
  if (!classic) return out;
  // Grund: Militär bleibt, sonst Warbird/Oldtimer statt z. B. "Ungewöhnliche
  // Airline", die bei Privatkennungen als Rufzeichen nichts aussagt
  const label = classic.cat === "warbird" ? "Warbird" : classic.cat === "watch" ? "Beobachtet" : "Oldtimer";
  return { ...out, isClassic: true, classicName: classic.name, classicCat: classic.cat, isSpecial: true,
    specialReason: /^Militär/.test(out.specialReason || "") ? out.specialReason : label };
}

// Flugzeugnamen aus den Kommentaren von FLYING_BULLS_PHOTOS -- für die
// Meldung, wenn die adsb.lol-Datenbank zur Maschine einen falschen Typ führt.
const FLYING_BULLS_NAMES = {
  "OE-CKW": "Aviat Husky",
  "OE-ADM": "Beechcraft T-34A Mentor",
  "OE-AMM": "Boeing-Stearman Model 75",
  "F-AYSB": "Canadair Sabre Mk.6",
  "N991DM": "Cessna 337D Super Skymaster",
  "OE-EDM": "Cessna 208 Caravan I",
  "OE-EAS": "Chance Vought F4U-4 Corsair",
  "OE-LDM": "Douglas DC-6B",
  "N996DM": "Douglas DC-6B",
  "OE-ARN": "Extra EA-300LX",
  "OE-ARO": "Extra EA-300LX",
  "N50429": "Fairchild PT-19B/M-62A Cornell",
  "N68RW": "Grumman F8F-2 Bearcat",
  "N25Y": "Lockheed P-38L Lightning",
  "N6123C": "North American B-25J Mitchell",
  "OE-EFB": "P-51D Mustang \"Nooky Booky IV\"",
  "F-AZSB": "P-51D Mustang \"Nooky Booky IV\"",
  "OE-EMM": "North American T-28B Trojan",
  "OE-ERB": "North American Harvard IIB",
  "OE-FSE": "Partenavia/Vulcanair P.68TC Observer",
  "OE-EMD": "Pilatus PC-6/B2-H4 Turbo Porter",
  "OE-FAS": "Alpha Jet A",
  "OE-FRB": "Alpha Jet A",
  "OE-FDM": "Alpha Jet A",
  "D-ICDM": "Alpha Jet A",
  "OE-XTV": "Airbus Helicopters AS350 B3+ Écureuil",
  "OE-XKF": "Aérospatiale SA.316B Alouette III",
  "N11FX": "Bell 209/TAH-1F Cobra",
  "OE-XDM": "Bell 47G-3B-1",
  "OE-XSY": "Bristol 171 Sycamore Mk.52",
  "D-HSDM": "MBB Bo 105 CB",
  "D-HTDM": "MBB Bo 105 CBS-4",
  "D-HUDM": "Bo 105S \"Media\"",
  "OE-XFB": "Eurocopter EC135 T2",
  "N69KL": "Sukhoi Su-29",
  "OE-GFB": "Cessna 560XL Citation Excel",
  "OE-GRB": "Cessna 560XL Citation XLS+",
  "OE-GDM": "Cessna 560 Citation Encore+",
  "OE-IDM": "Dassault Falcon 900EX",
  "OE-LVM": "Dassault Falcon 8X",
  "OE-FAA": "HondaJet HA-420 Elite",
  "N497RB": "Beechcraft Super King Air 300LW",
  "N869RB": "Sikorsky S-58",
  "OE-CRB": "Extra 300LP",
  "N133EH": "MBB Bo 105 CBS-4",
  "N154EH": "MBB Bo 105 CBS-4",
  "N544AR": "Zivko Edge 540",
  "N806CR": "Corvus Racer 540",
  "N806PB": "Zivko Edge 540 V3",
  "N26AM": "Extra 300LC",
  "OK-FBA": "XtremeAir XA42",
  "OK-FBB": "XtremeAir XA42",
  "OK-FBC": "XtremeAir XA42",
  "OK-FBD": "XtremeAir XA42",
  "OE-0739": "LET L-13 Blaník",
  "OE-5733": "LET L-13 Blaník",
  "OE-0758": "LET L-13 Blaník",
  "OE-0759": "LET L-13 Blaník",
};

// Registrierung ohne Bindestrich -> Registrierung (Rufzeichen wie "OEEFB")
const FLYING_BULLS_BY_COMPACT = new Map([
  ...[...FLYING_BULLS_REGISTRATIONS].map((r) => [r.replace(/-/g, ""), r]),
  // Weitere Rufzeichen: Die Alouette III trägt am Rumpf noch die Bundesheer-
  // Kennung 3E-KC (Foto auf flyingbulls.at) und funkt womöglich damit.
  ["3EKC", "OE-XKF"],
]);

// Kuratierte Foto-Zuordnung (auf Nutzerwunsch: "da es sich um einen sehr
// kleinen Kreis an Flugzeugen handelt, könntest du die Fotos jetzt schon
// hinterlegen", später auf Wunsch von Wikimedia auf die offizielle
// Flying-Bulls-Seite umgestellt: "Nimm jedes Flugzeugbild von der Bulls
// Seite"). Hat Vorrang vor der adsbdb-Live-Abfrage in
// resolveAircraftPhoto() -- adsbdb hat für mehrere dieser historischen
// Flugzeuge schlicht kein Foto hinterlegt (z.B. OE-FSE, per direkter
// adsbdb-Abfrage am 07.11.2026 bestätigt: url_photo/url_photo_thumbnail
// beide null).
//
// 29 von 34 zeigen das offizielle Foto von flyingbulls.at/de/flotte/...
// (api.flyingbulls.at bzw. die kleinere www.flyingbulls.at/
// static_processed/...-Variante für die winzigen Karten-Thumbnails hier
// -- 15-110 KB statt 0,7-3,8 MB im Original, beide Hosts bestätigt ohne
// Hotlink-Schutz: Access-Control-Allow-Origin: * unabhängig vom
// Referer-Header). Für 5 Registrierungen (die drei Alpha Jets OE-FAS/
// OE-FRB/OE-FDM, D-ICDM, und N69KL) gibt es auf flyingbulls.at gar keine
// Seite (geprüft über beide Sitemaps + Flotten-Navigation) -- dort
// bleibt der Wikimedia-Commons-Fallback aus der vorherigen Recherche.
// Mehrere Registrierungen sind historische Kennungen DERSELBEN Maschine
// (z.B. N996DM/OE-LDM, F-AZSB/OE-EFB) oder teilen sich eine Flotten-
// Seite (z.B. die zwei Extra 300LX, die zwei Bo-105-CB-Varianten) --
// bekommen entsprechend dasselbe Foto. Bei kaputtem Link entfernt sich
// das Bild in flyingbulls.html selbst (onerror="this.remove()"), kein
// Ausfall.
// UMGESTELLT 30.12.2026 (Nutzer-Meldung "Hier fehlen die Bilder"):
// flyingbulls.at hat die Website umgebaut (Nuxt + Directus). Die bisherigen
// static_processed-Adressen liefern seitdem statt eines Bildes eine JSON-
// Fehlermeldung (HTTP 200, statusCode 500, "Unexpected token u in JSON"),
// auch mit den Parametern, die die Seite selbst anhängt. Neue Quelle: die
// Bilder der Flotten-Seite unter www.flyingbulls.at/assets/<Kennung>?width=640
// (JPEG, 14-82 KB, geprüft mit Referer der Desktop-Seite), zugeordnet über
// den Dateinamen bzw. das Flottenfoto der Maschine; Teams und HondaJet siehe
// unten.
const FLYING_BULLS_PHOTOS = {
  "OE-CKW": "https://www.flyingbulls.at/assets/7ba4eb46-1e19-45a4-bbc0-435699534a80?width=640", // Aviat Husky
  "OE-ADM": "https://www.flyingbulls.at/assets/2bccec9f-e849-450e-beb7-bc43654711e1?width=640", // Beechcraft T-34A Mentor
  "OE-AMM": "https://www.flyingbulls.at/assets/bd182667-6974-467c-a3a9-58951d02eba6?width=640", // Boeing-Stearman Model 75
  "F-AYSB": "https://www.flyingbulls.at/assets/b2c8e3af-56fe-4dd9-be55-6afd1e126868?width=640", // Canadair Sabre Mk.6
  "N991DM": "https://www.flyingbulls.at/assets/b86fcc51-3208-4e6a-a7f6-56f849ec0718?width=640", // Cessna 337D Super Skymaster
  "OE-EDM": "https://www.flyingbulls.at/assets/95e0a25f-5fc3-4deb-91f1-b16310887876?width=640", // Cessna 208 Caravan I (Amphibium)
  "OE-EAS": "https://www.flyingbulls.at/assets/754839c0-77aa-44d3-b605-0cac158b63f0?width=640", // Chance Vought F4U-4 Corsair
  "OE-LDM": "https://www.flyingbulls.at/assets/91122321-b025-4930-90a7-7fd69aba4777?width=640", // Douglas DC-6B
  "N996DM": "https://www.flyingbulls.at/assets/91122321-b025-4930-90a7-7fd69aba4777?width=640", // Douglas DC-6B (ex-US-Kennung derselben Maschine wie OE-LDM)
  "OE-ARN": "https://www.flyingbulls.at/assets/d6aa63ce-be58-415a-9825-a17d83354987?width=640", // Extra EA-300LX
  "OE-ARO": "https://www.flyingbulls.at/assets/d6aa63ce-be58-415a-9825-a17d83354987?width=640", // Extra EA-300LX
  "N50429": "https://www.flyingbulls.at/assets/ad78425a-a2fb-4b03-afc2-38a3d5b3599c?width=640", // Fairchild PT-19B/M-62A Cornell
  "N68RW": "https://www.flyingbulls.at/assets/ac45c138-d596-4fb3-b9e3-85ffa3cc7d7d?width=640", // Grumman F8F-2 Bearcat
  "N25Y": "https://www.flyingbulls.at/assets/1093d1f2-3daa-4dfa-91dd-83adbd59ea09?width=640", // Lockheed P-38L Lightning
  "N6123C": "https://www.flyingbulls.at/assets/bbc3a2a2-1459-4b7d-8e68-d1f7a9eba90b?width=640", // North American B-25J Mitchell
  "OE-EFB": "https://www.flyingbulls.at/assets/6e81c7a4-4565-43bd-9a07-a5b4220b7d2c?width=640", // P-51D Mustang "Nooky Booky IV"
  "F-AZSB": "https://www.flyingbulls.at/assets/6e81c7a4-4565-43bd-9a07-a5b4220b7d2c?width=640", // P-51D Mustang "Nooky Booky IV" (ex-franz. Kennung derselben Maschine wie OE-EFB)
  "OE-EMM": "https://www.flyingbulls.at/assets/6d60c8dc-fa92-42bf-8ca4-b9efbe47effa?width=640", // North American T-28B Trojan
  "OE-ERB": "https://www.flyingbulls.at/assets/fe901656-3c0c-4c3e-940e-2e5bcefc63a3?width=640", // North American Harvard IIB (T-6 Texan)
  "OE-FSE": "https://www.flyingbulls.at/assets/e78597b1-5e32-43ce-8919-003bb54bd99b?width=640", // Partenavia/Vulcanair P.68TC Observer (Foto-/Begleitflugzeug)
  "OE-EMD": "https://www.flyingbulls.at/assets/9efec4e0-ee70-401d-bdc6-1cb39948a324?width=640", // Pilatus PC-6/B2-H4 Turbo Porter
  "OE-FAS": "https://upload.wikimedia.org/wikipedia/commons/8/80/Dornier_Alpha_Jet_%28cn_90%2C_OE-FAS%29_2018-07-08_Andre_Gerwing_Collection_ID_006895.jpg", // Alpha Jet A -- keine Seite auf flyingbulls.at, Wikimedia-Fallback
  "OE-FRB": "https://upload.wikimedia.org/wikipedia/commons/0/08/Dornier_Alpha_Jet_%28cn_130%2C_OE-FRB%29_2018-04-28_Andre_Gerwing_Collection_ID_006906.jpg", // Alpha Jet A -- keine Seite auf flyingbulls.at, Wikimedia-Fallback
  "OE-FDM": "https://upload.wikimedia.org/wikipedia/commons/8/80/Dornier_Alpha_Jet_%28cn_90%2C_OE-FAS%29_2018-07-08_Andre_Gerwing_Collection_ID_006895.jpg", // Alpha Jet A -- keine Seite auf flyingbulls.at, Wikimedia-Fallback (Foto des Flottenkollegen OE-FAS)
  "D-ICDM": "https://upload.wikimedia.org/wikipedia/commons/0/08/Dornier_Alpha_Jet_%28cn_130%2C_OE-FRB%29_2018-04-28_Andre_Gerwing_Collection_ID_006906.jpg", // Alpha Jet A -- keine Seite auf flyingbulls.at, Wikimedia-Fallback (Foto des Flottenkollegen OE-FRB)
  "OE-XTV": "https://www.flyingbulls.at/assets/1179e73c-9c1d-4d0c-ab49-1f70d76411f3?width=640", // Airbus Helicopters AS350 B3+ Écureuil
  "OE-XKF": "https://www.flyingbulls.at/assets/d51cff65-2cc8-4869-9035-48a93958e219?width=640", // Aérospatiale SA.316B Alouette III (Foto © Zajcmaster, flyingbulls.at)
  "N11FX": "https://www.flyingbulls.at/assets/43d0dde4-4984-4f15-8774-9f25a38237ba?width=640", // Bell 209/TAH-1F Cobra
  "OE-XDM": "https://www.flyingbulls.at/assets/25ebe3f9-4514-46c1-adab-5b26c8e7c47f?width=640", // Bell 47G-3B-1
  "OE-XSY": "https://www.flyingbulls.at/assets/5d117b87-affe-49ce-a54d-3417dd77b478?width=640", // Bristol 171 Sycamore Mk.52
  "D-HSDM": "https://www.flyingbulls.at/assets/f06f2908-1ccb-4ee1-8376-8bb90b69158a?width=640", // MBB Bo 105 CB
  "D-HTDM": "https://www.flyingbulls.at/assets/f06f2908-1ccb-4ee1-8376-8bb90b69158a?width=640", // MBB Bo 105 CBS-4 (teilt sich die Flotten-Seite mit D-HSDM)
  "D-HUDM": "https://www.flyingbulls.at/assets/ac73b893-77f7-4d6e-a253-0d2d18d6d214?width=640", // Bo 105S "Media"
  "OE-XFB": "https://www.flyingbulls.at/assets/3dcf3d49-d58d-43d2-a737-15c29b887dee?width=640", // Eurocopter EC135 T2
  "N69KL": "https://upload.wikimedia.org/wikipedia/commons/c/c2/Sukhoi_Su-29_%28cn_90-04%2C_N69KL%29_2018-07-08_Andre_Gerwing_Collection_ID_016578.jpg", // Sukhoi Su-29 -- keine Seite auf flyingbulls.at, Wikimedia-Fallback
  // Ergänzt 22.12.2026 (auf Nutzerwunsch "Bilder für die Red-Bull-Jets"): nur
  // offizielle Bilder von flyingbulls.at. Ohne Bild zeigt die Seite ein Icon
  // des Typs; Wikimedia Commons hatte zu den Jets keine passenden Fotos.
  // Seit 30.12.2026 Originaldateien von api.flyingbulls.at (die verkleinerte
  // static_processed-Fassung liefert nur noch einen Fehler, siehe oben);
  // für die Teams die kleinsten passenden Fotos ihrer Seiten (12_blanix.jpg
  // 0,76 MB, 04_czech_aerobatics_team.jpg 0,14 MB, HondaJet 0,59 MB).
  "OE-FAA": "https://api.flyingbulls.at/fileadmin/content/stories/2020/neues_mitglied_-_honda_jet/00_header_hondajet_ha-420_elite_the_flying_bulls_philip_platzer.jpg", // HondaJet HA-420 Elite (Story "Neues Mitglied", Foto © Philip Platzer, flyingbulls.at)
  "OE-0758": "https://api.flyingbulls.at/fileadmin/content/friends/blanix/2024-02_fotos/12_blanix.jpg", // Blanix-Team (flyingbulls.at/friends/blanix-team)
  "OE-0759": "https://api.flyingbulls.at/fileadmin/content/friends/blanix/2024-02_fotos/12_blanix.jpg", // Blanix-Team (flyingbulls.at/friends/blanix-team)
  "OE-0739": "https://api.flyingbulls.at/fileadmin/content/friends/blanix/2024-02_fotos/12_blanix.jpg", // Blaník, Foto des Blanix-Teams
  "OE-5733": "https://api.flyingbulls.at/fileadmin/content/friends/blanix/2024-02_fotos/12_blanix.jpg", // Blaník, Foto des Blanix-Teams
  "OK-FBA": "https://api.flyingbulls.at/fileadmin/content/friends/the_flying_bulls_aerobatics_team/2023-11/04_czech_aerobatics_team.jpg", // Red Bull Aerobatic Team, XtremeAir XA42 (flyingbulls.at/friends, Foto © Miloš Jenčík laut Wasserzeichen)
  "OK-FBB": "https://api.flyingbulls.at/fileadmin/content/friends/the_flying_bulls_aerobatics_team/2023-11/04_czech_aerobatics_team.jpg", // Red Bull Aerobatic Team
  "OK-FBC": "https://api.flyingbulls.at/fileadmin/content/friends/the_flying_bulls_aerobatics_team/2023-11/04_czech_aerobatics_team.jpg", // Red Bull Aerobatic Team
  "OK-FBD": "https://api.flyingbulls.at/fileadmin/content/friends/the_flying_bulls_aerobatics_team/2023-11/04_czech_aerobatics_team.jpg", // Red Bull Aerobatic Team
};

// Obergrenze für flyingbulls:archive (siehe checkForFlyingBulls) -- bei
// realistischer Flugfrequenz der Flotte reichen 200 Einträge für
// mehrere Monate Historie, ohne dass der KV-Wert unnötig wächst.
const FLYING_BULLS_ARCHIVE_LIMIT = 200;

// Wie lange ein Flying-Bulls-Flugzeug ununterbrochen aus der Luft-Liste
// verschwunden sein muss, bevor es als gelandet gilt (siehe
// checkForFlyingBulls) -- absorbiert kurze ADS-B-Signalaussetzer, ohne
// echte Landungen nennenswert zu verzögern.
const FLYING_BULLS_LANDED_GRACE_MS = 15 * 60 * 1000;

// Maximale Anzahl Positions-Samples pro Flug in "path" (siehe
// checkForFlyingBulls) -- bei einem Sample pro Check-Zyklus (alle 2 Min)
// deckt das >13 Stunden Flugzeit ab, mehr als jeder realistische Flying-
// Bulls-Flug. Begrenzt die KV-Wertgröße nach oben.
const FLYING_BULLS_PATH_MAX_POINTS = 400;

// WICHTIG (Fix 04.09.2026, nach echtem 429-Vorfall): ntfy.sh drosselt
// anonyme Anfragen pro IP-Adresse -- Cloudflare Workers teilen sich
// Ausgangs-IPs mit potenziell tausenden anderen Workern weltweit, was zu
// Drosselung durch FREMDEN Traffic führen kann. Mit einem echten
// (kostenlosen) ntfy-Konto + Bearer-Token wird stattdessen pro Nutzer
// gedrosselt, nicht pro IP. NTFY_TOKEN ist optional -- ohne Token läuft
// es wie bisher anonym (nur mit dem beschriebenen Risiko).
// WICHTIG (Fix 04.09.2026, auf Nutzerwunsch): ntfy.sh aufgegeben --
// deren 250-Nachrichten-Tageslimit wird pro IP-Adresse gezählt, und
// Cloudflare Workers teilen sich Ausgangs-IPs mit tausenden anderen,
// unabhängigen Workern weltweit (bestätigt durch GitHub-Issue
// binwiederhier/ntfy#1711 "Invisible ratelimit leakage" -- exakt
// unser Symptom bei einem anderen Nutzer). Telegram Bot API ist
// dauerhaft kostenlos, kein Nachrichtenlimit für normale Nutzung, und
// nutzt einen echten Bot-Token statt einer geteilten IP-Adresse.
// Quellenhinweis für alles, was aus adsb.lol-Flugdaten entsteht
// (Open Database License 1.0, § 4.3 Hinweis auf Produced Works,
// § 4.4 Share-Alike für das daraus abgeleitete Flying-Bulls-Archiv).
const ADSB_LOL_ATTRIBUTION = {
  attribution: "Enthält Daten von adsb.lol, bereitgestellt unter der Open Database License (ODbL) 1.0",
  source: "https://adsb.lol",
  license: "ODbL-1.0",
  licenseUrl: "https://opendatacommons.org/licenses/odbl/1-0/",
};

async function sendTelegram(env, { title, body }) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    throw new Error("TELEGRAM_BOT_TOKEN oder TELEGRAM_CHAT_ID fehlt");
  }
  const text = title ? `*${title}*\n${body}` : body;
  return fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, parse_mode: "Markdown" }),
  });
}

/**
 * Prüft die (schon abgerufene) Flugzeugliste auf Flying-Bulls-Treffer und
 * pflegt dazu EINEN persistenten Zustand in KV (Key "flyingbulls:status",
 * siehe handleFlyingBullsStatus/flyingbulls.html): für jede Registrierung
 * wird Start/Ziel, Live-Position und Luft/Boden-Status festgehalten, auch
 * über die eigentliche Erkennung hinaus -- damit die Tracking-Seite noch
 * zeigen kann, wohin ein Flugzeug geflogen ist, selbst wenn man die
 * Telegram-Nachricht zu spät sieht und es schon wieder gelandet ist.
 *
 * Die Telegram-Nachricht geht GENAU EINMAL pro Start raus (beim Übergang
 * "nicht in der Luft" -> "in der Luft"), ohne separate Cooldown-Sperre --
 * der Zustand selbst verhindert Mehrfachmeldungen während desselben Flugs.
 */
// ---- Start- und Landeort aus gemessenen Positionen ----------------------
// Flying Bulls fliegen fast nie mit Flugplan, die Routen-Datenbank kennt
// ihre Flüge nicht (gemessen 19.12.2026: 0 von 16 Archivflügen mit Start
// oder Ziel). Stattdessen: erste bzw. letzte erfasste Position und der
// nächste Flugplatz aus AIRFIELDS (OurAirports).
const COMPASS_DE = ["N", "NO", "O", "SO", "S", "SW", "W", "NW"];
function airfieldCompass(fromLat, fromLon, toLat, toLon) {
  const y = Math.sin(((toLon - fromLon) * Math.PI) / 180) * Math.cos((toLat * Math.PI) / 180);
  const x = Math.cos((fromLat * Math.PI) / 180) * Math.sin((toLat * Math.PI) / 180) -
    Math.sin((fromLat * Math.PI) / 180) * Math.cos((toLat * Math.PI) / 180) * Math.cos(((toLon - fromLon) * Math.PI) / 180);
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return COMPASS_DE[Math.round(deg / 45) % 8];
}
function nearestAirfield(lat, lon, kinds) {
  let best = null;
  for (const [ident, name, aLat, aLon, elev, kind] of AIRFIELDS) {
    if (!kinds.includes(kind)) continue;
    const distKm = haversineKm(lat, lon, aLat, aLon);
    if (!best || distKm < best.distKm) best = { ident, name, lat: aLat, lon: aLon, elev, kind, distKm };
  }
  return best;
}
// "Am Platz" nur, wenn nah UND tief (am Boden oder knapp über Platzhöhe):
// Flughafen/Flugplatz bis maxKm (Start 3 km, Landung 6 km) und 300 m,
// Hubschrauber-Landeplatz bis 0,5 km und 150 m. Sonst die gemessene Lage
// relativ zum nächsten Flugplatz.
// Landung 6 km (auf Nutzerwunsch, nach Messung 19.12.2026): Anflüge auf
// Linz verschwanden 2,7-4,0 km vor dem Platz 30-220 m über Platzhöhe unter
// der Empfangsgrenze -- so tief und nah ist das ein Endanflug.
function describeFlightPoint(lat, lon, altM, onGround, maxKm = 3) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const af = nearestAirfield(lat, lon, "AF");
  const hp = nearestAirfield(lat, lon, "H");
  const low = (place, maxAgl) => onGround || (Number.isFinite(altM) && altM - (place.elev ?? 0) <= maxAgl);
  const at = af && af.distKm <= maxKm && low(af, 300) ? af : hp && hp.distKm <= 0.5 && low(hp, 150) ? hp : null;
  const ref = at || af;
  if (!ref) return null;
  const info = {
    at: Boolean(at), ident: ref.ident, name: ref.name, kind: ref.kind,
    distKm: Math.round(ref.distKm * 10) / 10, dir: airfieldCompass(ref.lat, ref.lon, lat, lon),
    altM: Number.isFinite(altM) ? Math.round(altM) : null, onGround: Boolean(onGround), lat, lon,
  };
  const place = `${ref.name} (${ref.ident})`;
  const km = info.distKm.toLocaleString("de-DE", { maximumFractionDigits: 1 });
  const alt = info.onGround ? "am Boden" : info.altM !== null ? `${info.altM.toLocaleString("de-DE")} m` : null;
  info.text = info.at ? place : `${km} km ${info.dir} von ${place}${alt ? `, ${alt}` : ""}`;
  return info;
}

// Segelflugzeuge der Flotte (Blaník) senden meist nur FLARM, kein ADS-B --
// adsb.lol sieht sie nicht. Deshalb zusätzlich das Open Glider Network (wie
// Gleitschirm Live), tagsüber, im Meldekreis um Grassau, nur Kennungen der Flotte.
// Ergebnis im Format der adsb.lol-Liste; "am Boden" unter 40 km/h.
const FLYING_BULLS_OGN_KM = 275;
const FLYING_BULLS_OGN_MIN_KMH = 40;
async function fetchFlyingBullsOgn(diag = null) {
  const cacheKey = new Request("https://rudi-cache.internal/ogn/flyingbulls/v2");
  if (!diag) {
    try {
      const hit = await caches.default.match(cacheKey);
      if (hit) return await hit.json();
    } catch {}
  }
  const latDelta = FLYING_BULLS_OGN_KM / 111;
  const lonDelta = FLYING_BULLS_OGN_KM / (111 * Math.cos((GRASSAU_CENTER.lat * Math.PI) / 180));
  // z=0: Uhrzeiten in UTC (siehe ognAgeSeconds)
  const url = `http://live.glidernet.org/lxml.php?a=0&b=${(GRASSAU_CENTER.lat + latDelta).toFixed(3)}&c=${(GRASSAU_CENTER.lat - latDelta).toFixed(3)}&d=${(GRASSAU_CENTER.lon + lonDelta).toFixed(3)}&e=${(GRASSAU_CENTER.lon - lonDelta).toFixed(3)}&z=0`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let xml;
  try {
    const response = await fetch(url, {
      headers: { Accept: "text/xml", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`OGN HTTP ${response.status}`);
    xml = await response.text();
  } finally {
    clearTimeout(timer);
  }
  const markers = xml.match(/<m a="[^"]*"\/>/g) || [];
  const out = [];
  for (const raw of markers) {
    const parts = ((raw.match(/a="([^"]*)"/) || [])[1] || "").split(",");
    if (parts.length < 11) continue;
    // Feld 3 Registrierung bzw. Geräte-ID, Feld 2 Kürzel (siehe parseOgnMarkers)
    const reg = [parts[3], parts[2]].map((x) => FLYING_BULLS_BY_COMPACT.get(String(x || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, ""))).find(Boolean);
    if (!reg) continue;
    // Geschwindigkeit in Feld 8 (km/h), Feld 7 ist der Kurs -- Belegung
    // siehe Kopf der Gleitschirm-Abfrage; Alter siehe ognAgeSeconds
    const lat = ognNum(parts[0]), lon = ognNum(parts[1]), altM = ognNum(parts[4]), speedKmh = ognNum(parts[8]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const age = ognAgeSeconds(parts);
    if (age == null || age > MAX_AGE_SECONDS || age < -60) continue;
    const flying = Number.isFinite(speedKmh) && speedKmh >= FLYING_BULLS_OGN_MIN_KMH;
    out.push({ hex: "", r: reg, flight: reg.replace(/-/g, ""), t: "", lat, lon,
      alt_baro: flying && Number.isFinite(altM) ? Math.round(altM / 0.3048) : "ground",
      gs: Number.isFinite(speedKmh) ? Math.round(speedKmh / 1.852) : null, source: "ogn", seen_pos: Math.max(0, age) });
  }
  if (diag) Object.assign(diag, { url, markers: markers.length, matches: out });
  try {
    await caches.default.put(cacheKey, new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=90" } }));
  } catch {}
  return out;
}

// Prüfansicht (nur lesend): wie viele OGN-Positionen im Umkreis, welche davon
// zur Flotte gehören
async function handleFlyingBullsOgn(request) {
  const diag = {};
  try {
    await fetchFlyingBullsOgn(diag);
    return jsonResponse({ ok: true, radiusKm: FLYING_BULLS_OGN_KM, markers: diag.markers, matches: diag.matches, source: "Open Glider Network (live.glidernet.org)" }, 200, request);
  } catch (error) {
    return jsonResponse({ ok: false, error: errorMessage(error) }, 200, request);
  }
}

// Telegram-Meldung nur im Umkreis von 275 km um Grassau (auf Nutzerwunsch,
// 22.12.2026, mit den Jets und dem Kunstflugteam in der Liste): Start im
// Umkreis, sonst sobald die Maschine in den Umkreis einfliegt. Verfolgt
// (Status, Archiv, Flying-Bulls-Seite) wird weiter das ganze Suchgebiet.
const FLYING_BULLS_NOTIFY_KM = 275; // erst 150 km, auf Nutzerwunsch 275 km (22.12.2026)
const fbDistKm = (lat, lon) => (Number.isFinite(lat) && Number.isFinite(lon) ? haversineKm(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, lat, lon) : Infinity);
const fbDir = (lat, lon) => airfieldCompass(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, lat, lon);
// Startort (auf Nutzerwunsch, 22.12.2026): Start im Umkreis mit Platz aus der
// adsb.lol-Spur; von außen eingeflogen nur "Einflug im NW"; Flüge, die den
// Umkreis nie erreichen, behalten ihren gemessenen Startort. Beginnt die Spur
// am Boden, ist das ein Start (nicht "erstmals erfasst").
const fbStartText = (info) => (!info ? null : info.at ? info.text : info.onGround ? `gestartet ${info.text}` : `erstmals erfasst ${info.text}`);
const fbStartSentence = (info) => (!info ? null : info.at ? `Gestartet in ${info.text}.` : info.onGround ? `Gestartet ${info.text}.` : `Erstmals erfasst ${info.text}.`);
// Einträge von vor diesen Regeln einmal nachrechnen (größere Flugplatzliste,
// Start/Einflug/außerhalb), z. B. OE-GFB ab Köln/Bonn ("Eudenbach"): im Flug,
// bei der Landung und gespeicherte Einträge in Status und Archiv
function fbRepairOrigin(entry) {
  const oi = entry.originInfo;
  if (entry.originKind || !oi) return {};
  if (!Number.isFinite(oi.lat) || !Number.isFinite(oi.lon)) return { originKind: "unknown" };
  const re = describeFlightPoint(oi.lat, oi.lon, oi.altM, oi.onGround);
  if (re) re.t = oi.t;
  const takeoffAt = re && (re.at || re.onGround) && Number.isFinite(oi.t) ? oi.t : entry.takeoffAt;
  const firstIn = (Array.isArray(entry.path) ? entry.path : []).find((pt) => fbDistKm(pt.lat, pt.lon) <= FLYING_BULLS_NOTIFY_KM);
  if (fbDistKm(oi.lat, oi.lon) <= FLYING_BULLS_NOTIFY_KM) return { originKind: "start", origin: fbStartText(re), originInfo: re, takeoffAt };
  if (firstIn) return { originKind: "entry", origin: `Einflug im ${fbDir(firstIn.lat, firstIn.lon)}`, entryAt: firstIn.t || entry.takeoffAt, originInfo: re, takeoffAt };
  return { originKind: "outside", origin: fbStartText(re), originInfo: re, takeoffAt };
}
const FB_LINK = "Live verfolgen: https://hmmrmnn.github.io/r.u.d.i./flyingbulls.html";
const FB_ATTR = "(Daten: adsb.lol, ODbL)";

async function checkForFlyingBulls(env, aircraft) {
  requireKv(env);

  const now = Date.now();
  // Zuordnung über die Registrierung ODER das Rufzeichen: gemessen am
  // 17.12.2026 führt die adsb.lol-Datenbank den Hexcode 440d1e (P-51
  // OE-EFB, Rufzeichen "OEEFB") fälschlich als "OE-IZB, A320" -- nur
  // über die Registrierung wurde der Flug nie erkannt.
  const byReg = new Map();
  const regDbMismatch = new Set();
  for (const ac of aircraft) {
    const dbReg = String(ac.r || "").trim().toUpperCase();
    const reg = flyingBullsReg(ac);
    if (!reg) continue;
    // Datenbank führt eine andere Kennung (dann ist auch der Typ von dort falsch)
    if (dbReg && reg !== dbReg) regDbMismatch.add(reg);
    // Eintrag mit Position bevorzugen, falls die Maschine doppelt auftaucht
    if (!byReg.has(reg) || Number.isFinite(Number(ac.lat))) byReg.set(reg, ac);
  }

  const airborneRegs = new Set();
  for (const [reg, ac] of byReg) {
    const altitude = ac.alt_baro === "ground" ? 0 : Number(ac.alt_baro ?? ac.alt_geom);
    if (Number.isFinite(altitude) && altitude > 0) airborneRegs.add(reg);
  }

  const stored = (await env.RUDI_KV.get("flyingbulls:status", "json")) || [];
  const byRegStored = new Map(stored.map((entry) => [entry.reg, entry]));
  let changed = false;

  for (const reg of airborneRegs) {
    const ac = byReg.get(reg);
    const altRaw = ac.alt_baro === "ground" ? 0 : Number(ac.alt_baro ?? ac.alt_geom);
    const altitudeM = Number.isFinite(altRaw) ? Math.round(altRaw * 0.3048) : null;
    const speedKmh = Number.isFinite(Number(ac.gs)) ? Math.round(Number(ac.gs) * 1.852) : null;
    const track = Number.isFinite(Number(ac.track)) ? Math.round(Number(ac.track)) : null;
    const lat = Number.isFinite(Number(ac.lat)) ? Number(ac.lat) : null;
    const lon = Number.isFinite(Number(ac.lon)) ? Number(ac.lon) : null;
    const existing = byRegStored.get(reg);
    // Bei falscher Datenbank-Zuordnung ist auch der Typ von dort falsch
    const type = (regDbMismatch.has(reg) ? FLYING_BULLS_NAMES[reg] || existing?.type : String(ac.t || "").trim() || FLYING_BULLS_NAMES[reg] || existing?.type) || "Flugzeug";
    const callsign = String(ac.flight || "").trim() || reg;

    const isNewFlight = !existing || existing.airborne === false;

    if (isNewFlight) {
      // Startort aus gemessenen Positionen (siehe describeFlightPoint): erster
      // Punkt des laufenden Flugabschnitts aus der adsb.lol-Spur, sonst die
      // aktuelle Position. Gemessen: zwischen Start und erster Erkennung
      // liegen oft 20 km und mehr -- die Spur reicht weiter zurück.
      let firstPoint = { lat, lon, altM: altitudeM, onGround: false, t: now };
      const hex = String(ac.hex || "").trim().toLowerCase();
      if (env.ADSB_LOL_KEY && /^[0-9a-f]{6}$/.test(hex) && !(await adsbLolBackoffActive(env)) && (await adsbLolCount()) < ADSB_LOL_CRON_BUDGET) {
        try {
          const track = await fetchAdsbLolTrack(env, hex, false);
          const p0 = track.found ? track.path[0] : null;
          if (p0) firstPoint = { lat: p0.lat, lon: p0.lon, altM: p0.altM, onGround: p0.onGround, t: p0.t * 1000 };
        } catch (error) {
          logEvent("flyingbulls_track_failed", { reg, error: errorMessage(error) });
        }
      }
      const originInfo = describeFlightPoint(firstPoint.lat, firstPoint.lon, firstPoint.altM, firstPoint.onGround);
      if (originInfo) originInfo.t = firstPoint.t;
      const startInZone = fbDistKm(firstPoint.lat, firstPoint.lon) <= FLYING_BULLS_NOTIFY_KM;
      const nowInZone = fbDistKm(lat, lon) <= FLYING_BULLS_NOTIFY_KM;
      const originKind = startInZone ? "start" : nowInZone ? "entry" : "outside";
      const origin = originKind === "entry" ? `Einflug im ${fbDir(lat, lon)}` : fbStartText(originInfo);
      // echte Startzeit aus der Spur, wenn sie am Boden bzw. am Platz beginnt
      const takeoffAt = originInfo && (originInfo.at || originInfo.onGround) && Number.isFinite(firstPoint.t) ? firstPoint.t : now;
      const destination = null;

      // Additiv (auf Nutzerwunsch): Foto der Maschine über adsbdb,
      // siehe resolveAircraftPhoto(). Eigener try/catch, damit ein
      // Fehlschlag hier (kein Foto bekannt, adsbdb nicht erreichbar)
      // die Start-Erkennung selbst nicht gefährdet.
      let photoUrl = null;
      try {
        photoUrl = await resolveAircraftPhoto(env, reg);
      } catch (error) {
        logEvent("flyingbulls_photo_lookup_failed_toplevel", { reg, error: errorMessage(error) });
      }

      // Additiv (auf Nutzerwunsch, "Flugstrecke"): erstes Positions-
      // Sample für die geflogene Strecke -- siehe path-Fortschreibung im
      // "else"-Zweig unten und FLYING_BULLS_PATH_MAX_POINTS.
      const path = lat !== null && lon !== null ? [{ lat, lon, t: now }] : [];

      const near = startInZone || nowInZone;
      byRegStored.set(reg, {
        reg, hex: /^[0-9a-f]{6}$/.test(hex) ? hex : existing?.hex || FLYING_BULLS_HEX[reg] || null,
        type, callsign, origin, originKind, destination, originInfo, landingInfo: null, photoUrl,
        airborne: true, lat, lon, altitudeM, speedKmh, track, path,
        takeoffAt, entryAt: originKind === "entry" ? now : null, lastSeenAt: now, landedAt: null, missingSinceMs: null,
        notified: near,
      });
      changed = true;

      if (!near) {
        logEvent("flyingbulls_far", { registration: reg, km: Math.round(fbDistKm(lat, lon)) });
      } else {
        try {
          const alt = Number.isFinite(altitudeM) ? `, ${altitudeM.toLocaleString("de-DE")} m` : "";
          await sendTelegram(env, originKind === "entry"
            ? { title: "Flying Bulls im Umkreis ✈️", body: [`${type} (${reg}, ${callsign}): Einflug im ${fbDir(lat, lon)}, jetzt ${Math.round(fbDistKm(lat, lon))} km von Grassau${alt}.`, FB_LINK, FB_ATTR].join(" ") }
            : { title: "Flying Bulls in der Luft ✈️", body: [`${type} (${reg}, ${callsign}) ist gerade in der Luft.`, fbStartSentence(originInfo), FB_LINK, FB_ATTR].filter(Boolean).join(" ") });
          logEvent("flyingbulls_notified", { registration: reg, type, origin, destination });
        } catch (error) {
          logEvent("flyingbulls_notify_failed", { error: errorMessage(error) });
        }
      }
    } else {
      // Additiv (auf Nutzerwunsch, "Flugstrecke"): laufende Positions-
      // Historie des Fluges fortschreiben, damit flyingbulls.html die
      // tatsächlich geflogene Strecke als Linie zeichnen kann (statt nur
      // Start-/Zielort als Text, der bei Flügen ohne Flugplan ohnehin oft
      // "Unbekannt" ist). Gekappt auf FLYING_BULLS_PATH_MAX_POINTS.
      const prevPath = Array.isArray(existing.path) ? existing.path : [];
      const path = lat !== null && lon !== null
        ? [...prevPath, { lat, lon, t: now }].slice(-FLYING_BULLS_PATH_MAX_POINTS)
        : prevPath;

      const liveHex = String(ac.hex || "").trim().toLowerCase().replace(/^~/, "");
      // notified === false: Flug außerhalb des Umkreises begonnen, noch nicht
      // gemeldet (ältere Einträge ohne das Feld gelten als gemeldet)
      let notified = existing.notified;
      const km = fbDistKm(lat, lon);
      // Einträge von vor den neuen Startort-Regeln einmal nachrechnen (größere
      // Flugplatzliste, Start/Einflug/außerhalb), z. B. OE-GFB ab Köln/Bonn
      let originFix = fbRepairOrigin({ ...existing, path: prevPath });
      if (notified === false && km <= FLYING_BULLS_NOTIFY_KM) {
        notified = true;
        // von außen in den Umkreis eingeflogen: nur noch "Einflug im NW"
        originFix = { ...originFix, originKind: "entry", origin: `Einflug im ${fbDir(lat, lon)}`, entryAt: now };
        try {
          await sendTelegram(env, {
            title: "Flying Bulls im Umkreis ✈️",
            body: [
              `${type} (${reg}, ${callsign}): Einflug im ${fbDir(lat, lon)}, jetzt ${Math.round(km)} km von Grassau${Number.isFinite(altitudeM) ? `, ${altitudeM.toLocaleString("de-DE")} m` : ""}.`,
              FB_LINK, FB_ATTR,
            ].join(" "),
          });
          logEvent("flyingbulls_notified", { registration: reg, type, entered: Math.round(km) });
        } catch (error) {
          logEvent("flyingbulls_notify_failed", { error: errorMessage(error) });
        }
      }
      byRegStored.set(reg, {
        ...existing, ...originFix, hex: /^[0-9a-f]{6}$/.test(liveHex) ? liveHex : existing.hex || FLYING_BULLS_HEX[reg] || null,
        type, callsign, airborne: true,
        lat, lon, altitudeM, speedKmh, track, lastSeenAt: now,
        missingSinceMs: null, path, notified,
      });
      changed = true;
    }
  }

  // Landeerkennung: war laut gespeichertem Zustand in der Luft, taucht
  // jetzt aber nicht mehr im Luft-Set auf. WICHTIG (Fix, nach echtem
  // Vorfall: OE-FSE wurde an einem Tag 9x als "gestartet"/"gelandet"
  // erfasst, teils mit 0 Min Flugzeit, während FlightRadar24 für
  // denselben Tag nur 2-3 echte, lange Flüge zeigte) -- kurze ADS-B-
  // Signalaussetzer (schwaches Signal, Gelände, Antennen-Funklöcher)
  // ließen ein Flugzeug für einen einzelnen Check-Zyklus aus dem
  // Luft-Set verschwinden, was sofort als Landung galt; tauchte es im
  // nächsten Zyklus wieder auf, zählte das als neuer Start -- ein
  // einziger echter Flug wurde so in viele Kurzflüge zerstückelt.
  // Jetzt: ein Flugzeug gilt erst als gelandet, wenn es ununterbrochen
  // FLYING_BULLS_LANDED_GRACE_MS lang fehlt (mehrere Check-Zyklen),
  // nicht schon beim ersten Fehlschlag -- absorbiert kurze Aussetzer,
  // ohne echte Landungen nennenswert zu verzögern.
  const landedFlights = [];
  for (const [reg, entry] of byRegStored) {
    if (!entry.airborne || airborneRegs.has(reg)) continue;

    if (!entry.missingSinceMs) {
      byRegStored.set(reg, { ...entry, missingSinceMs: now });
      changed = true;
      continue;
    }

    if (now - entry.missingSinceMs >= FLYING_BULLS_LANDED_GRACE_MS) {
      // Landeort aus der letzten erfassten Position (siehe describeFlightPoint):
      // "am Platz" nur nah und tief, sonst wo das Signal zuletzt war.
      const landingInfo = describeFlightPoint(entry.lat, entry.lon, entry.altitudeM, false, 6);
      if (landingInfo) landingInfo.t = entry.lastSeenAt;
      const destination = landingInfo ? (landingInfo.at ? landingInfo.text : `zuletzt ${landingInfo.text}`) : entry.destination || null;
      const landed = { ...entry, ...fbRepairOrigin(entry), airborne: false, landedAt: entry.lastSeenAt, missingSinceMs: null, destination, landingInfo };
      byRegStored.set(reg, landed);
      landedFlights.push(landed);
      changed = true;
    }
  }

  let statusFixes = 5;
  for (const [reg, entry] of byRegStored) {
    if (statusFixes <= 0) break;
    if (entry.airborne || entry.originKind || !entry.originInfo) continue;
    byRegStored.set(reg, { ...entry, ...fbRepairOrigin(entry) });
    statusFixes -= 1;
    changed = true;
  }

  const archiveFixPending = !(await env.RUDI_KV.get("flyingbulls:originfix-v1"));
  if (landedFlights.length || archiveFixPending) {
    let archive = (await env.RUDI_KV.get("flyingbulls:archive", "json")) || [];
    let write = false;
    if (landedFlights.length) {
      archive = [...landedFlights, ...archive].slice(0, FLYING_BULLS_ARCHIVE_LIMIT);
      write = true;
    }
    if (archiveFixPending) {
      let budget = 5, pending = 0;
      archive = archive.map((f) => {
        if (f.originKind || !f.originInfo) return f;
        if (budget <= 0) { pending += 1; return f; }
        budget -= 1;
        write = true;
        return { ...f, ...fbRepairOrigin(f) };
      });
      if (!pending) await env.RUDI_KV.put("flyingbulls:originfix-v1", "1");
    }
    if (write) await env.RUDI_KV.put("flyingbulls:archive", JSON.stringify(archive));
  }

  if (changed) {
    await env.RUDI_KV.put("flyingbulls:status", JSON.stringify(Array.from(byRegStored.values())));
  }
}

// Region für Flying Bulls, Flugzeug-Alarm und Klassiker-Radar: 250 NM
// (463 km) um Salzburg-Grassau, deckt mehr ab als die bisherige
// aviradar-Liste. Der Klassiker-Radar braucht davon 285 km um Grassau.
const ADSB_LOL_REGION = { lat: 47.8, lon: 12.9, radiusNm: 250 };
// Nur tagsüber (Berliner Zeit), nachts fliegen die Flying Bulls nicht --
// spart Kontingent (etwa 450 statt 720 Abfragen am Tag).
const ADSB_LOL_REGION_HOURS = [6, 21];

async function fetchAdsbLolRegion(env) {
  if (!env.ADSB_LOL_KEY) return null;
  const hour = Number(new Date().toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: "Europe/Berlin" }));
  if (hour < ADSB_LOL_REGION_HOURS[0] || hour >= ADSB_LOL_REGION_HOURS[1]) return null;
  // 90 s Zwischenspeicher: Cron (alle 2 Min) und externer Auslöser
  // /flightalert/check sollen nicht doppelt abfragen.
  const cacheKey = new Request("https://rudi-cache.internal/adsblol/region");
  try {
    const hit = await caches.default.match(cacheKey);
    if (hit) return await hit.json();
  } catch {}
  if (await adsbLolBackoffActive(env)) return null;
  if ((await adsbLolCount()) >= ADSB_LOL_CRON_BUDGET) return null;
  const { lat, lon, radiusNm } = ADSB_LOL_REGION;
  const response = await adsbLolFetch(env, `${ADSB_LOL_API}/point/${lat}/${lon}/${radiusNm}`);
  if (response.status === 429) { await adsbLolStartBackoff(env, response); return null; }
  if (!response.ok) throw new Error(`adsb.lol HTTP ${response.status}`);
  const data = await response.json();
  const list = Array.isArray(data.ac) ? data.ac : Array.isArray(data.aircraft) ? data.aircraft : null;
  if (!list) throw new Error("adsb.lol: unerwartetes Format");
  try {
    await caches.default.put(cacheKey, new Response(JSON.stringify(list), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=90" } }));
  } catch {}
  return list;
}

// ---- Klassiker-Radar ------------------------------------------------------
// Siehe classics.js. Auf Nutzerwunsch zählt nur der Umkreis um Grassau --
// egal, ob man gerade zu Hause, in den Bergen oder in München ist: erst
// 100 km (19.12.2026), seit 22.12.2026 275 km wie bei den Flying Bulls.
// Gemeldet wird
//  - jeder Start im Umkreis, egal wohin, und
//  - jeder Einflug in den Umkreis, mit Kurs und nächster Annäherung an
//    Grassau als Vorlauf.
// Starts und Flüge weiter weg bleiben still. Zustand in KV "classics:state"
// ({ Kennung: Eintrag }), geschrieben bei Ereignissen (Start/Einflug,
// Landung, Umkreis verlassen) und während eines Flugs im Umkreis höchstens
// alle 10 Minuten -- schont das KV-Schreibkontingent.
const CLASSIC_ZONE_KM = 275;
// Verlassen erst 10 km jenseits davon: wer am Rand entlangfliegt, löst nicht
// bei jedem Pendeln über die Linie eine neue Meldung aus.
const CLASSIC_ZONE_EXIT_KM = CLASSIC_ZONE_KM + 10;
// Derselbe Flug (gleiche Etappe laut adsb.lol-Spur): nach einem Abstecher
// über die Austrittslinie frühestens nach 60 Minuten erneut melden, nach einer
// Empfangslücke im Tal gar nicht.
const CLASSIC_RENOTIFY_MS = 60 * 60 * 1000;
const CLASSIC_SAVE_EVERY_MS = 10 * 60 * 1000;
// Archiv der Klassiker-Flüge für die eigene Desktop-Seite (auf Nutzerwunsch,
// 22.12.2026: "Klassikerseite ... die letzten Flüge werden angezeigt"): ein
// Eintrag je Besuch im Umkreis, vom Start bzw. Einflug bis zur Landung bzw.
// zum Verlassen. Grobe Spur aus den gespeicherten Positionen (alle 10 Min,
// die feine Spur holt die Seite über /flights/track).
const CLASSIC_ARCHIVE_MAX = 300;
const CLASSIC_PATH_MAX = 150;
function classicFlightRecord(e) {
  return {
    id: `${e.key}:${e.since || e.startedAt || e.firstSeen || 0}`,
    key: e.key, reg: e.reg || null, hex: e.hex || null, type: e.type || null, name: e.name || null, cat: e.cat || null,
    kind: e.kind || null, origin: e.origin || null, startedAt: e.startedAt || e.since || null, since: e.since || null, legStart: e.legStart || null,
    endAt: e.end?.at || e.lastSeen || null, endReason: e.end?.reason || null, endText: e.end?.text || null,
    minKm: e.minKm ?? null,
    endPos: e.pos ? { lat: e.pos.lat, lon: e.pos.lon, altM: e.pos.altM, distKm: e.pos.distKm, dir: e.pos.dir } : null,
    path: (e.path || []).map(({ lat, lon, altM, t }) => ({ lat, lon, altM, t })),
    photoUrl: e.photoUrl || null,
  };
}
const CLASSIC_LOOKAHEAD_MIN = 60;
const CLASSIC_WATCH_BY_REG = new Map(CLASSIC_WATCH.map((w) => [w.reg, w]));
const CLASSIC_WATCH_BY_HEX = new Map(CLASSIC_WATCH.filter((w) => w.hex).map((w) => [w.hex, w]));
const CLASSIC_WATCH_BY_COMPACT = new Map(CLASSIC_WATCH.map((w) => [w.reg.replace(/-/g, ""), w]));

// Neu vergebene Kennzeichen, die die Datenbank noch als Klassiker führt
// (classics.js, CLASSIC_NOT): weder melden noch listen
const CLASSIC_NOT_HEX = new Set(CLASSIC_NOT.map((n) => n.hex).filter(Boolean));
const CLASSIC_NOT_REG = new Set(CLASSIC_NOT.map((n) => n.reg).filter(Boolean));
const classicExcluded = (hex, reg) => CLASSIC_NOT_HEX.has(String(hex || "").toLowerCase()) || CLASSIC_NOT_REG.has(String(reg || "").toUpperCase());

// Ultraleicht-Kennzeichen (D-M…) mit dem Typcode eines echten Klassikers sind
// Nachbauten: eine echte Bü 131, Bf 108 oder Bf 109 ist zu schwer für die
// UL-Klasse. Die Datenbank führt sie unter demselben Typcode wie die Originale.
const classicName = (reg, name) => (/^D-M/.test(String(reg || "").toUpperCase()) ? `${name} (Ultraleicht-Nachbau)` : name);

// Bekannte Klassiker aus der Datenbank (classics-known.js), per Hexcode
const CLASSIC_KNOWN_BY_HEX = new Map(CLASSIC_KNOWN.filter(([reg, hex]) => !classicExcluded(hex, reg)).map(([reg, hex, type]) => [hex, { reg, type }]));

function classicMatch(ac) {
  const hex = String(ac.hex || "").trim().toLowerCase().replace(/^~/, "");
  const known = CLASSIC_KNOWN_BY_HEX.get(hex) || null;
  const reg = String(ac.r || "").trim().toUpperCase() || known?.reg || "";
  const callsign = String(ac.flight || "").trim().toUpperCase();
  // Flying Bulls laufen über die eigene Erkennung, nicht doppelt melden
  if (FLYING_BULLS_REGISTRATIONS.has(reg) || flyingBullsReg(ac)) return null;
  // Kennzeichen neu vergeben: auch dann still, wenn adsb.lol den alten Typ liefert
  if (classicExcluded(hex, reg)) return null;
  const watch = CLASSIC_WATCH_BY_HEX.get(hex) || CLASSIC_WATCH_BY_REG.get(reg) || CLASSIC_WATCH_BY_COMPACT.get(callsign) || null;
  // Typ aus den Live-Daten, nur wenn "t" fehlt (oder "ZZZZ" = kein Typ
  // zugeordnet) aus der Datenbank. Liefert adsb.lol einen anderen Typ als die
  // Liste (Kennzeichen neu vergeben), gilt der Live-Typ -- vorher gewann hier
  // der Listen-Typ.
  const liveType = String(ac.t || "").trim().toUpperCase();
  const type = (liveType && liveType !== "ZZZZ" ? liveType : known?.type) || liveType || "";
  const classic = CLASSIC_TYPES[type] || null;
  if (!watch && !classic) return null;
  const key = watch ? watch.reg : reg || hex;
  if (!key) return null;
  return {
    key, reg: watch ? watch.reg : reg || null, hex: hex || null, type, callsign: callsign || null,
    name: watch ? watch.name : classicName(reg, classic[0]), cat: watch ? "watch" : classic[1], note: watch ? watch.note : null,
  };
}

const berlinHM = (ms) => new Date(ms).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });

// Nächste Annäherung an Grassau, wenn die Maschine Kurs und Tempo hält:
// gemessene Spur (track) und Geschwindigkeit über Grund, 60 Minuten
// vorausgerechnet.
function classicApproach(lat, lon, trackDeg, gsKt) {
  if (!Number.isFinite(trackDeg) || !Number.isFinite(gsKt) || gsKt < 20) return null;
  const nowKm = haversineKm(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, lat, lon);
  let best = { km: nowKm, min: 0, lat, lon };
  for (let min = 1; min <= CLASSIC_LOOKAHEAD_MIN; min++) {
    const p = projectPosition(lat, lon, trackDeg, gsKt, min);
    const km = haversineKm(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, p.lat, p.lon);
    if (km < best.km) best = { km, min, lat: p.lat, lon: p.lon };
  }
  return {
    receding: best.min === 0,
    approaching: best.min > 0 && best.km < nowKm - 3,
    cpaKm: Math.round(best.km),
    cpaMin: best.min,
    cpaDir: airfieldCompass(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, best.lat, best.lon),
    course: COMPASS_DE[Math.round((((trackDeg % 360) + 360) % 360) / 45) % 8],
  };
}

function classicApproachText(a) {
  if (!a) return null;
  if (a.receding) return `Kurs ${a.course}, entfernt sich von Grassau`;
  if (!a.approaching) return `Kurs ${a.course}, bleibt etwa ${a.cpaKm} km von Grassau entfernt`;
  if (a.cpaKm <= 5) return `Kurs ${a.course} direkt auf Grassau zu, in ca. ${a.cpaMin} min über Grassau`;
  return `Kurs ${a.course} Richtung Grassau: am nächsten in ca. ${a.cpaMin} min, ${a.cpaKm} km ${a.cpaDir} von Grassau`;
}

// Woher kommt die Maschine? kind: "start" (Start im Umkreis), "entry"
// (von außen eingeflogen) oder "seen" (im Umkreis aufgetaucht, Start
// unbekannt). info: erster Punkt der Spur bzw. Startplatz, sonst null.
function classicOriginText(kind, info, timeMs, dir) {
  const time = berlinHM(timeMs);
  if (kind === "start") return info?.at ? `Start ${time} in ${info.text}` : `Start ${time}${info ? `, ${info.text}` : ""}`;
  // Von außen eingeflogen: nur Richtung und Zeit (auf Nutzerwunsch, 22.12.2026)
  if (kind === "entry") return `Einflug ${time} im ${dir}`;
  return `im Umkreis aufgetaucht${info ? ` ${time}, ${info.text}` : ""}`;
}

async function checkForClassics(env, aircraft, source = null) {
  const now = Date.now();
  // Diagnose (gemessen statt vermutet): welche Quelle der Hintergrundlauf
  // nutzt und wie viele Flugzeuge sie liefert -- höchstens alle 30 Minuten
  // oder bei Quellenwechsel geschrieben.
  if (source) {
    const meta = await env.RUDI_KV.get("classics:meta", "json");
    if (!meta || meta.source !== source || now - (meta.at || 0) >= 30 * 60 * 1000) {
      await env.RUDI_KV.put("classics:meta", JSON.stringify({ source, aircraft: aircraft.length, at: now }));
    }
  }
  const state = (await env.RUDI_KV.get("classics:state", "json")) || {};
  let mustSave = false; // Ereignis: sofort schreiben
  let dirty = false; // nur neue Positionen: höchstens alle 10 Minuten
  const seenKeys = new Set();
  const notifications = [];
  const archiveAdds = [];
  // Neu vergebene Kennzeichen (CLASSIC_NOT): frühere Einträge aus Zustand und
  // Archiv entfernen (passiert einmal, danach gibt es keine mehr)
  let excludedRemoved = false;
  for (const [k, e] of Object.entries(state)) {
    if (classicExcluded(e.hex, e.reg || k)) { delete state[k]; mustSave = true; excludedRemoved = true; }
  }

  for (const ac of aircraft) {
    const m = classicMatch(ac);
    if (!m) continue;
    const lat = Number(ac.lat), lon = Number(ac.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const distKm = haversineKm(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, lat, lon);
    const dir = airfieldCompass(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, lat, lon);
    const entry = state[m.key];
    if (distKm > CLASSIC_ZONE_EXIT_KM) {
      // Umkreis verlassen: laufenden Besuch beenden, sonst nichts merken
      if (entry?.active) {
        state[m.key] = { ...entry, active: false, missingSinceMs: null, end: { at: now, reason: "left", text: `Umkreis Richtung ${dir} verlassen` } };
        archiveAdds.push(classicFlightRecord(state[m.key]));
        mustSave = true;
      }
      continue;
    }
    const altFt = ac.alt_baro === "ground" ? 0 : Number(ac.alt_baro ?? ac.alt_geom);
    if (!(Number.isFinite(altFt) && altFt > 0)) continue; // am Boden: Landung über die Fehlzeit unten
    // Zwischen Umkreis und Austrittslinie nur weiterverfolgen, nicht neu aufnehmen
    if (!entry?.active && distKm > CLASSIC_ZONE_KM) continue;
    seenKeys.add(m.key);
    const altM = Math.round(altFt * 0.3048);
    const gsKt = Number(ac.gs), trackDeg = Number(ac.track);
    const pos = {
      lat, lon, altM, distKm: Math.round(distKm), dir,
      gsKmh: Number.isFinite(gsKt) ? Math.round(gsKt * 1.852) : null,
      track: Number.isFinite(trackDeg) ? Math.round(trackDeg) : null, t: now,
    };
    const closest = entry?.closestKm == null || pos.distKm < entry.closestKm ? { closestKm: pos.distKm, closestAt: now } : {};
    const base = { key: m.key, reg: m.reg, hex: m.hex, type: m.type, callsign: m.callsign || entry?.callsign || null, name: m.name, cat: m.cat, note: m.note };

    const pt = { lat, lon, altM, t: now };
    if (entry?.active) {
      state[m.key] = { ...entry, ...base, ...closest, lastSeen: now, missingSinceMs: null, pos, minKm: Math.min(entry.minKm ?? pos.distKm, pos.distKm),
        path: [...(entry.path || []), pt].slice(-CLASSIC_PATH_MAX) };
      dirty = true;
      continue;
    }

    // Neu im Umkreis: Start oder Einflug? Die adsb.lol-Spur des laufenden
    // Flugs zeigt, wo er begann (gemessen) -- wenn das Kontingent reicht.
    let p0 = null;
    if (env.ADSB_LOL_KEY && m.hex && /^[0-9a-f]{6}$/.test(m.hex) &&
        !(await adsbLolBackoffActive(env)) && (await adsbLolCount()) < ADSB_LOL_CRON_BUDGET) {
      try {
        const track = await fetchAdsbLolTrack(env, m.hex, false);
        if (track.found) p0 = track.path[0];
      } catch (error) {
        logEvent("classics_track_failed", { key: m.key, error: errorMessage(error) });
      }
    }
    let kind, info, startedAt, legStart = null;
    if (p0) {
      // Spur: begann sie außerhalb, ist er eingeflogen; innen am Boden
      // oder tief am Platz ist es ein Start, sonst "aufgetaucht"
      legStart = p0.t;
      startedAt = p0.t * 1000;
      info = describeFlightPoint(p0.lat, p0.lon, p0.altM, p0.onGround);
      const inside = haversineKm(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, p0.lat, p0.lon) <= CLASSIC_ZONE_KM;
      kind = !inside ? "entry" : p0.onGround || info?.at ? "start" : "seen";
    } else {
      // Ohne Spur: tief am Flugplatz = Start, am Rand = Einflug
      startedAt = now;
      const here = describeFlightPoint(lat, lon, altM, false);
      kind = here?.at ? "start" : distKm >= CLASSIC_ZONE_KM - 15 ? "entry" : "seen";
      info = kind === "start" ? here : null;
    }
    // Nicht doppelt melden: dieselbe Etappe nach einer Empfangslücke nie,
    // nach einem Abstecher über die Austrittslinie erst nach 60 Minuten;
    // ohne Spur (Kontingent) gilt nur die 60-Minuten-Sperre.
    const recent = entry?.notifiedAt && now - entry.notifiedAt < CLASSIC_RENOTIFY_MS;
    const sameLeg = Boolean(legStart && entry?.notifiedLeg === legStart);
    const notify = sameLeg ? entry?.end?.reason === "left" && !recent : !(recent && !legStart);
    // Eingeflogen: der Besuch beginnt mit dem Einflug, die Spur (legStart)
    // reicht trotzdem bis zum Start zurück
    if (kind === "entry") startedAt = now;
    const origin = classicOriginText(kind, info, startedAt, dir);
    // Startpunkt der Etappe (adsb.lol-Spur) als Anfang der groben Spur
    const startPos = p0 ? { lat: p0.lat, lon: p0.lon, altM: p0.onGround ? 0 : p0.altM, t: p0.t * 1000 } : null;
    // Foto einmal je Maschine (adsbdb, zwischengespeichert)
    let photoUrl = entry?.photoUrl || null;
    if (!photoUrl && !entry?.photoTried) {
      try { photoUrl = await resolveAircraftPhoto(env, m.reg || m.hex); } catch {}
    }
    state[m.key] = {
      ...(entry || { firstSeen: now }),
      ...base, ...closest,
      active: true, lastSeen: now, missingSinceMs: null, pos, end: null, photoUrl, photoTried: true,
      ...(notify
        ? { visits: (entry?.visits || 0) + 1, kind, origin, startedAt, legStart, since: now, minKm: pos.distKm, notifiedAt: now, notifiedLeg: legStart,
          startPos: startPos || pt, path: [startPos, pt].filter(Boolean) }
        : { minKm: Math.min(entry?.minKm ?? pos.distKm, pos.distKm), path: [...(entry?.path || []), pt].slice(-CLASSIC_PATH_MAX) }),
    };
    mustSave = true;
    if (notify) notifications.push({ m, kind, origin, pos, approach: classicApproach(lat, lon, trackDeg, gsKt) });
  }

  // Landung: wie bei den Flying Bulls erst nach 15 Minuten ohne Signal
  for (const [key, entry] of Object.entries(state)) {
    if (!entry.active || seenKeys.has(key)) continue;
    if (!entry.missingSinceMs) { state[key] = { ...entry, missingSinceMs: now }; mustSave = true; continue; }
    if (now - entry.missingSinceMs >= FLYING_BULLS_LANDED_GRACE_MS) {
      const p = entry.pos || {};
      const info = describeFlightPoint(p.lat, p.lon, p.altM, false, 6);
      state[key] = {
        ...entry, active: false, missingSinceMs: null,
        end: { at: entry.lastSeen, reason: "lost", text: info ? (info.at ? `gelandet in ${info.text}` : `zuletzt ${info.text}`) : "Signal verloren" },
      };
      archiveAdds.push(classicFlightRecord(state[key]));
      mustSave = true;
    }
  }

  // Fotos nachladen (auf Nutzerwunsch, 22.12.2026): auch Einträge, deren Besuch
  // schon vor dem Foto-Abruf lief -- einmal je Maschine, höchstens 3 je Lauf
  // (adsbdb, Ergebnis in KV zwischengespeichert)
  let photoLookups = 0;
  for (const e of Object.values(state)) {
    if (photoLookups >= 3) break;
    if (e.photoUrl || e.photoTried || !(e.reg || e.hex)) continue;
    photoLookups += 1;
    try { e.photoUrl = await resolveAircraftPhoto(env, e.reg || e.hex); } catch {}
    e.photoTried = true;
    mustSave = true;
  }

  const lastSave = Math.max(0, ...Object.values(state).map((e) => e.savedAt || 0));
  if (mustSave || (dirty && now - lastSave >= CLASSIC_SAVE_EVERY_MS)) {
    for (const e of Object.values(state)) {
      e.savedAt = now;
      // Spur beendeter Besuche steht im Archiv; im Zustand nur so lange, wie
      // derselbe Flug noch fortgesetzt werden kann (hält "classics:state" klein)
      if (!e.active && e.path && (e.end?.at || 0) < now - 2 * CLASSIC_RENOTIFY_MS) delete e.path;
    }
    await env.RUDI_KV.put("classics:state", JSON.stringify(state));
  }
  if (archiveAdds.length || excludedRemoved) {
    // Fortgesetzter Besuch (gleiche Etappe) ersetzt seinen älteren Eintrag
    const archive = (await env.RUDI_KV.get("classics:archive", "json")) || [];
    const ids = new Set(archiveAdds.map((r) => r.id));
    const merged = [...archiveAdds, ...archive.filter((r) => !ids.has(r.id) && !classicExcluded(r.hex, r.reg || r.key))]
      .sort((a, b) => (b.endAt || 0) - (a.endAt || 0)).slice(0, CLASSIC_ARCHIVE_MAX);
    await env.RUDI_KV.put("classics:archive", JSON.stringify(merged));
  }

  // Meldungen: einzeln, ab zwei im selben Lauf als eine Sammelmeldung
  const md = (text) => String(text).replace(/([_*`[])/g, "\\$1");
  const LINK = "Live: https://hmmrmnn.github.io/r.u.d.i./desktop.html#flightradar";
  const ATTR = "(Daten: adsb.lol, ODbL)";
  const describe = ({ m, origin, pos, approach }) => {
    const id = [m.reg, m.callsign && m.callsign !== (m.reg || "").replace(/-/g, "") ? m.callsign : null].filter(Boolean).join(", ") || m.hex;
    const nowText = `Jetzt ${pos.distKm} km ${pos.dir} von Grassau, ${pos.altM.toLocaleString("de-DE")} m${pos.gsKmh ? `, ${pos.gsKmh} km/h` : ""}`;
    return md(`${m.name} (${id}): ${origin}. ${nowText}.${approach ? ` ${classicApproachText(approach)}.` : ""}`);
  };
  const catTitle = { watch: "Beobachtete Maschine", warbird: "Warbird", oldtimer: "Oldtimer" };
  const titleFor = ({ m, kind, approach }) => {
    const who = catTitle[m.cat] || "Klassiker";
    const toward = approach?.approaching && approach.cpaKm <= 15 ? ", Kurs auf Grassau" : "";
    if (kind === "start") return `${who} gestartet${toward} ✈️`;
    if (kind === "entry") return `${who} fliegt in den ${CLASSIC_ZONE_KM}-km-Umkreis ein${toward} ✈️`;
    return `${who} im ${CLASSIC_ZONE_KM}-km-Umkreis${toward} ✈️`;
  };
  const messages = notifications.length >= 2
    ? [{ title: `${notifications.length} Klassiker im ${CLASSIC_ZONE_KM}-km-Umkreis ✈️`, body: [...notifications.map((n) => `• ${describe(n)}`), `${LINK} ${ATTR}`].join("\n") }]
    : notifications.map((n) => ({ title: titleFor(n), body: `${describe(n)}\n${LINK} ${ATTR}` }));
  for (const msg of messages) {
    try {
      await sendTelegram(env, msg);
      logEvent("classics_notified", { count: notifications.length });
    } catch (error) {
      logEvent("classics_notify_failed", { error: errorMessage(error) });
    }
  }
}

async function handleClassicsArchive(request, env) {
  requireKv(env);
  const limit = Math.min(CLASSIC_ARCHIVE_MAX, Math.max(1, Number(new URL(request.url).searchParams.get("limit")) || 50));
  const archive = ((await env.RUDI_KV.get("classics:archive", "json")) || []).filter((r) => !classicExcluded(r.hex, r.reg || r.key));
  // Fotos, die erst nach dem Flug gefunden wurden, aus dem Zustand ergänzen
  const state = (await env.RUDI_KV.get("classics:state", "json")) || {};
  // Grobe Spur nur für die 25 neuesten Flüge (Karte), sonst bleibt die Antwort klein
  const flights = archive.slice(0, limit).map((r, i) => ({ ...r, path: i < 25 ? r.path : [], photoUrl: r.photoUrl || state[r.key]?.photoUrl || null }));
  return jsonResponse({ zoneKm: CLASSIC_ZONE_KM, total: archive.length, flights, ...ADSB_LOL_ATTRIBUTION }, 200, request);
}

async function handleClassics(request, env) {
  requireKv(env);
  const state = (await env.RUDI_KV.get("classics:state", "json")) || {};
  const meta = await env.RUDI_KV.get("classics:meta", "json");
  // Nur Maschinen, die im Umkreis waren (Einträge aus einem früheren,
  // größeren Radar weiter draußen fallen weg)
  const entries = Object.values(state)
    .filter((e) => !classicExcluded(e.hex, e.reg || e.key))
    .filter((e) => e.visits || e.active || (e.pos?.distKm ?? Infinity) <= CLASSIC_ZONE_KM)
    .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  const seen = new Set(entries.flatMap((e) => [e.reg, e.key].filter(Boolean)));
  // Bekannte Klassiker aus der Datenbank, ohne Doppelungen: Maschinen der
  // Beobachtungsliste und der Flying Bulls stehen schon dort, neu vergebene
  // Kennzeichen (CLASSIC_NOT) gar nicht
  const knownList = CLASSIC_KNOWN.filter(([reg, hex]) => !classicExcluded(hex, reg) &&
    !CLASSIC_WATCH_BY_REG.has(reg) && !CLASSIC_WATCH_BY_HEX.has(hex) &&
    !FLYING_BULLS_REGISTRATIONS.has(reg) && !FLYING_BULLS_BY_HEX.has(hex));
  return jsonResponse({
    zoneKm: CLASSIC_ZONE_KM,
    lastRun: meta,
    watch: CLASSIC_WATCH.map(({ reg, name, note, source }) => ({ reg, name, note, source, seen: seen.has(reg) })),
    // Bekannte Klassiker aus der Datenbank, die noch nicht im Umkreis waren
    known: knownList.filter(([reg]) => !seen.has(reg)).map(([reg, hex, type]) => ({ reg, hex, type, name: classicName(reg, CLASSIC_TYPES[type]?.[0] || type), cat: CLASSIC_TYPES[type]?.[1] || "oldtimer" })),
    knownTotal: knownList.length,
    entries,
    ...ADSB_LOL_ATTRIBUTION,
  }, 200, request);
}

async function checkForInterestingFlight(env) {
  requireKv(env);

  if (!env.AVIRADAR_API_BINDING) {
    logEvent("flightalert_check_skipped", { reason: "AVIRADAR_API_BINDING fehlt" });
    return;
  }

  // Erste Wahl: frische Positionen von adsb.lol (Schlüssel ADSB_LOL_KEY),
  // tagsüber. Gemessen am 17.12.2026: die aviradar-Liste hing 15 Minuten
  // fest, der B-25-Start wurde dadurch erst 34,6 Minuten später gemeldet.
  // Rückfall: aviradar-Worker wie bisher.
  let aircraft = await fetchAdsbLolRegion(env).catch((error) => {
    logEvent("flightalert_adsblol_failed", { error: errorMessage(error) });
    return null;
  });
  const source = aircraft ? "adsb.lol" : "aviradar";
  if (!aircraft) {
    try {
      const response = await env.AVIRADAR_API_BINDING.fetch(
        new Request(`${AVIRADAR_API}/aircraft`, { headers: { Accept: "application/json" } })
      );
      const data = await response.json();
      aircraft = Array.isArray(data.ac) ? data.ac : [];
    } catch (error) {
      logEvent("flightalert_check_failed", { error: errorMessage(error) });
      return;
    }
  }

  // Nutzt dieselben, schon abgerufenen Flugzeugdaten, dazu tagsüber das
  // Open Glider Network für die Segelflugzeuge der Flotte (Blaník)
  let fbAircraft = aircraft;
  const berlinHour = Number(new Date().toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: "Europe/Berlin" }));
  if (berlinHour >= ADSB_LOL_REGION_HOURS[0] && berlinHour < ADSB_LOL_REGION_HOURS[1]) {
    try {
      const ogn = await fetchFlyingBullsOgn();
      if (ogn.length) fbAircraft = [...aircraft, ...ogn];
    } catch (error) {
      logEvent("flyingbulls_ogn_failed", { error: errorMessage(error) });
    }
  }
  await checkForFlyingBulls(env, fbAircraft);

  // Klassiker-Radar (alte Flugzeuge rund um Grassau), eigener try/catch:
  // ein Fehler hier darf den Flugzeug-Alarm nicht verhindern.
  try {
    await checkForClassics(env, aircraft, source);
  } catch (error) {
    logEvent("classics_check_failed", { error: errorMessage(error) });
  }

  let closestMatch = null;

  for (const ac of aircraft) {
    const lat = Number(ac.lat);
    const lon = Number(ac.lon);
    const track = Number(ac.track ?? ac.true_heading ?? ac.mag_heading);
    const gs = Number(ac.gs);

    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(track) || !Number.isFinite(gs)) {
      continue;
    }

    const reason = classifyInterestingAircraft(ac);
    if (!reason) continue;

    // WICHTIG (beim Testen gefunden, 26.08.2026): Eine einzelne Prüfung
    // GENAU bei +30 Min übersieht schnelle Flugzeuge, die Grassau schon
    // VOR Ablauf der 30 Minuten passieren -- die Projektion zeigt dann
    // fälschlich "weit weg", weil das Flugzeug zu diesem Zeitpunkt schon
    // wieder auf der anderen Seite vorbeigeflogen ist. Stattdessen wird
    // die Position zu mehreren Zeitpunkten innerhalb der nächsten 30 Min
    // geprüft und der jeweils kleinste Abstand genommen -- damit wird
    // der tatsächliche kürzeste Vorbeiflug-Abstand erfasst, egal wann
    // genau er innerhalb des Fensters stattfindet.
    let closestApproachKm = Infinity;
    for (let minutesAhead = 5; minutesAhead <= FLIGHT_ALERT_LOOKAHEAD_MINUTES; minutesAhead += 5) {
      const projected = projectPosition(lat, lon, track, gs, minutesAhead);
      const d = haversineKm(GRASSAU_CENTER.lat, GRASSAU_CENTER.lon, projected.lat, projected.lon);
      if (d < closestApproachKm) closestApproachKm = d;
    }
    const distanceKm = closestApproachKm;

    if (distanceKm > FLIGHT_ALERT_RADIUS_KM) continue;

    if (!closestMatch || distanceKm < closestMatch.distanceKm) {
      closestMatch = {
        reason,
        distanceKm: Math.round(distanceKm * 10) / 10,
        callsign: String(ac.flight || "").trim() || null,
        registration: ac.r || null,
        type: ac.t || null,
        operator: ac.ownOp || null,
        altitudeFt: Number.isFinite(Number(ac.alt_baro)) ? Number(ac.alt_baro) : null,
      };
    }
  }

  if (!closestMatch) return;

  // WICHTIG (Fix 01.09.2026, nach echtem Fall: ein Rettungshubschrauber
  // mit "Ungewöhnliche Airline"-Treffer hat einen echten A400M-Alarm
  // überschrieben, bevor er auf dem Display sichtbar wurde -- weil wir
  // bisher IMMER den neuesten Treffer unconditional gespeichert haben).
  // Jetzt: ein neuer Treffer überschreibt einen noch aktiven (< 45 Min
  // alten) bestehenden Alarm nur, wenn er mindestens genauso wichtig
  // ist. Reihenfolge: Militär > Widebody > Ungewöhnliche Airline.
  const existing = await env.RUDI_KV.get("flightalert:state", "json");
  if (existing?.detectedAt) {
    const existingAgeMinutes = (Date.now() - Date.parse(existing.detectedAt)) / 60000;
    if (existingAgeMinutes < FLIGHT_ALERT_WINDOW_MINUTES) {
      const existingPriority = reasonPriority(existing.reason);
      const newPriority = reasonPriority(closestMatch.reason);
      if (newPriority < existingPriority) {
        logEvent("flightalert_kept_higher_priority", {
          existing: existing.reason,
          skipped: closestMatch.reason,
        });
        return;
      }
    }
  }

  await env.RUDI_KV.put(
    "flightalert:state",
    JSON.stringify({
      ...closestMatch,
      detectedAt: new Date().toISOString(),
    })
  );

  logEvent("flightalert_detected", closestMatch);
}

/**
 * Ordnet einen Erkennungsgrund-String einer Priorität zu, damit ein
 * neuer, weniger wichtiger Treffer einen noch aktiven wichtigeren
 * Alarm nicht überschreibt (siehe Kommentar oben bei der Nutzung).
 */
function reasonPriority(reason) {
  const text = String(reason || "");
  if (text.startsWith("Militär")) return 3;
  if (text.startsWith("Widebody")) return 2;
  if (text.startsWith("Ungewöhnliche Airline")) return 1;
  return 0;
}

async function handleFlightAlertCheck(request, env) {
  await checkForInterestingFlight(env);
  return jsonResponse({ checked: true }, 200, request);
}

async function handleFlightAlert(request, env) {
  requireKv(env);

  const state = await env.RUDI_KV.get("flightalert:state", "json");

  if (!state) {
    return jsonResponse({ active: false, reason: "Noch kein interessantes Flugzeug erkannt" }, 200, request);
  }

  const ageMinutes = (Date.now() - Date.parse(state.detectedAt)) / 60000;

  return jsonResponse(
    {
      active: ageMinutes < FLIGHT_ALERT_WINDOW_MINUTES,
      ageMinutes: Math.round(ageMinutes),
      ...state,
    },
    200,
    request
  );
}

/**
 * Nachträgliches Foto-Backfill für Status-/Archiv-Einträge. Zwei Fälle:
 *
 * 1. Registrierung ist in FLYING_BULLS_PHOTOS kuratiert: der dort
 *    hinterlegte Wert gewinnt IMMER, auch wenn der Eintrag schon ein
 *    (anderes) photoUrl gespeichert hat. WICHTIG (Fix, nach echtem
 *    Vorfall: nach der Umstellung von FLYING_BULLS_PHOTOS auf die
 *    offizielle flyingbulls.at-Seite zeigte OE-FSE weiterhin das alte,
 *    schon vorher in KV gespeicherte Wikimedia-Foto -- die Heilung lief
 *    bis dahin nur bei LEERER photoUrl, ein bereits gefüllter, jetzt
 *    veralteter Wert wurde nie erneut geprüft) -- so schlägt eine
 *    Änderung an der kuratierten Liste beim nächsten Status-/Archiv-
 *    Abruf automatisch auf alle schon gespeicherten Einträge durch,
 *    ohne dass dafür extra Migrationscode nötig wäre.
 * 2. Registrierung ist NICHT kuratiert: wie bisher nur auffüllen, wenn
 *    noch kein Foto bekannt ist (ganz ohne Feld, oder photoUrl: null --
 *    adsbdb hatte beim letzten Versuch keins).
 *
 * Bleibt günstig: der kuratierte Pfad ist ein reiner Objekt-Lookup ohne
 * Netzwerk-/KV-Zugriff.
 */
async function enrichMissingPhotos(env, items) {
  let changed = false;
  const enriched = await Promise.all(
    items.map(async (item) => {
      if (!item.reg) return item;

      const curated = FLYING_BULLS_PHOTOS[item.reg];
      if (curated) {
        if (item.photoUrl === curated) return item;
        changed = true;
        return { ...item, photoUrl: curated };
      }

      if (item.photoUrl) return item;
      try {
        const photoUrl = await resolveAircraftPhoto(env, item.reg);
        if (!photoUrl) return item;
        changed = true;
        return { ...item, photoUrl };
      } catch (error) {
        logEvent("flyingbulls_photo_backfill_failed", { reg: item.reg, error: errorMessage(error) });
        return item;
      }
    })
  );
  return { items: enriched, changed };
}

/**
 * Selbstheilung für Archiv-Einträge, die VOR dem Gnadenfrist-Fix (siehe
 * FLYING_BULLS_LANDED_GRACE_MS) geschrieben wurden: ein echter Flug
 * wurde durch kurze ADS-B-Signalaussetzer in mehrere Kurz-"Flüge"
 * zerstückelt (gleicher Vorfall wie der, der zum Gnadenfrist-Fix
 * führte -- die schon archivierten Fragmente blieben davon aber
 * unberührt, weil sie ja nicht neu geschrieben werden). Wendet denselben
 * Maßstab rückwirkend an: Flüge DERSELBEN Registrierung, deren Lücke
 * zwischen Landung und nächstem Start unter der Gnadenfrist liegt,
 * werden zu einem Flug zusammengeführt (frühester Start, spätester
 * Landezeitpunkt, Positions-Historien verkettet).
 */
function mergeFragmentedArchiveEntries(archive) {
  const byReg = new Map();
  for (const entry of archive) {
    if (!byReg.has(entry.reg)) byReg.set(entry.reg, []);
    byReg.get(entry.reg).push(entry);
  }

  const merged = [];
  let changed = false;
  for (const entries of byReg.values()) {
    entries.sort((a, b) => a.takeoffAt - b.takeoffAt);
    let current = null;
    for (const entry of entries) {
      if (current && Number.isFinite(current.landedAt) && entry.takeoffAt - current.landedAt < FLYING_BULLS_LANDED_GRACE_MS) {
        current = {
          ...current,
          landedAt: entry.landedAt,
          lastSeenAt: entry.landedAt,
          origin: current.origin || entry.origin,
          destination: current.destination || entry.destination,
          photoUrl: current.photoUrl || entry.photoUrl,
          path: [...(current.path || []), ...(entry.path || [])].slice(-FLYING_BULLS_PATH_MAX_POINTS),
        };
        changed = true;
      } else {
        if (current) merged.push(current);
        current = entry;
      }
    }
    if (current) merged.push(current);
  }

  merged.sort((a, b) => b.takeoffAt - a.takeoffAt);
  return { items: merged, changed };
}

/**
 * Liest nur den von checkForFlyingBulls gepflegten Zustand aus KV --
 * macht selbst keinen aviradar-api-Aufruf, bleibt also auch dann
 * schnell/günstig, wenn flyingbulls.html alle paar Sekunden pollt.
 */
async function handleFlyingBullsStatus(request, env) {
  requireKv(env);
  const stored = (await env.RUDI_KV.get("flyingbulls:status", "json")) || [];
  const { items, changed } = await enrichMissingPhotos(env, stored);
  if (changed) await env.RUDI_KV.put("flyingbulls:status", JSON.stringify(items));
  return jsonResponse({ aircraft: items.map(withFlyingBullsHex), ...ADSB_LOL_ATTRIBUTION }, 200, request);
}

/**
 * Liest flyingbulls:archive und wendet mergeFragmentedArchiveEntries an
 * (Selbstheilung, schreibt bei Änderung zurück nach KV) -- gemeinsam
 * genutzt von handleFlyingBullsArchive UND handleFlyingBullsStats, damit
 * Kennzahlen auch dann korrekt sind, wenn /flyingbulls/archive selbst
 * länger nicht aufgerufen wurde.
 */
async function getCleanFlyingBullsArchive(env) {
  const archive = (await env.RUDI_KV.get("flyingbulls:archive", "json")) || [];
  const { items, changed } = mergeFragmentedArchiveEntries(archive);
  if (changed) await env.RUDI_KV.put("flyingbulls:archive", JSON.stringify(items));
  return items;
}

/**
 * Liest das Flug-Archiv (abgeschlossene Flüge, neueste zuerst). Optional
 * ?limit=N, sonst alle gespeicherten (max. FLYING_BULLS_ARCHIVE_LIMIT).
 */
async function handleFlyingBullsArchive(request, env) {
  requireKv(env);
  const mergedArchive = await getCleanFlyingBullsArchive(env);
  const { items, changed: photoChanged } = await enrichMissingPhotos(env, mergedArchive);
  if (photoChanged) await env.RUDI_KV.put("flyingbulls:archive", JSON.stringify(items));
  const limitParam = Number(new URL(request.url).searchParams.get("limit"));
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.floor(limitParam) : items.length;
  // Das Archiv ist eine aus adsb.lol-Positionen abgeleitete Datenbank und
  // wird deshalb selbst offen unter der ODbL 1.0 angeboten (Share-Alike).
  // Einzelne ältere Einträge stammen aus dem OpenSky-Network-Nachladen.
  return jsonResponse({
    flights: items.slice(0, limit).map(withFlyingBullsHex),
    ...ADSB_LOL_ATTRIBUTION,
    databaseLicense: "Dieses Archiv steht unter der Open Database License (ODbL) 1.0: https://opendatacommons.org/licenses/odbl/1-0/",
    additionalSources: ["The OpenSky Network, https://opensky-network.org (Nachladen älterer Flüge)"],
  }, 200, request);
}

// Aus "path" abgeleitete Gesamt-Flugdistanz -- nutzt das schon
// vorhandene haversineKm (siehe oben, ursprünglich für die Berg-
// Distanzen) statt einer zweiten eigenen Implementierung.
function pathDistanceKm(path) {
  if (!Array.isArray(path) || path.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += haversineKm(path[i - 1].lat, path[i - 1].lon, path[i].lat, path[i].lon);
  }
  return total;
}

/**
 * Additiv (auf Nutzerwunsch, "Welche Fakten kann man noch aus den Daten
 * ableiten?"): aus dem (schon fragment-bereinigten) Archiv abgeleitete
 * Kennzahlen -- Gesamtflugstunden, Distanz (aus den path-Punkten per
 * Haversine), meistgeflogene Flugzeuge, längster Flug, letzte 30 Tage.
 * Rein lesend/berechnend, schreibt selbst nichts nach KV.
 */
function computeFlyingBullsStats(archive) {
  const now = Date.now();
  const THIRTY_DAYS_MS = 30 * 24 * 3600 * 1000;

  let totalFlightMinutes = 0;
  let totalDistanceKm = 0;
  let last30Flights = 0;
  let last30Minutes = 0;
  let longestFlight = null;
  const byReg = new Map();

  for (const f of archive) {
    if (!Number.isFinite(f.takeoffAt) || !Number.isFinite(f.landedAt)) continue;
    const minutes = Math.max(0, (f.landedAt - f.takeoffAt) / 60000);
    totalFlightMinutes += minutes;
    totalDistanceKm += pathDistanceKm(f.path);

    if (now - f.takeoffAt <= THIRTY_DAYS_MS) {
      last30Flights += 1;
      last30Minutes += minutes;
    }

    if (!longestFlight || minutes > longestFlight.minutes) {
      longestFlight = { reg: f.reg, type: f.type, minutes: Math.round(minutes), takeoffAt: f.takeoffAt, landedAt: f.landedAt };
    }

    const entry = byReg.get(f.reg) || { reg: f.reg, type: f.type, flights: 0, minutes: 0 };
    entry.flights += 1;
    entry.minutes += minutes;
    entry.type = f.type || entry.type;
    byReg.set(f.reg, entry);
  }

  const topAircraft = Array.from(byReg.values())
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 5)
    .map((e) => ({ reg: e.reg, type: e.type, flights: e.flights, minutes: Math.round(e.minutes) }));

  return {
    totalFlights: archive.length,
    totalFlightMinutes: Math.round(totalFlightMinutes),
    totalDistanceKm: Math.round(totalDistanceKm),
    last30Days: { flights: last30Flights, minutes: Math.round(last30Minutes) },
    topAircraft,
    longestFlight,
  };
}

async function handleFlyingBullsStats(request, env) {
  requireKv(env);
  const archive = await getCleanFlyingBullsArchive(env);
  return jsonResponse({ ...computeFlyingBullsStats(archive), ...ADSB_LOL_ATTRIBUTION }, 200, request);
}

/* =========================================================
   FLYING-BULLS-BACKFILL ÜBER OPENSKY NETWORK (auf Nutzerwunsch)

   flyingbulls:archive (siehe oben) zeichnet nur Flüge AB JETZT auf --
   die Live-Quelle (aviradar-api) kennt keine Vergangenheit. Für echte
   Flughistorie (Tage/Wochen zurück) gibt es OpenSky Network: deren
   kostenlose REST-API liefert historische Flugsegmente pro ICAO24-
   Hexcode. Zwei Schritte nötig, weil OpenSky nur Hexcodes kennt, wir
   aber Registrierungen (z.B. "OE-LDM") haben:

     1. Registrierung -> Hexcode über adsbdb (dieselbe Quelle wie die
        Routen-Lookups anderswo im Worker), dauerhaft in KV gecacht.
     2. Hexcode -> historische Flüge über OpenSky (OAuth2 Client-
        Credentials), in 30-Tage-Fenstern (API-Obergrenze pro Anfrage).

   Einmalig/manuell auszulösen über GET /flyingbulls/backfill?days=N,
   läuft NICHT automatisch im Cron mit (anders als checkForFlyingBulls)
   -- das ist Nachholen alter Daten, kein laufendes Monitoring.

   Benötigt: Secrets OPENSKY_CLIENT_ID/OPENSKY_CLIENT_SECRET (kostenloser
   Account unter opensky-network.org, dort unter Account -> "Api Client"
   ein Client-Credentials-Paar erzeugen).

   WICHTIG: Beim Bauen in dieser Sandbox war kein Zugriff auf externe
   Hosts möglich, dieser Teil ist also NICHT gegen die echte OpenSky-
   API getestet -- Feldnamen/Limits folgen der öffentlichen OpenSky-
   Doku, ein erster echter Lauf kann noch Anpassungen brauchen.
   ========================================================= */

const ADSBDB_API = "https://api.adsbdb.com/v0";
const OPENSKY_TOKEN_URL = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";
const OPENSKY_API = "https://opensky-network.org/api";

/**
 * Registrierung -> ICAO24-Hexcode über adsbdb, dauerhaft in KV gecacht
 * (ändert sich für dasselbe Flugzeug praktisch nie).
 */
async function resolveIcao24(env, reg) {
  const kvKey = `flyingbulls:hex:${reg}`;
  const cached = await env.RUDI_KV.get(kvKey);
  if (cached) return cached;

  const response = await fetch(`${ADSBDB_API}/aircraft/${encodeURIComponent(reg)}`, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`adsbdb HTTP ${response.status}`);
  const data = await response.json();
  const hex = data?.response?.aircraft?.mode_s || data?.response?.mode_s || null;
  if (!hex) throw new Error("adsbdb lieferte keinen mode_s/Hexcode");

  const normalized = String(hex).trim().toLowerCase();
  await env.RUDI_KV.put(kvKey, normalized);
  return normalized;
}

/**
 * Registrierung -> Foto-URL über adsbdb (auf Nutzerwunsch, fürs Bild/
 * die Illustration auf flyingbulls.html). Dauerhaft in KV gecacht --
 * auch ein negatives Ergebnis (kein Foto gefunden), damit nicht bei
 * jedem Start erneut angefragt wird. Eigenständig von resolveIcao24,
 * weil checkForFlyingBulls() (Live-Erkennung) bisher keinen adsbdb-
 * Aufruf macht und keinen Hexcode braucht, nur das Foto.
 */
async function resolveAircraftPhoto(env, reg) {
  // Kuratierte Liste hat Vorrang (siehe FLYING_BULLS_PHOTOS) -- kein
  // KV-Zugriff nötig, einfacher Objekt-Lookup, deckt die gesamte feste
  // Flotte ab.
  if (FLYING_BULLS_PHOTOS[reg]) return FLYING_BULLS_PHOTOS[reg];

  const kvKey = `flyingbulls:photo:${reg}`;
  const cached = await env.RUDI_KV.get(kvKey, "json");
  if (cached) return cached.url;

  let url = null;
  try {
    const response = await fetch(`${ADSBDB_API}/aircraft/${encodeURIComponent(reg)}`, {
      headers: { Accept: "application/json", "User-Agent": "RUDI-Weatherstation/1.0 (+https://hmmrmnn.github.io/r.u.d.i./)" },
    });
    if (response.ok) {
      const data = await response.json();
      const aircraft = data?.response?.aircraft || null;
      url = aircraft?.url_photo_thumbnail || aircraft?.url_photo || null;
    }
  } catch (error) {
    logEvent("flyingbulls_photo_lookup_failed", { reg, error: errorMessage(error) });
  }

  await env.RUDI_KV.put(kvKey, JSON.stringify({ url }));
  return url;
}

// Modul-weiter In-Memory-Cache für die Laufzeit dieser Worker-Instanz --
// erspart bei vielen Registrierungen in Folge unnötige Token-Anfragen.
// openSkyTokenPromise verhindert zusätzlich, dass mehrere gleichzeitig
// laufende Backfill-Anfragen (siehe Promise.all weiter unten) parallel
// je einen eigenen Token holen.
let openSkyTokenCache = null;
let openSkyTokenPromise = null;

async function getOpenSkyToken(env) {
  if (!env.OPENSKY_CLIENT_ID || !env.OPENSKY_CLIENT_SECRET) {
    throw new Error("OPENSKY_CLIENT_ID oder OPENSKY_CLIENT_SECRET ist nicht gesetzt (Cloudflare → rudi → Settings → Variables and secrets)");
  }
  if (openSkyTokenCache && openSkyTokenCache.expiresAt > Date.now() + 10000) {
    return openSkyTokenCache.token;
  }
  if (!openSkyTokenPromise) {
    openSkyTokenPromise = (async () => {
      const response = await fetch(OPENSKY_TOKEN_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          // WICHTIG (Fix, nach echtem 522-Vorfall): ohne eigenen
          // User-Agent kam vom Cloudflare-Workers-Netzwerk aus nur ein
          // Cloudflare-522 ("Connection timed out") zurück, während
          // derselbe Request vom normalen Browser aus eine echte
          // Antwort bekam -- OpenSky scheint pauschale/anonyme
          // Datacenter-Anfragen ohne UA-Kennung anders zu behandeln.
          "User-Agent": "RUDI-Weatherstation/1.0 (+https://hmmrmnn.github.io/r.u.d.i./)",
        },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: env.OPENSKY_CLIENT_ID,
          client_secret: env.OPENSKY_CLIENT_SECRET,
        }),
      });
      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        throw new Error(`OpenSky-Token-Anfrage fehlgeschlagen: HTTP ${response.status}${bodyText ? ` -- ${bodyText.slice(0, 200)}` : ""}`);
      }
      const data = await response.json();
      if (!data.access_token) throw new Error("OpenSky-Antwort enthält keinen access_token");
      openSkyTokenCache = { token: data.access_token, expiresAt: Date.now() + (Number(data.expires_in) || 1500) * 1000 };
      return openSkyTokenCache.token;
    })();
    openSkyTokenPromise.finally(() => { openSkyTokenPromise = null; });
  }
  return openSkyTokenPromise;
}

/**
 * GET /flights/track?hex=3c6444[&debug=1]
 * Tatsächlich geflogene Spur des laufenden Flugs, nur für das im Desktop
 * angeklickte Flugzeug. Antwort: { found, hex, callsign, source, path:
 * [{ t, lat, lon, altM, onGround }] }. Ohne Spur: { found: false } --
 * der Desktop zeichnet dann die Start-Ziel-Linie.
 *
 * Quelle 1: adsb.lol-Trace-Dateien (readsb/tar1090-Format) mit dem
 * Schlüssel aus dem Worker-Secret ADSB_LOL_KEY (Header x-api-key).
 * Quelle 2 (Rückfall): OpenSky /tracks/all.
 *
 * Kontingent des adsb.lol-Schlüssels: 20 Anfragen/30 s, 300/h, 1000/Tag;
 * wiederholte 429 können einen Gratis-Schlüssel sperren. Deshalb:
 * Ergebnis (auch "keine Spur") 60 s im Edge-Cache, und nach einem 429
 * wird adsb.lol bis zum Ablauf von Retry-After gar nicht mehr gefragt.
 *
 * ?debug=1 umgeht den Cache und listet je Quelle URL (ohne Schlüssel),
 * HTTP-Status und Punktzahl, dazu einen Schlüsseltest gegen
 * api.adsb.lol/v2/hex -- so lässt sich messen, welche Quelle mit dem
 * Schlüssel tatsächlich antwortet.
 */
const ADSB_LOL_TRACES = "https://adsb.lol/data/traces";
const ADSB_LOL_API = "https://api.adsb.lol/v2";
const ADSB_LOL_BACKOFF_KEY = "https://rudi-cache.internal/adsblol/backoff";

// Tageszähler der adsb.lol-Abfragen (Edge-Cache, je Rechenzentrum,
// ungefähr): der Gratis-Schlüssel erlaubt 1000 Abfragen pro Tag (UTC).
// Reihenfolge der Wichtigkeit: Flying-Bulls-/Flugzeug-Alarm (Cron, etwa
// 450 am Tag) vor Spuren vor Live-Positionen im Flugradar. Jede Nutzung
// hört bei ihrer Grenze auf und fällt auf den aviradar-Worker zurück.
// Gemessen nach dem Deploy am 17.12.2026: Der Zähler blieb trotz Cron-
// Abfragen bei 0 -- der Cron-Lauf zählt vermutlich nicht mit (Edge-Cache
// dort nicht verfügbar). Live und Spuren bleiben deshalb zusammen unter
// 550, damit es mit den rund 450 Cron-Abfragen unter 1000 bleibt.
const ADSB_LOL_LIVE_BUDGET = 450;
const ADSB_LOL_TRACK_BUDGET = 520;
const ADSB_LOL_CRON_BUDGET = 980;
function adsbLolCountKey() {
  return new Request(`https://rudi-cache.internal/adsblol/count/${new Date().toISOString().slice(0, 10)}`);
}
async function adsbLolCount() {
  try {
    const hit = await caches.default.match(adsbLolCountKey());
    return hit ? Number(await hit.text()) || 0 : 0;
  } catch {
    return 0;
  }
}
async function adsbLolCountUp() {
  try {
    const n = (await adsbLolCount()) + 1;
    await caches.default.put(adsbLolCountKey(), new Response(String(n), { headers: { "Cache-Control": "public, max-age=90000" } }));
    return n;
  } catch {
    return null;
  }
}

async function adsbLolFetch(env, url) {
  await adsbLolCountUp();
  return fetch(url, {
    headers: {
      "x-api-key": env.ADSB_LOL_KEY,
      Accept: "application/json",
      "User-Agent": "RUDI-Weatherstation/1.0 (+https://hmmrmnn.github.io/r.u.d.i./)",
    },
    signal: AbortSignal.timeout(9000),
  });
}

// Pause nach einem 429 -- zusätzlich zum Edge-Cache auch in KV (selten
// geschrieben, nur bei 429), damit sie auch im Cron-Lauf sicher greift:
// wiederholte 429 können einen Gratis-Schlüssel sperren.
async function adsbLolBackoffActive(env) {
  try {
    if (await caches.default.match(new Request(ADSB_LOL_BACKOFF_KEY))) return true;
  } catch {}
  if (env?.RUDI_KV) {
    const until = Number(await env.RUDI_KV.get("adsblol:backoff-until"));
    if (Number.isFinite(until) && until > Date.now()) return true;
  }
  return false;
}

async function adsbLolStartBackoff(env, response) {
  const retryAfter = Number(response.headers.get("Retry-After"));
  const seconds = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(Math.ceil(retryAfter), 3600) : 300;
  try {
    await caches.default.put(new Request(ADSB_LOL_BACKOFF_KEY), new Response("1", {
      headers: { "Cache-Control": `public, max-age=${seconds}` },
    }));
  } catch {}
  if (env?.RUDI_KV) {
    await env.RUDI_KV.put("adsblol:backoff-until", String(Date.now() + seconds * 1000), { expirationTtl: Math.max(60, seconds) });
  }
  logEvent("adsblol_rate_limited", { retryAfterSeconds: seconds });
}

/**
 * Wandelt eine readsb-Trace-Datei in Wegpunkte um. Format je Punkt:
 * [Sekunden seit data.timestamp, lat, lon, Höhe (ft | "ground" | null),
 *  Geschwindigkeit, Kurs, Flags, Steigrate, Flugzeug-Objekt | null, ...].
 * Flags-Bit 2 markiert den Beginn eines neuen Flugabschnitts.
 */
function adsbLolTracePoints(data) {
  const base = Number(data?.timestamp);
  if (!Number.isFinite(base) || !Array.isArray(data?.trace)) return [];
  return data.trace
    .filter((p) => Array.isArray(p) && Number.isFinite(p[1]) && Number.isFinite(p[2]) && Number.isFinite(p[0]))
    .map((p) => ({
      t: Math.round(base + p[0]),
      lat: p[1],
      lon: p[2],
      altM: Number.isFinite(p[3]) ? Math.round(p[3] * 0.3048) : null,
      onGround: p[3] === "ground",
      newLeg: Boolean(Number(p[6]) & 2),
      callsign: typeof p[8]?.flight === "string" ? p[8].flight.trim() : "",
    }));
}

// Nur der laufende Flug, höchstens 600 Punkte. Ein neuer Flug beginnt
// - am readsb-Abschnittsflag (Bit 2), oder
// - nach einer Lücke von mehr als 30 Minuten, wenn die Maschine davor
//   oder danach am Boden bzw. unter 1500 m war (gelandet und neu
//   gestartet, ohne dass es empfangen wurde), oder
// - nach einer Lücke von mehr als 12 Stunden.
// Eine Lücke in Reiseflughöhe (Meer, Gebiete ohne Empfänger) trennt
// den Flug dagegen nicht. cut sagt für ?debug=1, wo und warum geschnitten
// wurde.
function adsbLolCurrentLeg(points) {
  const low = (p) => p.onGround || (p.altM !== null && p.altM < 1500);
  let start = 0;
  let cut = null;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1], cur = points[i];
    const gap = cur.t - prev.t;
    let reason = null;
    if (cur.newLeg) reason = "flag";
    else if (gap > 43200) reason = "lücke>12h";
    else if (gap > 1800 && (low(prev) || low(cur))) reason = "lücke am boden";
    if (reason) { start = i; cut = { reason, t: cur.t, gapS: gap }; }
  }
  let leg = points.slice(start);
  if (leg.length > 600) {
    const step = leg.length / 600;
    leg = Array.from({ length: 600 }, (_, k) => leg[Math.floor(k * step)]).concat(leg[leg.length - 1]);
  }
  return { leg, cut };
}

async function fetchAdsbLolTrack(env, hex, debug, win = null) {
  const sources = [];
  const all = [];
  for (const kind of ["full", "recent"]) {
    const url = `${ADSB_LOL_TRACES}/${hex.slice(-2)}/trace_${kind}_${hex}.json`;
    try {
      const response = await adsbLolFetch(env, url);
      if (response.status === 429) {
        await adsbLolStartBackoff(env, response);
        sources.push({ url, status: 429 });
        break;
      }
      if (!response.ok) {
        sources.push({ url, status: response.status, body: debug ? (await response.text().catch(() => "")).slice(0, 200) : undefined });
        continue;
      }
      const points = adsbLolTracePoints(await response.json());
      sources.push({ url, status: response.status, points: points.length });
      all.push(...points);
    } catch (error) {
      sources.push({ url, error: errorMessage(error) });
    }
  }
  const byTime = new Map();
  for (const p of all) {
    const prev = byTime.get(p.t);
    byTime.set(p.t, prev ? { ...p, callsign: p.callsign || prev.callsign } : p);
  }
  const sorted = [...byTime.values()].sort((a, b) => a.t - b.t);
  // Mit Zeitfenster (ein bestimmter, schon gelandeter Flug): alle Punkte
  // darin statt der laufenden Etappe, höchstens 600
  let { leg, cut } = win ? { leg: sorted.filter((p) => p.t >= win.from && p.t <= win.to), cut: "zeitfenster" } : adsbLolCurrentLeg(sorted);
  if (win && leg.length > 600) {
    const step = leg.length / 600;
    leg = Array.from({ length: 600 }, (_, k) => leg[Math.floor(k * step)]).concat(leg[leg.length - 1]);
  }
  sources.push({ cut, totalPoints: sorted.length });
  const callsign = [...leg].reverse().find((p) => p.callsign)?.callsign || null;
  return {
    found: leg.length > 1,
    hex,
    callsign,
    source: "adsb.lol",
    startTime: leg[0]?.t ?? null,
    endTime: leg[leg.length - 1]?.t ?? null,
    path: leg.map(({ t, lat, lon, altM, onGround }) => ({ t, lat, lon, altM, onGround })),
    sources,
  };
}

async function fetchOpenSkyTrack(env, hex, timeSec = 0) {
  const token = await getOpenSkyToken(env);
  const response = await fetch(`${OPENSKY_API}/tracks/all?icao24=${hex}&time=${Math.round(timeSec) || 0}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "User-Agent": "RUDI-Weatherstation/1.0 (+https://hmmrmnn.github.io/r.u.d.i./)",
    },
    signal: AbortSignal.timeout(9000),
  });
  if (response.status === 404) return { found: false, hex, source: "opensky" };
  if (!response.ok) throw new Error(`OpenSky HTTP ${response.status}`);
  const data = await response.json();
  const path = (Array.isArray(data.path) ? data.path : [])
    .filter((p) => Array.isArray(p) && Number.isFinite(p[1]) && Number.isFinite(p[2]))
    .map((p) => ({ t: p[0], lat: p[1], lon: p[2], altM: Number.isFinite(p[3]) ? Math.round(p[3]) : null, onGround: Boolean(p[5]) }));
  return { found: path.length > 1, hex, callsign: (data.callsign || "").trim() || null, source: "opensky", startTime: data.startTime ?? null, endTime: data.endTime ?? null, path };
}

async function handleFlightTrack(request, env, ctx) {
  const url = new URL(request.url);
  const hex = (url.searchParams.get("hex") || "").trim().toLowerCase();
  const debug = url.searchParams.get("debug") === "1";
  if (!/^[0-9a-f]{6}$/.test(hex)) return jsonResponse({ found: false, error: "hex fehlt oder ungültig" }, 400, request);
  // Optionales Zeitfenster from/to (Unix-Sekunden) für einen schon gelandeten
  // Flug (Flying-Bulls-Seite, 22.12.2026): adsb.lol hält die Spur nur etwa
  // einen Tag vor (gemessen: OE-XTV von heute früh 67 Punkte, OE-FSE von vor
  // zwei Tagen keine mehr), danach OpenSky mit dem Flugzeitpunkt (bis 30 Tage).
  const fromQ = Number(url.searchParams.get("from")), toQ = Number(url.searchParams.get("to"));
  const nowSec = Date.now() / 1000;
  const win = Number.isFinite(fromQ) && fromQ > 1e9 && fromQ < nowSec
    ? { from: Math.round(fromQ), to: Math.round(Number.isFinite(toQ) && toQ > fromQ ? Math.min(toQ, fromQ + 12 * 3600) : fromQ + 6 * 3600) }
    : null;
  const pastFlight = Boolean(win && win.to < nowSec - 3600);

  const cacheKey = new Request(`https://rudi-cache.internal/flights/track/v3/${hex}${win ? `/${win.from}-${win.to}` : ""}`);
  if (!debug) {
    const cached = await caches.default.match(cacheKey);
    if (cached) return jsonResponse(await cached.json(), 200, request);
  }

  const diagnostics = { adsbLolKey: Boolean(env.ADSB_LOL_KEY), window: win };
  let body = null;

  const usedToday = env.ADSB_LOL_KEY ? await adsbLolCount() : 0;
  diagnostics.usedToday = usedToday;
  if (win && win.to < nowSec - 36 * 3600) {
    // Gemessen: zwei Tage alte Flüge hat adsb.lol nicht mehr -- direkt zu
    // OpenSky, das spart zwei Abfragen vom Tageskontingent
    diagnostics.adsbLol = "Flug älter als 36 h, adsb.lol übersprungen";
  } else if (env.ADSB_LOL_KEY && usedToday >= ADSB_LOL_TRACK_BUDGET) {
    diagnostics.adsbLol = `Tagesbudget erreicht (${usedToday}/${ADSB_LOL_TRACK_BUDGET})`;
  } else if (env.ADSB_LOL_KEY && !(await adsbLolBackoffActive(env))) {
    if (debug) {
      // Schlüsseltest gegen den dokumentierten Endpunkt
      try {
        const keyCheck = await adsbLolFetch(env, `${ADSB_LOL_API}/hex/${hex}`);
        if (keyCheck.status === 429) await adsbLolStartBackoff(env, keyCheck);
        diagnostics.keyCheck = { url: `${ADSB_LOL_API}/hex/${hex}`, status: keyCheck.status };
      } catch (error) {
        diagnostics.keyCheck = { error: errorMessage(error) };
      }
    }
    const adsb = await fetchAdsbLolTrack(env, hex, debug, win);
    diagnostics.adsbLol = adsb.sources;
    delete adsb.sources;
    if (adsb.found) body = adsb;
  } else if (env.ADSB_LOL_KEY) {
    diagnostics.adsbLol = "Pause nach 429 (Retry-After)";
  }

  if (!body) {
    try {
      // Mit Zeitfenster: OpenSky zum Flugzeitpunkt (Mitte des Fensters, nur
      // innerhalb der letzten 30 Tage), sonst live
      const at = win ? (win.from + win.to) / 2 : 0;
      body = win && at < nowSec - 29 * 86400 ? { found: false, hex } : await fetchOpenSkyTrack(env, hex, at);
      if (win && body.found) body.path = body.path.filter((p) => p.t >= win.from - 600 && p.t <= win.to + 600);
      if (win) body.found = Array.isArray(body.path) && body.path.length > 1;
    } catch (error) {
      diagnostics.openSky = errorMessage(error);
      body = { found: false, hex };
    }
  }

  // Ein abgeschlossener Flug ändert sich nicht mehr: 6 h im Cache
  ctx.waitUntil(caches.default.put(cacheKey, new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${pastFlight && body.found ? 21600 : 30}` },
  })));
  return jsonResponse(debug ? { ...body, diagnostics } : body, 200, request);
}

/**
 * GET /flights/live?center=grassau|ismaning[&debug=1]
 * Flugzeuge im Umkreis von 100 km (54 NM) um eines der beiden festen
 * Zentren des Desktop-Flugradars, frisch von adsb.lol (Schlüssel
 * ADSB_LOL_KEY). Gleiche Form wie /flights/aircraft ({ ac, now, total,
 * msg }), mit isSpecial-Anreicherung und X-MARVIN-Fetched-At.
 * 25 s im Edge-Cache je Zentrum; Tagesbudget ADSB_LOL_LIVE_BUDGET;
 * nach 429, ohne Schlüssel oder bei Fehlern: Rückfall auf /aircraft
 * (aviradar-Worker, etwa 5 Minuten alt).
 */
const LIVE_CENTERS = {
  grassau: { lat: 47.7756, lon: 12.4552 },
  ismaning: { lat: 48.226, lon: 11.674 },
};
// scope=military (Militärseiten, 21.12.2026): gemessen fehlte dort ein
// A400M (GAF133, 54+20), weil /flights/aircraft (aviradar) eine halbe
// Stunde alt war, während der Flugradar ihn frisch von adsb.lol zeigte.
// Für die Militärseiten deshalb ebenfalls adsb.lol, mit 140 NM (~260 km)
// wie die bisherige aviradar-Abdeckung (gemessen bis 255 km), und nur
// militärische Maschinen in der Antwort -- hält die Antwort klein.
const LIVE_MILITARY_RADIUS_NM = 140;
// Erlaubte Umkreise: 54 NM = 100 km (Flugradar, A.L.V.I.N.), 81 NM = 150 km
// (Luftraum-Kachel der Übersicht), 140 NM (Militär).
const LIVE_RADII_NM = [54, 81, 140];
const isMilitaryAircraft = (ac) => (Number(ac.dbFlags) & 1) === 1 || /^Militär/.test(ac.specialReason || "");

async function handleFlightLive(request, env, ctx) {
  const url = new URL(request.url);
  const debug = url.searchParams.get("debug") === "1";
  const military = url.searchParams.get("scope") === "military";
  // Mittelpunkt: festes Zentrum (center=grassau|ismaning) oder ein Punkt
  // (lat/lon, z. B. der frei wählbare Standort von A.L.V.I.N.), auf 0,05°
  // gerundet (~5 km) -- teilt den Cache und reicht bei 100 km Umkreis.
  const latQ = Number(url.searchParams.get("lat")), lonQ = Number(url.searchParams.get("lon"));
  const usePoint = url.searchParams.has("lat") && url.searchParams.has("lon") && Number.isFinite(latQ) && Number.isFinite(lonQ) && Math.abs(latQ) <= 85 && Math.abs(lonQ) <= 180;
  const round5 = (v) => Math.round(v * 20) / 20;
  const centerId = usePoint ? `pt${round5(latQ)},${round5(lonQ)}` : LIVE_CENTERS[url.searchParams.get("center")] ? url.searchParams.get("center") : "grassau";
  const center = usePoint ? { lat: round5(latQ), lon: round5(lonQ) } : LIVE_CENTERS[centerId];
  const radiusParam = Number(url.searchParams.get("radius"));
  const radiusNm = LIVE_RADII_NM.includes(radiusParam) ? radiusParam : military ? LIVE_MILITARY_RADIUS_NM : 54;
  const diagnostics = { center: centerId, radiusNm, scope: military ? "military" : "all", adsbLolKey: Boolean(env.ADSB_LOL_KEY) };
  const fallback = async (reason) => {
    diagnostics.fallback = reason;
    const proxied = await handleFlightProxy(new Request(`${url.origin}/flights/aircraft`, { headers: request.headers }), env, "/aircraft");
    if (!debug) return proxied;
    const body = await proxied.json().catch(() => ({}));
    return jsonResponse({ diagnostics, msg: body.msg, total: body.total }, proxied.status, request);
  };

  if (!env.ADSB_LOL_KEY) return fallback("kein ADSB_LOL_KEY");
  const cacheKey = new Request(`https://rudi-cache.internal/flights/live/${centerId}/${radiusNm}${military ? "/military" : ""}`);
  if (!debug) {
    const cached = await caches.default.match(cacheKey);
    if (cached) {
      const body = await cached.json();
      return jsonResponse(body, 200, request, { "X-MARVIN-Fetched-At": new Date(body.now).toISOString(), "X-MARVIN-Data-Age-Seconds": String(Math.max(0, Math.round((Date.now() - body.now) / 1000))) });
    }
  }
  const used = await adsbLolCount();
  diagnostics.usedToday = used;
  if (used >= ADSB_LOL_LIVE_BUDGET) return fallback(`Tagesbudget erreicht (${used}/${ADSB_LOL_LIVE_BUDGET})`);
  if (await adsbLolBackoffActive(env)) return fallback("Pause nach 429 (Retry-After)");

  const target = `${ADSB_LOL_API}/point/${center.lat}/${center.lon}/${radiusNm}`;
  let data;
  try {
    const response = await adsbLolFetch(env, target);
    diagnostics.upstream = { url: target, status: response.status };
    if (debug) {
      diagnostics.upstream.headers = Object.fromEntries([...response.headers].filter(([k]) => /rate|limit|retry|remaining/i.test(k)));
    }
    if (response.status === 429) { await adsbLolStartBackoff(env, response); return fallback("429"); }
    if (!response.ok) return fallback(`adsb.lol HTTP ${response.status}`);
    data = await response.json();
  } catch (error) {
    return fallback(errorMessage(error));
  }
  const list = Array.isArray(data.ac) ? data.ac : Array.isArray(data.aircraft) ? data.aircraft : null;
  if (!list) return fallback("unerwartetes Format");
  const nowMs = Number(data.now) > 1e12 ? Number(data.now) : Number(data.now) > 0 ? Number(data.now) * 1000 : Date.now();
  const enriched = list.map(enrichAircraft);
  const acOut = military ? enriched.filter(isMilitaryAircraft) : enriched;
  const body = {
    ac: acOut,
    now: nowMs,
    total: acOut.length,
    msg: military ? `adsb.lol live, nur Militär (${radiusNm} NM)` : `adsb.lol live (${radiusNm} NM)`,
    ...ADSB_LOL_ATTRIBUTION,
  };
  ctx.waitUntil(caches.default.put(cacheKey, new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=25" },
  })));
  const extra = { "X-MARVIN-Fetched-At": new Date(nowMs).toISOString(), "X-MARVIN-Data-Age-Seconds": String(Math.max(0, Math.round((Date.now() - nowMs) / 1000))) };
  if (debug) return jsonResponse({ diagnostics, total: body.total, now: body.now, sample: body.ac.slice(0, 2) }, 200, request, extra);
  return jsonResponse(body, 200, request, extra);
}

/**
 * Historische Flugsegmente für einen Hexcode im Zeitraum [beginSec,
 * endSec] (Unix-Sekunden, max. 30 Tage Spanne -- OpenSky-Obergrenze
 * pro Anfrage).
 */
// WICHTIG (Fix, nach echtem Fehlschlag): backfillFlyingBulls() ruft
// das bisher für ALLE Registrierungen parallel auf (Promise.all) --
// das hat OpenSky beim ersten echten Lauf sofort mit 429 ("Too many
// requests") gedrosselt. Ein einzelner 429 wird hier mit Backoff
// wiederholt, das mindert das Problem, löst es aber nicht vollständig:
// Cloudflare-Worker-Requests haben ein Laufzeitlimit, das für einen
// vollständigen Mehrwochen-Backfill (hunderte Einzelanfragen,
// idealerweise mit Pause dazwischen) zu knapp ist. Für einen echten
// Backfill über mehrere Tage/Wochen ist deshalb weiterhin der GitHub-
// Actions-Workflow (scripts/flyingbulls-backfill.mjs, läuft
// sequenziell mit fester Pause) der richtige Weg -- dieser Pfad hier
// bleibt als Fallback für kleine days-Werte oder falls Cloudflare
// OpenSky doch mal erreicht.
async function fetchOpenSkyFlights(env, icao24, beginSec, endSec, attempt = 1) {
  const token = await getOpenSkyToken(env);
  const url = `${OPENSKY_API}/flights/aircraft?icao24=${encodeURIComponent(icao24)}&begin=${beginSec}&end=${endSec}`;
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "User-Agent": "RUDI-Weatherstation/1.0 (+https://hmmrmnn.github.io/r.u.d.i./)",
    },
  });
  if (response.status === 404) return []; // OpenSky: keine Flüge im Zeitraum gefunden
  if (response.status === 429) {
    if (attempt > 3) throw new Error(`OpenSky HTTP 429 -- nach ${attempt - 1} Wiederholungen aufgegeben`);
    const retryAfterSec = Number(response.headers.get("Retry-After"));
    const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : attempt * 2000;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    return fetchOpenSkyFlights(env, icao24, beginSec, endSec, attempt + 1);
  }
  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new Error(`OpenSky HTTP ${response.status}${bodyText ? ` -- ${bodyText.slice(0, 200)}` : ""}`);
  }
  const data = await response.json();
  return Array.isArray(data) ? data : [];
}

/**
 * Dedupliziert und schreibt eine Liste von Flugkandidaten ins Archiv --
 * gemeinsam genutzt von backfillFlyingBulls() (direkter OpenSky-Abruf
 * aus dem Worker heraus, siehe dessen Doku-Kommentar zum 522-Problem)
 * und handleFlyingBullsArchiveImport() (Daten von einem externen
 * GitHub-Actions-Lauf, der denselben OpenSky-Abruf stattdessen von
 * einer normalen IP aus macht, weil Cloudflare Workers selbst den
 * OpenSky-Auth-Server nicht erreichen).
 */
async function mergeFlightsIntoArchive(env, candidates) {
  const existingArchive = (await env.RUDI_KV.get("flyingbulls:archive", "json")) || [];
  const existingStatus = (await env.RUDI_KV.get("flyingbulls:status", "json")) || [];
  const typeByReg = new Map(existingStatus.map((e) => [e.reg, e.type]));
  // Foto fällt auf den aus flyingbulls:status bekannten Wert zurück,
  // falls der Kandidat selbst keins mitbringt (z.B. älterer Import-
  // Aufruf ohne photoUrl-Feld).
  const photoByReg = new Map(existingStatus.filter((e) => e.photoUrl).map((e) => [e.reg, e.photoUrl]));
  // Minuten-Auflösung fürs Dedupe -- verhindert doppelte Einträge, falls
  // derselbe Flug schon live (checkForFlyingBulls) erfasst wurde oder
  // ein Backfill/Import mehrfach läuft.
  const knownKeys = new Set(existingArchive.map((f) => `${f.reg}:${Math.round(f.takeoffAt / 60000)}`));

  const added = [];
  for (const c of candidates) {
    const reg = String(c.reg || "").trim().toUpperCase();
    const takeoffAt = Number(c.takeoffAt);
    const landedAt = Number(c.landedAt);
    if (!reg || !FLYING_BULLS_REGISTRATIONS.has(reg) || !Number.isFinite(takeoffAt) || !Number.isFinite(landedAt)) continue;

    const dedupeKey = `${reg}:${Math.round(takeoffAt / 60000)}`;
    if (knownKeys.has(dedupeKey)) continue;
    knownKeys.add(dedupeKey);

    added.push({
      reg,
      type: typeByReg.get(reg) || String(c.type || "Flugzeug"),
      callsign: String(c.callsign || "").trim() || reg,
      origin: c.origin || null,
      destination: c.destination || null,
      photoUrl: c.photoUrl || photoByReg.get(reg) || null,
      airborne: false,
      lat: null, lon: null, altitudeM: null, speedKmh: null, track: null,
      takeoffAt, lastSeenAt: landedAt, landedAt,
    });
  }

  if (added.length) {
    const merged = [...added, ...existingArchive]
      .sort((a, b) => b.takeoffAt - a.takeoffAt)
      .slice(0, FLYING_BULLS_ARCHIVE_LIMIT);
    await env.RUDI_KV.put("flyingbulls:archive", JSON.stringify(merged));
  }

  return added.length;
}

async function backfillFlyingBulls(env, days) {
  requireKv(env);

  const nowSec = Math.floor(Date.now() / 1000);
  // WICHTIG (Fix, nach echtem Fehlschlag in scripts/flyingbulls-
  // backfill.mjs): OpenSkys Doku suggeriert 30 Tage pro Anfrage,
  // tatsächlich kam "You can only query across 2 partitions (days)"
  // zurück -- die reale Obergrenze liegt bei ~2 Tagen. 1 Tag pro
  // Fenster bleibt sicher innerhalb der Grenze.
  const windowSec = 1 * 24 * 3600;
  const totalSec = Math.min(days, 365) * 24 * 3600;
  const beginSec = nowSec - totalSec;
  const errors = [];

  async function processReg(reg) {
    const found = [];
    let icao24;
    try {
      icao24 = await resolveIcao24(env, reg);
    } catch (error) {
      errors.push({ reg, step: "hex-lookup", error: errorMessage(error) });
      return found;
    }

    // Foto einmal pro Registrierung holen (statt pro Fenster) -- Fehler
    // hier sind nie fatal, der Backfill-Flug selbst bleibt gültig auch
    // ohne Bild.
    let photoUrl = null;
    try {
      photoUrl = await resolveAircraftPhoto(env, reg);
    } catch (error) {
      errors.push({ reg, step: "photo-lookup", error: errorMessage(error) });
    }

    for (let winStart = beginSec; winStart < nowSec; winStart += windowSec) {
      const winEnd = Math.min(winStart + windowSec, nowSec);
      try {
        const flights = await fetchOpenSkyFlights(env, icao24, winStart, winEnd);
        for (const f of flights) {
          found.push({
            reg,
            callsign: f.callsign,
            origin: f.estDepartureAirport || null,
            destination: f.estArrivalAirport || null,
            photoUrl,
            takeoffAt: Number(f.firstSeen) * 1000,
            landedAt: Number(f.lastSeen) * 1000,
          });
        }
      } catch (error) {
        errors.push({ reg, step: "opensky-fetch", window: [winStart, winEnd], error: errorMessage(error) });
      }
    }
    return found;
  }

  const perRegResults = await Promise.all(Array.from(FLYING_BULLS_REGISTRATIONS).map(processReg));
  const candidates = perRegResults.flat();
  const flightsAdded = await mergeFlightsIntoArchive(env, candidates);

  return { registrationsChecked: FLYING_BULLS_REGISTRATIONS.size, flightsAdded, errors };
}

/**
 * Nimmt extern (GitHub-Actions-Workflow .github/workflows/flyingbulls-
 * backfill.yml, siehe dort) bereits abgerufene OpenSky-Flugdaten
 * entgegen und trägt sie ins Archiv ein -- für den Fall, dass der
 * direkte Abruf aus dem Worker heraus (backfillFlyingBulls) am
 * Cloudflare-522 scheitert (OpenSky scheint Cloudflares Netzwerk auf
 * TCP-Ebene zu blocken, siehe Kommentar bei getOpenSkyToken). Durch
 * X-Import-Token geschützt, da es ein Schreib-Endpoint ist.
 */
async function handleFlyingBullsArchiveImport(request, env) {
  requireKv(env);
  if (request.method !== "POST") return jsonResponse({ error: "POST erwartet" }, 405, request);
  if (!env.FLYINGBULLS_IMPORT_TOKEN || request.headers.get("X-Import-Token") !== env.FLYINGBULLS_IMPORT_TOKEN) {
    return jsonResponse({ error: "Nicht autorisiert" }, 401, request);
  }

  let payload;
  try {
    payload = await request.json();
  } catch (error) {
    return jsonResponse({ error: "Ungültiges JSON" }, 400, request);
  }

  const candidates = Array.isArray(payload?.flights) ? payload.flights : [];
  const flightsAdded = await mergeFlightsIntoArchive(env, candidates);

  return jsonResponse({ ok: true, received: candidates.length, flightsAdded }, 200, request);
}

async function handleFlyingBullsBackfill(request, env) {
  const daysParam = Number(new URL(request.url).searchParams.get("days"));
  const days = Number.isFinite(daysParam) && daysParam > 0 ? Math.floor(daysParam) : 7;

  try {
    const result = await backfillFlyingBulls(env, days);
    return jsonResponse({ ok: true, days, ...result }, 200, request);
  } catch (error) {
    return jsonResponse({ ok: false, error: errorMessage(error) }, 502, request);
  }
}

/**
 * Diagnose: zeigt, welche Felder intervals.icu tatsaechlich liefert.
 *
 * Existiert, weil der eFTP-Feldname mehrfach falsch geraten wurde.
 * Statt eine weitere Vermutung zu deployen, hier einmal nachsehen --
 * die Antwort listet alle Feldnamen der juengsten Aktivitaet sowie
 * das Athleten-Profil.
 */
async function handleTrainingDebug(request, env) {
  if (!env.INTERVALS_API_KEY || !env.INTERVALS_ATHLETE_ID) {
    return jsonResponse({ error: "Secrets fehlen" }, 503, request);
  }

  const result = {};

  for (const authHeader of intervalsAuthHeaders(env)) {
    try {
      const now = new Date();
      const past = new Date(now);
      past.setDate(past.getDate() - 60);

      const actUrl = `${INTERVALS_API}/athlete/${env.INTERVALS_ATHLETE_ID}/activities`
        + `?oldest=${past.toISOString().slice(0, 10)}&newest=${now.toISOString().slice(0, 10)}`;

      const actRes = await fetch(actUrl, {
        headers: { ...authHeader, Accept: "application/json" },
      });

      if (actRes.status === 401 || actRes.status === 403) continue;

      const acts = await actRes.json();
      const newest = Array.isArray(acts) && acts.length ? acts[0] : null;

      if (newest) {
        result.aktivitaetFelder = Object.keys(newest).sort();
        result.ftpVerdaechtig = Object.fromEntries(
          Object.entries(newest).filter(([k]) => /ftp|watt|power|kcal|calor|joule/i.test(k))
        );
      } else {
        result.aktivitaetFelder = "keine Aktivitaet in den letzten 60 Tagen";
      }

      const profRes = await fetch(`${INTERVALS_API}/athlete/${env.INTERVALS_ATHLETE_ID}`, {
        headers: { ...authHeader, Accept: "application/json" },
      });

      if (profRes.ok) {
        const profile = await profRes.json();
        result.profilFelder = Object.keys(profile).sort();
        result.profilFtpVerdaechtig = Object.fromEntries(
          Object.entries(profile).filter(([k]) => /ftp|sport|setting/i.test(k))
        );
      } else {
        result.profilFehler = `HTTP ${profRes.status}`;
      }

      return jsonResponse(result, 200, request);
    } catch (error) {
      result.fehler = errorMessage(error);
    }
  }

  return jsonResponse({ ...result, error: "Kein Auth-Format akzeptiert" }, 502, request);
}

async function handleTrainingGoal(request, env) {
  requireKv(env);
  const url = new URL(request.url);

  if (!url.searchParams.has("km")) {
    const stored = await env.RUDI_KV.get("training:goal", "json");
    return jsonResponse({ goalKm: stored?.km ?? TRAINING_DEFAULT_GOAL_KM }, 200, request);
  }

  const km = Number(url.searchParams.get("km"));

  if (!Number.isFinite(km) || km <= 0) {
    return jsonResponse(
      { error: "Ungueltiger Wert", beispiel: "/training/goal?km=3000" },
      400,
      request
    );
  }

  await env.RUDI_KV.put("training:goal", JSON.stringify({ km }));
  return jsonResponse({ set: true, goalKm: km }, 200, request);
}

async function handleTraining(request, env) {
  requireKv(env);

  // ?force=1 uebergeht den Zwischenspeicher. Praktisch direkt nach
  // einem Deploy: sonst zeigt der Endpunkt bis zu 20 Minuten lang die
  // alte Antwort, und es sieht so aus, als haette die Aenderung nicht
  // gegriffen.
  const force = new URL(request.url).searchParams.get("force") === "1";

  const cached = await env.RUDI_KV.get("training:data", "json");
  const ageMinutes = cached?.fetchedAt
    ? (Date.now() - Date.parse(cached.fetchedAt)) / 60000
    : Infinity;

  if (!force && cached && ageMinutes < TRAINING_CACHE_MINUTES) {
    return jsonResponse(
      { workerVersion: WORKER_VERSION, ...cached, cached: true, cacheAgeMinutes: Math.round(ageMinutes) },
      200,
      request
    );
  }

  const goalStored = await env.RUDI_KV.get("training:goal", "json");
  const goalKm = goalStored?.km ?? TRAINING_DEFAULT_GOAL_KM;

  try {
    const activities = await fetchTrainingActivities(env);

    // Neue Fahrt? Dann Pizza-Fenster fuer 24 Stunden freischalten.
    await checkForNewRide(env, activities);

    const summary = summarizeTrainingActivities(activities);

    // Wellness separat holen -- schlaegt der Abruf fehl, laeuft der
    // Rest trotzdem weiter (liefert dann null).
    const wellness = await fetchTrainingWellness(env);
    const power = summarizePower(activities);

    // Athleten-eFTP hat Vorrang vor der aus Aktivitaeten abgeleiteten
    // Naeherung (siehe fetchAthleteEftp).
    const athleteEftp = await fetchAthleteEftp(env);
    if (power && athleteEftp != null) power.eftp = athleteEftp;

    const payload = {
      ...summary,
      wellness,
      power,
      goalKm,
      fetchedAt: new Date().toISOString(),
    };

    await env.RUDI_KV.put("training:data", JSON.stringify(payload));
    logEvent("training_refreshed", {
      activities: activities.length,
      yearKm: summary.year.km,
      hasWellness: Boolean(wellness),
      hasPower: Boolean(power),
    });

    return jsonResponse({ workerVersion: WORKER_VERSION, ...payload }, 200, request);
  } catch (error) {
    // Gleiche Linie wie bei den Rennergebnissen: lieber leicht
    // veraltete echte Daten zeigen als eine Fehlermeldung aufs
    // Display bringen.
    if (cached) {
      logEvent("training_refresh_failed_using_cache", { error: errorMessage(error) });
      return jsonResponse({ ...cached, cached: true, staleReason: errorMessage(error) }, 200, request);
    }

    return jsonResponse(
      { error: "Trainingsdaten nicht verfuegbar", detail: errorMessage(error), goalKm },
      503,
      request
    );
  }
}


async function handleParaglidable(request, env) {
  if (!env.PARAGLIDABLE_KEY) {
    return jsonResponse(
      { error: "PARAGLIDABLE_KEY is not configured" },
      503,
      request
    );
  }

  const cache = caches.default;
  const cacheKey = new Request(
    `${new URL(request.url).origin}/__rudi_cache/paraglidable`,
    { method: "GET" }
  );

  const cached = await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
    headers.set("X-RUDI-Cache", "HIT");
    return new Response(cached.body, { status: 200, headers });
  }

  const upstreamUrl =
    `https://api.paraglidable.com/?key=${env.PARAGLIDABLE_KEY}&format=JSON&version=1`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(upstreamUrl, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    if (!response.ok) {
      return jsonResponse(
        { error: "Paraglidable unavailable", upstreamStatus: response.status },
        502,
        request
      );
    }

    const data = await response.text();

    const cacheResponse = new Response(data, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        // Paraglidable-Prognosen ändern sich träge -- 30 Min Cache reicht
        // und schont das Kontingent des Keys.
        "Cache-Control": "public, max-age=1800",
      },
    });

    await cache.put(cacheKey, cacheResponse.clone());

    const headers = new Headers(cacheResponse.headers);
    Object.entries(corsHeaders(request)).forEach(([k, v]) => headers.set(k, v));
    headers.set("X-RUDI-Cache", "MISS");

    return new Response(cacheResponse.body, { status: 200, headers });
  } catch (error) {
    return jsonResponse(
      { error: "Paraglidable request failed", detail: errorMessage(error) },
      502,
      request
    );
  } finally {
    clearTimeout(timeout);
  }
}

/* =========================================================
   ROUTING / ZEITPLAN-SYSTEM FÜR R.U.D.I.

   Additiv. Entscheidet, welche Seite der Screenshot-Workflow gerade
   zeigen soll -- ohne dass dafür Code angefasst werden muss.

   NEU (25.08.2026, auf Nutzerwunsch): Keine automatische Erkennung
   mehr (kein "läuft gerade ein Rennen" oder "ist Winter"). Stattdessen
   eine vollständig manuelle MONATLICHE Rotation: für jeden Monat (1-12)
   trägt man in control.html ein, welche Seiten in diesem Monat
   rotieren sollen. Rührt man nichts an, rotiert es stur zwischen den
   für den aktuellen Monat hinterlegten Seiten.

   Priorität bei der Entscheidung:
     1. Manueller Override (heute explizit gesetzt über control.html)
     2. Monats-Rotation (siehe monthlyRotation, manuell gepflegt)
     3. Fallback (falls für den aktuellen Monat nichts hinterlegt ist)

   KV-Keys:
     schedule:config    -- die Zeitplan-Konfiguration (JSON)
     schedule:override:{displayId} -- {date:"YYYY-MM-DD", url, label}

   Beispiel /route Antwort:
     { "url": "weather.html", "source": "rotation", "label": "Wetter" }
   ========================================================= */

const BASE_URL = "https://hmmrmnn.github.io/r.u.d.i./";

// Startbestand der Seiten-Registry -- greift nur, solange KV noch leer
// ist (allererster Aufruf). Danach übernimmt KV, und neue Seiten kommen
// über /channels (POST) oder das Formular in control.html dazu.
const DEFAULT_CHANNELS = [
  { name: "Wetter", file: "weather.html", category: "R.U.D.I." },
  { name: "Gleitschirm & Segelflug", file: "paragliding.html", category: "R.U.D.I." },
  { name: "Schneebericht", file: "snow.html", category: "R.U.D.I." },
  { name: "Flugradar", file: "A.L.V.I.N.html", category: "R.U.D.I." },
  { name: "Pizza-Bilanz", file: "pizza.html", category: "R.U.D.I." },
  { name: "Training", file: "training.html", category: "R.U.D.I." },
  { name: "Gleitschirm Live", file: "paragliderslive.html", category: "R.U.D.I." },
  // WICHTIG (Fix 03.09.2026): racing.html existierte laut
  // Änderungsprotokoll (v14, 25.08.2026) schon länger als echte Seite,
  // fehlte aber hier im Code-Standard -- nur sicher, solange sie live
  // in KV eingetragen war. Bei einem /channels/reset wäre sie
  // verschwunden. Jetzt fest ergänzt.
  { name: "Radrennen", file: "racing.html", category: "R.U.D.I." },
  // WICHTIG (Fix, auf Nutzerwunsch): neue Seiten aus dieser
  // Sitzung ergänzt.
  { name: "Chiemsee", file: "chiemsee.html", category: "R.U.D.I." },
  { name: "Wetterwarnung", file: "warnings.html", category: "R.U.D.I." },
  { name: "Wetterlage & Fronten", file: "wetterlage.html", category: "R.U.D.I." },
  { name: "Webcam Staffn-Alm", file: "webcam-staffn.html", category: "R.U.D.I." },
];

/* =========================================================
   DISPLAY-REGISTRY FÜR R.U.D.I.

   Additiv. Verwaltet mehrere physische Displays -- jedes hat eine
   eigene ID (für /route?display=ID und /route/override?display=ID)
   und einen eigenen Override, teilt sich aber den Basis-Zeitplan.
   ========================================================= */

const DEFAULT_DISPLAYS = [
  { id: "display1", name: "Hauptdisplay" },
];

async function handleGetDisplays(request, env) {
  requireKv(env);
  const displays = (await env.RUDI_KV.get("displays:registry", "json")) || DEFAULT_DISPLAYS;
  return jsonResponse(displays, 200, request);
}

async function handleAddDisplay(request, env) {
  requireKv(env);
  const body = await request.json().catch(() => null);

  if (!body || !body.id || !body.name) {
    return jsonResponse(
      { error: "Missing id or name", example: { id: "display2", name: "Küche" } },
      400,
      request
    );
  }

  const displays = (await env.RUDI_KV.get("displays:registry", "json")) || DEFAULT_DISPLAYS;
  const filtered = displays.filter((d) => d.id !== body.id);
  filtered.push({ id: body.id, name: body.name });

  await env.RUDI_KV.put("displays:registry", JSON.stringify(filtered));

  return jsonResponse({ added: true, displays: filtered }, 200, request);
}

async function handleRemoveDisplay(request, env) {
  requireKv(env);
  const url = new URL(request.url);
  const id = url.searchParams.get("id");

  if (!id) return jsonResponse({ error: "Missing id parameter" }, 400, request);
  if (id === "display1") {
    return jsonResponse({ error: "Hauptdisplay (display1) kann nicht entfernt werden" }, 400, request);
  }

  const displays = (await env.RUDI_KV.get("displays:registry", "json")) || DEFAULT_DISPLAYS;
  const filtered = displays.filter((d) => d.id !== id);

  await env.RUDI_KV.put("displays:registry", JSON.stringify(filtered));
  // Zugehörigen Override gleich mit aufräumen
  await env.RUDI_KV.delete(`schedule:override:${id}`);

  return jsonResponse({ removed: true, displays: filtered }, 200, request);
}

/* =========================================================
   STANDORT FÜR FLUGRADAR-SEITEN

   Additiv. Der Trackingpunkt ("wo bin ich gerade") wird serverseitig
   gespeichert -- nicht nur im Browser (localStorage o.ä.) -- damit
   sowohl die Live-Ansicht im Browser als auch der automatische
   Screenshot-Workflow (headless, ohne eigenes Gedächtnis zwischen
   Läufen) denselben, zuletzt gesetzten Ort verwenden.
   ========================================================= */

const DEFAULT_LOCATION = { lat: 48.1523053182125, lon: 11.503841513918516, label: "Laimer Str. 27" };

async function handleGetLocation(request, env) {
  requireKv(env);
  const stored = await env.RUDI_KV.get("flightradar:location", "json");
  return jsonResponse(stored || DEFAULT_LOCATION, 200, request);
}

async function handleSetLocation(request, env) {
  requireKv(env);
  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  const label = url.searchParams.get("label") || `${lat.toFixed(2)}, ${lon.toFixed(2)}`;

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return jsonResponse(
      { error: "Missing or invalid lat/lon", example: "/location?lat=48.1547&lon=11.5074&label=M%C3%BCnchen" },
      400,
      request
    );
  }

  const location = { lat, lon, label };
  await env.RUDI_KV.put("flightradar:location", JSON.stringify(location));

  return jsonResponse({ set: true, ...location }, 200, request);
}

async function handleGetChannels(request, env) {
  requireKv(env);
  const raw = (await env.RUDI_KV.get("channels:registry", "json")) || DEFAULT_CHANNELS;

  // Selbstheilung: Duplikate (gleiche "file") entfernen -- letzter
  // Eintrag gewinnt. Falls dabei was bereinigt wurde, gleich sauber
  // zurückschreiben, damit sich der Fehler nicht wieder ansammelt.
  const byFile = new Map();
  raw.forEach((c) => byFile.set(c.file, c));

  // WICHTIG (Fix, auf Nutzerwunsch): neue Standard-Seiten automatisch
  // nachtragen, falls sie noch nie synchronisiert wurden -- so tauchen
  // frisch in DEFAULT_CHANNELS ergänzte Seiten beim nächsten Laden von
  // selbst auf, ohne manuellen Reset. Eine separate Merkliste
  // ("channels:synced_defaults") verhindert, dass ein absichtlich per
  // /channels/remove entfernter Standard-Kanal hier wieder auftaucht --
  // nur "file"-Werte, die WEDER im aktiven Bestand NOCH je synchronisiert
  // wurden, gelten als wirklich neu.
  const syncedDefaults = new Set((await env.RUDI_KV.get("channels:synced_defaults", "json")) || []);
  let addedCount = 0;
  DEFAULT_CHANNELS.forEach((defaultChannel) => {
    if (!byFile.has(defaultChannel.file) && !syncedDefaults.has(defaultChannel.file)) {
      byFile.set(defaultChannel.file, defaultChannel);
      addedCount += 1;
    }
    syncedDefaults.add(defaultChannel.file);
  });

  const channels = Array.from(byFile.values());

  if (channels.length !== raw.length || addedCount > 0) {
    await env.RUDI_KV.put("channels:registry", JSON.stringify(channels));
    await env.RUDI_KV.put("channels:synced_defaults", JSON.stringify(Array.from(syncedDefaults)));
    logEvent("channels_deduped", { before: raw.length, after: channels.length, autoAdded: addedCount });
  }

  return jsonResponse(channels, 200, request);
}

async function handleResetChannels(request, env) {
  requireKv(env);
  await env.RUDI_KV.put("channels:registry", JSON.stringify(DEFAULT_CHANNELS));
  return jsonResponse(
    { reset: true, channels: DEFAULT_CHANNELS },
    200,
    request
  );
}

async function handleAddChannel(request, env) {
  requireKv(env);
  const body = await request.json().catch(() => null);

  if (!body || !body.name || !body.file) {
    return jsonResponse(
      { error: "Missing name or file", example: { name: "Schneehöhen", file: "snow.html" } },
      400,
      request
    );
  }

  const channels = (await env.RUDI_KV.get("channels:registry", "json")) || DEFAULT_CHANNELS;

  // Duplikate (gleiche Datei) überschreiben statt doppelt anzulegen
  const filtered = channels.filter((c) => c.file !== body.file);
  filtered.push({
    name: body.name,
    file: body.file,
    category: body.category || "R.U.D.I.",
    isApp: Boolean(body.isApp),
  });

  await env.RUDI_KV.put("channels:registry", JSON.stringify(filtered));

  return jsonResponse({ added: true, channels: filtered }, 200, request);
}

/* =========================================================
   MANUELLER SCREENSHOT-REFRESH FÜR R.U.D.I.

   Additiv. Löst den GitHub-Actions-Workflow "Update E-Ink Screenshot"
   im r.u.d.i.-Repo per GitHub-API aus (workflow_dispatch), statt auf
   den nächsten Cron-Lauf zu warten.

   Benötigt: Secret GITHUB_TOKEN (Fine-grained PAT, Actions:
   Read&Write, nur für das r.u.d.i.-Repo)
   ========================================================= */

const GITHUB_REPO = "HMMRMNN/r.u.d.i.";
const GITHUB_WORKFLOW_FILE = "update-screenshot.yml";

async function handleRefresh(request, env) {
  if (!env.GITHUB_TOKEN) {
    return jsonResponse(
      { error: "GITHUB_TOKEN is not configured" },
      503,
      request
    );
  }

  const url = `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${GITHUB_WORKFLOW_FILE}/dispatches`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "rudi-worker",
      },
      body: JSON.stringify({ ref: "main" }),
    });

    if (response.status === 204) {
      return jsonResponse(
        { triggered: true, message: "Workflow gestartet, dauert ~1 Minute" },
        200,
        request
      );
    }

    const detail = await response.text();
    return jsonResponse(
      { error: "GitHub API lehnte den Aufruf ab", status: response.status, detail },
      502,
      request
    );
  } catch (error) {
    return jsonResponse(
      { error: "Anfrage an GitHub fehlgeschlagen", detail: errorMessage(error) },
      502,
      request
    );
  }
}

async function handleRemoveChannel(request, env) {
  requireKv(env);
  const url = new URL(request.url);
  const file = url.searchParams.get("file");

  if (!file) {
    return jsonResponse({ error: "Missing file parameter" }, 400, request);
  }

  const channels = (await env.RUDI_KV.get("channels:registry", "json")) || DEFAULT_CHANNELS;
  const target = file.trim();
  const filtered = channels.filter((c) => c.file.trim() !== target);
  const actuallyRemoved = filtered.length < channels.length;

  await env.RUDI_KV.put("channels:registry", JSON.stringify(filtered));

  return jsonResponse(
    { removed: actuallyRemoved, matched: actuallyRemoved, channels: filtered },
    200,
    request
  );
}

/**
 * Standard-Zeitplan, falls noch nie einer in KV gespeichert wurde.
 *
 * KOMPLETT UMGEBAUT (25.08.2026, auf Nutzerwunsch): Statt einer festen
 * Basis-Rotation + automatisch zugeschalteten Bedingungsfenstern gibt
 * es jetzt für JEDEN Monat (1-12) eine eigene, frei editierbare Liste
 * von Seiten. Keine automatische Erkennung mehr (kein "läuft gerade
 * ein Rennen", kein "ist Winter") -- alles wird in control.html von
 * Hand gepflegt. Rührt man einen Monat nicht an, rotiert es einfach
 * stur zwischen den hier als Default hinterlegten Seiten.
 */
const MONTH_NAMES = [
  "Januar", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];

const DEFAULT_SCHEDULE = {
  monthlyRotation: {
    1: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }, { url: "snow.html", label: "Schneebericht" }],
    2: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }, { url: "snow.html", label: "Schneebericht" }],
    3: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }, { url: "snow.html", label: "Schneebericht" }],
    4: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }],
    5: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }],
    6: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }],
    7: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }],
    8: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }],
    9: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }],
    10: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }],
    11: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }, { url: "snow.html", label: "Schneebericht" }],
    12: [{ url: "weather.html", label: "Wetter" }, { url: "paragliding.html", label: "Gleitschirm & Segelflug" }, { url: "snow.html", label: "Schneebericht" }],
  },
  // Jedes Fenster wird für diese Dauer gezeigt, bevor zum nächsten
  // gewechselt wird (Minuten).
  rotationMinutes: 15,
  // Nachtmodus: in diesem Zeitfenster (Berlin-Zeit, Stunden 0-23)
  // pausiert die Aktualisierung komplett -- weder der Screenshot-
  // Workflow noch das Display machen dann irgendwas, spart GitHub-
  // Actions-Minuten und schont das E-Ink-Panel. startHour/endHour
  // dürfen über Mitternacht hinausgehen (z.B. 23 -> 7).
  nightMode: { enabled: false, startHour: 0, endHour: 7 },
};

/**
 * Prüft, ob JETZT (Berlin-Zeit) innerhalb des konfigurierten
 * Nachtmodus-Fensters liegt. Behandelt auch über-Mitternacht-Bereiche
 * (z.B. 23 Uhr bis 7 Uhr) korrekt.
 */
function isNightModeActive(nightMode, now) {
  if (!nightMode || !nightMode.enabled) return false;

  const hour = now.getHours();
  const { startHour, endHour } = nightMode;

  if (startHour === endHour) return false; // 0-Stunden-Fenster == aus

  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  // Über Mitternacht hinweg, z.B. 23 -> 7
  return hour >= startHour || hour < endHour;
}

/**
 * Hängt pizza.html an eine Rotation an, falls gerade eine frische
 * Fahrt-Erkennung vorliegt (< PIZZA_WINDOW_HOURS) -- rein additiv,
 * rührt das übergebene Monats-Raster selbst nicht an. Kein KV-Eintrag
 * vorhanden oder abgelaufen -> unveränderte Rotation zurück.
 */
async function maybeInsertPizzaWindow(env, baseRotation) {
  try {
    const state = await env.RUDI_KV.get("pizza:state", "json");
    if (!state || !state.detectedAt) return baseRotation;

    const ageHours = (Date.now() - Date.parse(state.detectedAt)) / 3600000;
    if (ageHours >= PIZZA_WINDOW_HOURS) return baseRotation;

    return [...baseRotation, { url: "pizza.html", label: "Pizza-Bilanz" }];
  } catch (error) {
    return baseRotation;
  }
}

/**
 * Wie maybeInsertPizzaWindow, nur für interessante Flugzeuge --
 * schiebt A.L.V.I.N.html additiv in die Rotation, solange die letzte
 * Erkennung noch innerhalb von FLIGHT_ALERT_WINDOW_MINUTES liegt.
 */
async function maybeInsertFlightAlertWindow(env, baseRotation) {
  try {
    const state = await env.RUDI_KV.get("flightalert:state", "json");
    if (!state || !state.detectedAt) return baseRotation;

    const ageMinutes = (Date.now() - Date.parse(state.detectedAt)) / 60000;
    if (ageMinutes >= FLIGHT_ALERT_WINDOW_MINUTES) return baseRotation;

    return [...baseRotation, { url: "A.L.V.I.N.html", label: "Flugradar" }];
  } catch (error) {
    return baseRotation;
  }
}

async function handleGetRoute(request, env) {
  requireKv(env);

  const url = new URL(request.url);
  const displayId = url.searchParams.get("display") || "display1";

  const now = new Date(
    new Date().toLocaleString("en-US", { timeZone: "Europe/Berlin" })
  );
  const todayIso = now.toISOString().slice(0, 10);

  // 1. Manueller Override für heute (pro Display eigener Speicher) --
  // hat immer Vorrang, unterbricht die Rotation komplett für den Rest
  // des Tages -- aber nur für DIESES Display, nicht für andere.
  const overrideRaw = await env.RUDI_KV.get(`schedule:override:${displayId}`, "json");
  if (overrideRaw && overrideRaw.date === todayIso) {
    return jsonResponse(
      {
        url: resolveUrl(overrideRaw.url),
        source: "override",
        label: overrideRaw.label || overrideRaw.url,
        display: displayId,
      },
      200,
      request
    );
  }

  const schedule = (await env.RUDI_KV.get("schedule:config", "json")) || DEFAULT_SCHEDULE;

  // 1b. Nachtmodus: komplette Pause, wenn aktiviert und gerade
  // innerhalb des konfigurierten Zeitfensters. Kein "url" in der
  // Antwort -- der Screenshot-Workflow erkennt "sleeping: true" und
  // überspringt den teuren Playwright-Schritt komplett, statt ein
  // Bild zu erzeugen.
  if (isNightModeActive(schedule.nightMode, now)) {
    return jsonResponse(
      {
        sleeping: true,
        source: "night",
        label: "Nachtmodus aktiv",
        display: displayId,
      },
      200,
      request
    );
  }

  // 2. Monats-Rotation nachschlagen -- komplett manuell gepflegt, keine
  // automatische Bedingungsprüfung mehr.
  const month = now.getMonth() + 1; // 1-12
  const monthlyRotation = (schedule.monthlyRotation && schedule.monthlyRotation[month]) || [];

  // 2b. Pizza-Bonus: additiv, unabhängig vom Monats-Raster. Läuft eine
  // frische Fahrt-Erkennung (< 24h), wird pizza.html zusätzlich in die
  // heutige Rotation eingeschoben -- OHNE dass dafür irgendwer am
  // Monats-Raster etwas einstellen müsste. Fällt von selbst wieder
  // raus, sobald die 24h um sind.
  const withPizza = await maybeInsertPizzaWindow(env, monthlyRotation);

  // 2c. Genauso für interessante Flugzeuge (siehe Kommentar bei
  // maybeInsertFlightAlertWindow) -- additiv obendrauf.
  const rotation = await maybeInsertFlightAlertWindow(env, withPizza);

  if (!rotation.length) {
    // Für diesen Monat wurde nichts hinterlegt -- Wetter als
    // Fallback zeigen, statt mit einem Fehler auszufallen.
    return jsonResponse(
      {
        url: resolveUrl("weather.html"),
        source: "fallback",
        label: "Kein Zeitplan für diesen Monat hinterlegt",
        month,
        display: displayId,
      },
      200,
      request
    );
  }

  // 3. Deterministisch anhand der Uhrzeit den aktuellen Rotations-Slot
  // bestimmen -- so zeigen alle gleichzeitigen Aufrufe (z.B. Screenshot-
  // Workflow + manuelles Nachschauen in control.html) konsistent
  // dasselbe Fenster, ohne einen Zustand speichern zu müssen.
  const minutesSinceMidnight = now.getHours() * 60 + now.getMinutes();
  const slotIndex = Math.floor(minutesSinceMidnight / schedule.rotationMinutes) % rotation.length;
  const current = rotation[slotIndex];

  return jsonResponse(
    {
      url: resolveUrl(current.url),
      source: "rotation",
      label: current.label,
      rotation: rotation.map((w) => w.label),
      slot: `${slotIndex + 1}/${rotation.length}`,
      month,
      monthName: MONTH_NAMES[month - 1],
      display: displayId,
    },
    200,
    request
  );
}

function resolveUrl(pathOrUrl) {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return BASE_URL + pathOrUrl;
}

async function handleSetOverride(request, env) {
  requireKv(env);

  const url = new URL(request.url);
  const displayId = url.searchParams.get("display") || "display1";
  const target = url.searchParams.get("url");
  const label = url.searchParams.get("label") || target;
  const clear = url.searchParams.get("clear") === "1";

  if (clear) {
    await env.RUDI_KV.delete(`schedule:override:${displayId}`);
    return jsonResponse({ cleared: true, display: displayId }, 200, request);
  }

  if (!target) {
    return jsonResponse(
      { error: "Missing url parameter", example: "/route/override?url=weather.html&display=display1" },
      400,
      request
    );
  }

  const now = new Date(
    new Date().toLocaleString("en-US", { timeZone: "Europe/Berlin" })
  );
  const todayIso = now.toISOString().slice(0, 10);

  await env.RUDI_KV.put(
    `schedule:override:${displayId}`,
    JSON.stringify({ date: todayIso, url: target, label })
  );

  return jsonResponse(
    { set: true, date: todayIso, url: resolveUrl(target), label, display: displayId },
    200,
    request
  );
}

async function handleGetSchedule(request, env) {
  requireKv(env);
  const schedule = (await env.RUDI_KV.get("schedule:config", "json")) || DEFAULT_SCHEDULE;
  return jsonResponse(schedule, 200, request);
}

async function handleSetSchedule(request, env) {
  requireKv(env);
  const body = await request.json().catch(() => null);

  if (!body || typeof body !== "object") {
    return jsonResponse({ error: "Invalid JSON body" }, 400, request);
  }

  await env.RUDI_KV.put("schedule:config", JSON.stringify(body));
  return jsonResponse({ saved: true }, 200, request);
}

function requireKv(env) {
  if (!env.RUDI_KV) {
    throw new Error("KV binding RUDI_KV is not configured");
  }
}

/* =========================================================
   HEIZÖL FÜR R.U.D.I. -- DESKTOP-SEITE "HEIZÖL"

   Additiv (auf Nutzerwunsch, 13.12.2026). Zwei Teile:

   1) GET/POST /heizoel -- Tank-Messwerte (Datum + Füllhöhe in cm) im
      KV speichern. Alles Weitere (Liter, Verbrauch, "reicht bis")
      rechnet die Desktop-Seite. Beim ersten Aufruf werden die drei
      Startwerte aus der Übergabe angelegt. Vor jeder Änderung wird
      der alte Stand als heizoel:data:prev gesichert.
        POST {action:"add", date:"2026-12-20", cm:65.5, delivered?:L, price?:€/100L, note?}
        POST {action:"remove", date:"2026-12-20"}
        POST {action:"settings", reorderCm?, occupiedFrom?}

   2) GET /heizoel/preise -- Heizölpreise für PLZ 83224 (Grassau):
      HeizOel24 (Preis-Matrix je Menge + Preisverlauf) und esyoil
      (Preisrechner). Beide APIs sind nicht offiziell dokumentiert,
      deshalb werden die Antworten tolerant ausgewertet; ?debug=1
      liefert gekürzte Rohantworten zum Nachjustieren. Cache 3 h.
      Preisverlauf: mehrere HeizOel24-Verläufe (Bund, Region Traunstein),
      der jeweils längste wird genommen, damit ein volles Jahr zu sehen ist.
      Der tägliche Cron legt zusätzlich einen eigenen Preisverlauf an
      (heizoel:preise:verlauf), damit die Seite auch dann einen
      regionalen Verlauf zeigt, wenn die Verlaufs-API ausfällt.
   ========================================================= */

const HEIZOEL_KEY = "heizoel:data";
const HEIZOEL_DEFAULT = {
  tank: { liter: 3000, cm: 108, form: "rund, aufrecht" },
  reorderCm: 28,
  occupiedFrom: "2026-12-01",
  measurements: [
    { date: "2026-10-07", cm: 90.0, note: "Startwert, vorher Stand unklar" },
    { date: "2026-12-01", cm: 76.0, note: "Herbst, noch nicht bewohnt" },
    { date: "2026-12-13", cm: 68.8, note: "Seit 1.12. bewohnt" },
  ],
};
const HEIZOEL_PLZ = "83224";
const HEIZOEL_AMOUNTS = [1000, 2000, 3000];
const HEIZOEL_UA = "rudi-dashboard/1.0 (privates Dashboard, wenige Abrufe pro Tag)";
const H24_LOCAL = { stateName: "bayern", countyOrCityZipCode: "traunstein", cityZipCode: "grassau-83224" };

async function loadHeizoel(env) {
  const stored = await env.RUDI_KV.get(HEIZOEL_KEY, "json");
  return stored && Array.isArray(stored.measurements) ? stored : { ...HEIZOEL_DEFAULT, measurements: [...HEIZOEL_DEFAULT.measurements] };
}

async function handleHeizoel(request, env) {
  requireKv(env);
  const data = await loadHeizoel(env);
  if (request.method !== "POST") return jsonResponse(data, 200, request);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return jsonResponse({ error: "Ungültiger JSON-Body" }, 400, request);
  const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
  const optNum = (v, min, max) => (v === undefined || v === null || v === "" ? null : Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max ? Math.round(Number(v) * 100) / 100 : NaN);

  if (body.action === "add") {
    const cm = optNum(body.cm, 0, data.tank.cm + 2);
    const delivered = optNum(body.delivered, 0, 20000);
    const price = optNum(body.price, 10, 1000);
    if (!isDate(body.date) || cm === null || Number.isNaN(cm) || Number.isNaN(delivered) || Number.isNaN(price) || (body.replaceDate !== undefined && !isDate(body.replaceDate))) {
      return jsonResponse({ error: "Datum (JJJJ-MM-TT) und Füllhöhe in cm (0–110) nötig", beispiel: { action: "add", date: "2026-12-20", cm: 65.5 } }, 400, request);
    }
    const entry = { date: body.date, cm };
    if (delivered) entry.delivered = delivered;
    if (price) entry.price = price;
    if (typeof body.note === "string" && body.note.trim()) entry.note = body.note.trim().slice(0, 120);
    // replaceDate: beim Bearbeiten einer Messung deren altes Datum (falls
    // das Datum geändert wurde, verschwindet der alte Eintrag).
    data.measurements = data.measurements.filter((m) => m.date !== body.date && m.date !== body.replaceDate).concat(entry).sort((a, b) => a.date.localeCompare(b.date)).slice(-1000);
  } else if (body.action === "remove") {
    if (!isDate(body.date)) return jsonResponse({ error: "Datum fehlt" }, 400, request);
    data.measurements = data.measurements.filter((m) => m.date !== body.date);
  } else if (body.action === "undo") {
    // Letzte Änderung rückgängig: gesicherten Stand zurückholen und den
    // aktuellen als Sicherung behalten (ein zweites "undo" stellt ihn wieder her).
    const prevRaw = await env.RUDI_KV.get(`${HEIZOEL_KEY}:prev`);
    if (!prevRaw) return jsonResponse({ error: "Kein früherer Stand gespeichert" }, 400, request);
    const currentRaw = await env.RUDI_KV.get(HEIZOEL_KEY);
    await env.RUDI_KV.put(HEIZOEL_KEY, prevRaw);
    if (currentRaw) await env.RUDI_KV.put(`${HEIZOEL_KEY}:prev`, currentRaw);
    return jsonResponse(await loadHeizoel(env), 200, request);
  } else if (body.action === "settings") {
    const reorderCm = optNum(body.reorderCm, 0, 100);
    if (Number.isNaN(reorderCm) || (body.occupiedFrom && !isDate(body.occupiedFrom))) return jsonResponse({ error: "Ungültige Einstellung" }, 400, request);
    if (reorderCm !== null) data.reorderCm = reorderCm;
    if (body.occupiedFrom) data.occupiedFrom = body.occupiedFrom;
  } else {
    return jsonResponse({ error: "action muss add, remove, undo oder settings sein" }, 400, request);
  }

  const previous = await env.RUDI_KV.get(HEIZOEL_KEY);
  if (previous) await env.RUDI_KV.put(`${HEIZOEL_KEY}:prev`, previous);
  data.updatedAt = new Date().toISOString();
  await env.RUDI_KV.put(HEIZOEL_KEY, JSON.stringify(data));
  return jsonResponse(data, 200, request);
}

/* =========================================================
   STROM FÜR R.U.D.I. -- DESKTOP-SEITE "STROM"

   Additiv (auf Nutzerwunsch, 21.12.2026), gebaut wie beim Heizöl:
   GET/POST /strom speichert nur die Zählerstände des Zweitarifzählers
   (HT und NT getrennt, beide Pflicht); Verbrauch und Kosten rechnet die
   Desktop-Seite. Beim ersten Aufruf gelten die fünf Ablesungen aus der
   Übergabe. Vor jeder Änderung wird der alte Stand als strom:data:prev
   gesichert.
     POST {action:"add", date:"2026-12-21", ht:1923.1, nt:90605.6, note?, replaceDate?}
     POST {action:"remove", date:"2026-12-21"}
     POST {action:"undo"}
     POST {action:"tariff", from:"2027-01-01", htCt:32.6, ntCt:32.6, baseEurMonth:18.9}
   Tarif Vattenfall laut Nutzer: 32,60 ct/kWh (HT und NT gleich),
   Grundpreis 18,90 €/Monat, tageweise (× 12 / 365).
   ========================================================= */

const STROM_KEY = "strom:data";
const STROM_DEFAULT = {
  provider: "Vattenfall",
  tariffs: [{ from: "2000-01-01", htCt: 32.6, ntCt: 32.6, baseEurMonth: 18.9 }],
  readings: [
    { date: "2026-09-19", ht: 1426.6, nt: 90301.6 },
    { date: "2026-11-08", ht: 1617.8, nt: 90424.1 },
    { date: "2026-11-15", ht: 1649.5, nt: 90447.0 },
    { date: "2026-12-05", ht: 1811.9, nt: 90523.2 },
    { date: "2026-12-21", ht: 1923.1, nt: 90605.6 },
  ],
};

async function loadStrom(env) {
  const stored = await env.RUDI_KV.get(STROM_KEY, "json");
  return stored && Array.isArray(stored.readings) ? stored : JSON.parse(JSON.stringify(STROM_DEFAULT));
}

async function handleStrom(request, env) {
  requireKv(env);
  const data = await loadStrom(env);
  if (request.method !== "POST") return jsonResponse(data, 200, request);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return jsonResponse({ error: "Ungültiger JSON-Body" }, 400, request);
  const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
  const num = (v, min, max) => (v === undefined || v === null || v === "" ? null : Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max ? Math.round(Number(v) * 100) / 100 : NaN);

  if (body.action === "add") {
    const ht = num(body.ht, 0, 9999999), nt = num(body.nt, 0, 9999999);
    if (!isDate(body.date) || ht === null || nt === null || Number.isNaN(ht) || Number.isNaN(nt) || (body.replaceDate !== undefined && !isDate(body.replaceDate))) {
      return jsonResponse({ error: "Datum (JJJJ-MM-TT) sowie HT und NT in kWh nötig", beispiel: { action: "add", date: "2026-12-21", ht: 1923.1, nt: 90605.6 } }, 400, request);
    }
    const entry = { date: body.date, ht, nt };
    if (typeof body.note === "string" && body.note.trim()) entry.note = body.note.trim().slice(0, 120);
    data.readings = data.readings.filter((r) => r.date !== body.date && r.date !== body.replaceDate).concat(entry).sort((a, b) => a.date.localeCompare(b.date)).slice(-2000);
  } else if (body.action === "remove") {
    if (!isDate(body.date)) return jsonResponse({ error: "Datum fehlt" }, 400, request);
    data.readings = data.readings.filter((r) => r.date !== body.date);
  } else if (body.action === "undo") {
    const prevRaw = await env.RUDI_KV.get(`${STROM_KEY}:prev`);
    if (!prevRaw) return jsonResponse({ error: "Kein früherer Stand gespeichert" }, 400, request);
    const currentRaw = await env.RUDI_KV.get(STROM_KEY);
    await env.RUDI_KV.put(STROM_KEY, prevRaw);
    if (currentRaw) await env.RUDI_KV.put(`${STROM_KEY}:prev`, currentRaw);
    return jsonResponse(await loadStrom(env), 200, request);
  } else if (body.action === "tariff") {
    const htCt = num(body.htCt, 1, 300), ntCt = num(body.ntCt, 1, 300), baseEurMonth = num(body.baseEurMonth, 0, 500);
    if (!isDate(body.from) || [htCt, ntCt, baseEurMonth].some((v) => v === null || Number.isNaN(v))) {
      return jsonResponse({ error: "Tarif: gültig ab (JJJJ-MM-TT), Arbeitspreis HT und NT in ct/kWh, Grundpreis in €/Monat" }, 400, request);
    }
    data.tariffs = data.tariffs.filter((t) => t.from !== body.from).concat({ from: body.from, htCt, ntCt, baseEurMonth }).sort((a, b) => a.from.localeCompare(b.from)).slice(-50);
  } else {
    return jsonResponse({ error: "action muss add, remove, undo oder tariff sein" }, 400, request);
  }

  // Sicherung für "Rückgängig" -- beim allerersten Speichern die Startwerte
  const previous = await env.RUDI_KV.get(STROM_KEY);
  await env.RUDI_KV.put(`${STROM_KEY}:prev`, previous || JSON.stringify(STROM_DEFAULT));
  data.updatedAt = new Date().toISOString();
  await env.RUDI_KV.put(STROM_KEY, JSON.stringify(data));
  return jsonResponse(data, 200, request);
}

// ---- Preise ------------------------------------------------------------

async function heizoelFetch(url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: { Accept: "application/json", "User-Agent": HEIZOEL_UA, ...(init.headers || {}) },
      cf: { cacheTtl: 0 },
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* kein JSON */ }
    return { ok: response.ok, status: response.status, json, text: text.slice(0, 4000) };
  } finally {
    clearTimeout(timer);
  }
}

// Alle Objekte einer JSON-Antwort einsammeln (für tolerante Auswertung).
function heizoelWalk(node, visit, path = "") {
  if (Array.isArray(node)) node.forEach((v, i) => heizoelWalk(v, visit, `${path}[${i}]`));
  else if (node && typeof node === "object") {
    visit(node, path);
    Object.entries(node).forEach(([k, v]) => heizoelWalk(v, visit, path ? `${path}.${k}` : k));
  }
}
const heizoelNum = (v) => (typeof v === "number" ? v : typeof v === "string" && /^-?\d+([.,]\d+)?$/.test(v.trim()) ? Number(v.replace(",", ".")) : NaN);

// Angebot je Menge aus einem beliebigen Objekt lesen: Mengenfeld + Preisfeld.
// Preise über 400 gelten als Gesamtpreis und werden auf 100 L umgerechnet.
function heizoelOffersFromJson(json, source) {
  const offers = [];
  heizoelWalk(json, (obj) => {
    const keys = Object.keys(obj);
    const amountKey = keys.find((k) => /^(amount|menge|liter|quantity|volume)$/i.test(k) && HEIZOEL_AMOUNTS.includes(heizoelNum(obj[k])));
    if (!amountKey) return;
    const amount = heizoelNum(obj[amountKey]);
    const priceKeys = keys.filter((k) => /price|preis|brutto/i.test(k) && Number.isFinite(heizoelNum(obj[k])));
    const per100Key = priceKeys.find((k) => /100/i.test(k)) || priceKeys.find((k) => { const v = heizoelNum(obj[k]); return v >= 30 && v <= 400; });
    const totalKey = priceKeys.find((k) => /total|gesamt|sum/i.test(k)) || priceKeys.find((k) => heizoelNum(obj[k]) > 400);
    let per100 = per100Key ? heizoelNum(obj[per100Key]) : NaN;
    if (!(per100 >= 30 && per100 <= 400) && totalKey) per100 = (heizoelNum(obj[totalKey]) / amount) * 100;
    if (per100 >= 30 && per100 <= 400) offers.push({ source, amount, per100: Math.round(per100 * 100) / 100, total: Math.round((per100 * amount) / 100) });
  });
  // pro Menge den günstigsten Wert behalten
  const best = {};
  offers.forEach((o) => { if (!best[o.amount] || o.per100 < best[o.amount].per100) best[o.amount] = o; });
  return Object.values(best).sort((a, b) => a.amount - b.amount);
}

// esyoil: Preis je 100 L steckt laut Community-Skripten unter pricing["100L"|"_100L"].brutto.
function heizoelEsyPer100(json) {
  let found = NaN;
  heizoelWalk(json, (obj) => {
    if (Number.isFinite(found)) return;
    for (const [k, v] of Object.entries(obj)) {
      if (/^_?100\s*l$/i.test(k) && v && typeof v === "object") {
        const b = heizoelNum(v.brutto ?? v.gross ?? v.price);
        if (b >= 30 && b <= 400) { found = b; return; }
      }
    }
  });
  return found;
}

// Preisverlauf: größtes Array aus Objekten mit Datum + plausiblem Preis.
function heizoelHistoryFromJson(json) {
  let best = [];
  const toDate = (v) => {
    if (typeof v === "number" && v > 1e11) return new Date(v).toISOString().slice(0, 10);
    if (typeof v === "string") {
      const ms = v.match(/\/Date\((\d+)/);
      if (ms) return new Date(Number(ms[1])).toISOString().slice(0, 10);
      const d = v.match(/^(\d{4}-\d{2}-\d{2})/);
      if (d) return d[1];
      const de = v.match(/^(\d{2})\.(\d{2})\.(\d{4})/);
      if (de) return `${de[3]}-${de[2]}-${de[1]}`;
    }
    return null;
  };
  const scan = (node) => {
    if (Array.isArray(node)) {
      const pts = node.map((o) => {
        if (Array.isArray(o) && o.length >= 2) { const d = toDate(o[0]); const p = heizoelNum(o[1]); return d && p >= 30 && p <= 400 ? [d, p] : null; }
        if (!o || typeof o !== "object") return null;
        const dateKey = Object.keys(o).find((k) => toDate(o[k]) && /date|time|day|tag|datum|x/i.test(k)) || Object.keys(o).find((k) => toDate(o[k]));
        const priceKey = Object.keys(o).find((k) => /price|preis|value|avg|y/i.test(k) && heizoelNum(o[k]) >= 30 && heizoelNum(o[k]) <= 400);
        return dateKey && priceKey ? [toDate(o[dateKey]), heizoelNum(o[priceKey])] : null;
      }).filter(Boolean);
      if (pts.length > best.length) best = pts;
      node.forEach(scan);
    } else if (node && typeof node === "object") Object.values(node).forEach(scan);
  };
  scan(json);
  const byDay = {};
  best.forEach(([d, p]) => { byDay[d] = Math.round(p * 100) / 100; });
  return Object.entries(byDay).sort((a, b) => a[0].localeCompare(b[0]));
}

// HeizOel24-Tagespreis als XML (DailyPriceXml.ashx): erster <price>-Wert,
// deutsches Zahlenformat. Werte über 400 gelten als Gesamtpreis für 3000 L.
function heizoelXmlPrice(text) {
  const m = (text || "").match(/<price[^>]*>\s*([\d.,]+)\s*<\/price>/i);
  if (!m) return NaN;
  let v = m[1];
  if (v.includes(",")) v = v.replace(/\./g, "").replace(",", ".");
  let n = Number(v);
  if (n > 400) n = (n / 3000) * 100;
  return n >= 30 && n <= 400 ? n : NaN;
}

const heizoelCoverage = (pts) => (pts.length > 1 ? Math.round((Date.parse(pts[pts.length - 1][0]) - Date.parse(pts[0][0])) / 86400000) : 0);

async function fetchHeizoelPrices({ debug = false } = {}) {
  const out = { plz: HEIZOEL_PLZ, fetchedAt: new Date().toISOString(), offers: [], history: null, histories: [], errors: [] };
  const raw = {};
  const qs = new URLSearchParams({ zipCode: HEIZOEL_PLZ, productId: "1" });
  HEIZOEL_AMOUNTS.forEach((a) => qs.append("amounts", String(a)));
  qs.append("stations", "1");
  const now = new Date();
  const yearAgo = new Date(now.getTime() - 370 * 86400000);

  // Verlaufs-Kandidaten. Live geprüft am 13.12.2026: rangeType 1 = 3 Monate,
  // 3 = 6 Monate, 4 = 1 Monat, 5 = 1 Woche, 2 ungültig. Ein volles Jahr
  // liefert der Jahresdurchschnitt (chartapi, Bund). Für die Region werden
  // zusätzlich rangeType 0, 6 und 7 versucht (probe: Fehler werden nicht
  // gemeldet), vielleicht reicht einer davon über ein Jahr.
  const histReqs = [
    { name: "heizoel24_average_year", kind: "national", url: `https://www.heizoel24.de/api/chartapi/GetAveragePriceHistory?countryId=1&minDate=${encodeURIComponent(yearAgo.toDateString())}&maxDate=${encodeURIComponent(now.toDateString())}` },
    { name: "heizoel24_history_rt3", kind: "national", url: "https://www.heizoel24.de/api/site/1/prices/history?amount=3000&productId=1&rangeType=3" },
    ...[3, 0, 6, 7].map((rt) => ({ name: `heizoel24_history_local_rt${rt}`, kind: "regional", probe: rt !== 3, url: `https://www.heizoel24.de/api/site/1/prices/history-local?${new URLSearchParams({ regionId: "0", rangeType: String(rt), withEndDate: "true", ...H24_LOCAL })}` })),
  ];

  const [matrix, esy, ...hists] = await Promise.allSettled([
    heizoelFetch(`https://www.heizoel24.de/api/site/1/prices/matrix?${qs}`),
    heizoelFetch("https://backbone.esyoil.com/heating-oil-calculator/v1/calculate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipcode: HEIZOEL_PLZ, amount: 3000, unloading_points: 1, payment_type: "ec", prod: "normal", hose: "fortyMetre", short_vehicle: "withTrailer", deliveryTimes: "normal" }),
    }),
    ...histReqs.map((h) => heizoelFetch(h.url)),
  ]);
  const settle = (name, r, probe = false) => {
    if (r.status !== "fulfilled") { if (!probe) out.errors.push(`${name}: ${errorMessage(r.reason)}`); return null; }
    if (debug) raw[name] = { status: r.value.status, body: r.value.text };
    if (!r.value.ok) { if (!probe) out.errors.push(`${name}: HTTP ${r.value.status}`); return null; }
    return r.value;
  };

  const m = settle("heizoel24_matrix", matrix);
  if (m && m.json) {
    const offers = heizoelOffersFromJson(m.json, "HeizOel24");
    if (offers.length) out.offers.push(...offers);
    else out.errors.push("heizoel24_matrix: keine Preise erkannt");
  }
  // Tagespreis-XML nur als Ersatz, wenn die Matrix keinen 3000-L-Preis hat
  const d = out.offers.some((o) => o.amount === 3000) ? null
    : settle("heizoel24_daily_xml", (await Promise.allSettled([heizoelFetch(`https://www.heizoel24.de/DailyPriceXml.ashx?zipCode=${HEIZOEL_PLZ}&litre=3000&unloadingpoints=1`, { headers: { Accept: "application/xml, text/xml, */*" } })]))[0]);
  if (d) {
    const per100 = heizoelXmlPrice(d.text);
    if (Number.isFinite(per100)) out.offers.push({ source: "HeizOel24", amount: 3000, per100: Math.round(per100 * 100) / 100, total: Math.round(per100 * 30) });
  }
  const e = settle("esyoil", esy);
  if (e && e.json) {
    let per100 = heizoelEsyPer100(e.json);
    if (!Number.isFinite(per100)) per100 = heizoelOffersFromJson(e.json, "esyoil").find((o) => o.amount === 3000)?.per100 ?? NaN;
    if (Number.isFinite(per100)) out.offers.push({ source: "esyoil", amount: 3000, per100: Math.round(per100 * 100) / 100, total: Math.round(per100 * 30) });
    else out.errors.push("esyoil: kein Preis erkannt");
  }
  out.offers.sort((a, b) => a.amount - b.amount || a.source.localeCompare(b.source));

  const cands = [];
  hists.forEach((r, i) => {
    const h = histReqs[i];
    const v = settle(h.name, r, h.probe);
    if (!v || !v.json) return;
    const points = heizoelHistoryFromJson(v.json);
    if (points.length >= 5) cands.push({ ...h, points, coverage: heizoelCoverage(points) });
  });
  const best = (kind) => cands.filter((c) => c.kind === kind).sort((a, b) => b.coverage - a.coverage || b.points.length - a.points.length)[0];
  const reg = best("regional"), nat = best("national");
  const cutoff = new Date(now.getTime() - 400 * 86400000).toISOString().slice(0, 10);
  const pack = (c, source) => ({ source, kind: c.kind, coverageDays: c.coverage, points: c.points.filter(([day]) => day >= cutoff) });
  if (reg) out.histories.push(pack(reg, "HeizOel24, Region Traunstein"));
  if (nat) out.histories.push(pack(nat, "HeizOel24, Bundesdurchschnitt"));
  // Hauptverlauf: regional, wenn er ein Jahr abdeckt, sonst der längere
  out.history = reg && (reg.coverage >= 300 || !nat || reg.coverage >= nat.coverage) ? out.histories[0] : out.histories[out.histories.length - 1] || null;
  if (debug) {
    out.raw = raw;
    out.candidates = cands.map((c) => ({ name: c.name, points: c.points.length, coverageDays: c.coverage, first: c.points[0][0], last: c.points[c.points.length - 1][0] }));
  }
  return out;
}

/**
 * GET /heizoel/temperaturen?from=YYYY-MM-DD
 * Tagesmitteltemperaturen für Grassau aus Stationsmessungen des DWD,
 * abgefragt über Bright Sky (api.brightsky.dev, freie DWD-Daten).
 * Nur Beobachtungen (historical/recent/current/synop), keine Vorhersage.
 * Ein Tag zählt nur mit mindestens 18 Stundenwerten. 3 h Edge-Cache.
 * Antwort: { days: [{ date, tmean, hours, stations }], stations: [...] }
 */
const HEIZOEL_TEMP_POINT = { lat: 47.7756, lon: 12.4552 };
async function handleHeizoelTemperatures(request, env) {
  const url = new URL(request.url);
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
  let from = url.searchParams.get("from") || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) from = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10);
  // höchstens 400 Tage zurück
  const minFrom = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
  if (from < minFrom) from = minFrom;
  if (from > today) from = today;

  const cacheKey = new Request(`https://rudi-cache.internal/heizoel/temperaturen/${from}/${today}`);
  const cached = await caches.default.match(cacheKey);
  if (cached) return jsonResponse(await cached.json(), 200, request);

  const lastDate = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  const target = `https://api.brightsky.dev/weather?lat=${HEIZOEL_TEMP_POINT.lat}&lon=${HEIZOEL_TEMP_POINT.lon}&date=${from}&last_date=${lastDate}&tz=Europe/Berlin`;
  let data;
  try {
    const response = await fetch(target, {
      headers: { Accept: "application/json", "User-Agent": "RUDI-Weatherstation/1.0 (+https://hmmrmnn.github.io/r.u.d.i./)" },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Bright Sky HTTP ${response.status}`);
    data = await response.json();
  } catch (error) {
    return jsonResponse({ error: "Temperaturen gerade nicht verfügbar", detail: errorMessage(error) }, 502, request);
  }

  const OBS = new Set(["historical", "recent", "current", "synop"]);
  const sources = new Map((data.sources || []).filter((src) => OBS.has(src.observation_type)).map((src) => [src.id, src]));
  const byDay = new Map();
  for (const w of data.weather || []) {
    if (!sources.has(w.source_id) || !Number.isFinite(w.temperature)) continue;
    const day = String(w.timestamp).slice(0, 10);
    if (day > today) continue;
    if (!byDay.has(day)) byDay.set(day, { sum: 0, n: 0, src: new Set() });
    const d = byDay.get(day);
    d.sum += w.temperature;
    d.n += 1;
    d.src.add(w.source_id);
  }
  const days = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
    .filter(([, d]) => d.n >= 18)
    .map(([date, d]) => ({ date, tmean: Math.round((d.sum / d.n) * 10) / 10, hours: d.n, stations: [...d.src] }));
  const usedIds = new Set(days.flatMap((d) => d.stations));
  const body = {
    days,
    stations: [...sources.values()].filter((src) => usedIds.has(src.id)).map((src) => ({
      id: src.id, dwdId: src.dwd_station_id, name: src.station_name, type: src.observation_type,
      distanceKm: Number.isFinite(src.distance) ? Math.round(src.distance / 100) / 10 : null, heightM: src.height ?? null,
    })),
    from, to: today,
    source: "Deutscher Wetterdienst (Stationsmessungen), abgefragt über Bright Sky",
    sourceUrl: "https://brightsky.dev",
  };
  await caches.default.put(cacheKey, new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=10800" } }));
  return jsonResponse(body, 200, request);
}

async function handleHeizoelPrices(request, env) {
  const url = new URL(request.url);
  const debug = url.searchParams.get("debug") === "1";
  const cache = caches.default;
  const cacheKey = new Request(`${url.origin}/__rudi_cache/heizoel-preise-v3`, { method: "GET" });
  if (!debug) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const payload = await cached.json();
      if (env.RUDI_KV) payload.own = (await env.RUDI_KV.get("heizoel:preise:verlauf", "json")) || [];
      return jsonResponse(payload, 200, request);
    }
  }
  const payload = await fetchHeizoelPrices({ debug });
  if (!debug && (payload.offers.length || payload.history)) {
    await cache.put(cacheKey, new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=10800" } }));
  }
  if (env.RUDI_KV) payload.own = (await env.RUDI_KV.get("heizoel:preise:verlauf", "json")) || [];
  return jsonResponse(payload, 200, request);
}

// Täglicher Cron: eigenen Preisverlauf für 83224 fortschreiben (max. 2 Jahre).
async function recordHeizoelPrice(env) {
  if (!env.RUDI_KV) return;
  const p = await fetchHeizoelPrices();
  const pick = (src, amount) => p.offers.find((o) => o.source === src && o.amount === amount)?.per100 ?? null;
  const entry = { date: new Date().toISOString().slice(0, 10), h24_3000: pick("HeizOel24", 3000), h24_1000: pick("HeizOel24", 1000), esy_3000: pick("esyoil", 3000) };
  if (entry.h24_3000 === null && entry.esy_3000 === null) return;
  const list = ((await env.RUDI_KV.get("heizoel:preise:verlauf", "json")) || []).filter((x) => x.date !== entry.date);
  list.push(entry);
  await env.RUDI_KV.put("heizoel:preise:verlauf", JSON.stringify(list.slice(-730)));
}

/* =========================================================
   MONITORING FÜR R.U.D.I.

   Additiv. Prüft echte Erreichbarkeit der angebundenen Dienste (nicht
   nur "ist der Secret gesetzt"), und schickt bei Problemen eine
   Push-Benachrichtigung über ntfy.sh (kostenlos, kein Account nötig --
   einfach einen eigenen, schwer erratbaren Themen-Namen als
   NTFY_TOPIC-Secret hinterlegen und die ntfy-App/Website auf dieses
   Thema abonnieren).
   ========================================================= */

async function runHealthCheck(env) {
  const checks = {};

  checks.kv = { ok: Boolean(env.RUDI_KV) };

  // Paraglidable -- echter Live-Check, nicht nur "Key gesetzt"
  if (!env.PARAGLIDABLE_KEY) {
    checks.paraglidable = { ok: false, reason: "PARAGLIDABLE_KEY nicht gesetzt" };
  } else {
    try {
      const res = await fetch(
        `https://api.paraglidable.com/?key=${env.PARAGLIDABLE_KEY}&format=JSON&version=1`,
        { signal: AbortSignal.timeout(8000) }
      );
      checks.paraglidable = { ok: res.ok, status: res.status };
    } catch (error) {
      checks.paraglidable = { ok: false, reason: errorMessage(error) };
    }
  }

  // Holfuy -- ein Stellvertreter-Stationsaufruf reicht als Lebenszeichen
  if (!env.HOLFUY_KEY) {
    checks.holfuy = { ok: false, reason: "HOLFUY_KEY nicht gesetzt" };
  } else {
    try {
      const res = await fetch(
        `https://api.holfuy.com/live/?s=604&pw=${env.HOLFUY_KEY}&m=JSON`,
        { signal: AbortSignal.timeout(8000) }
      );
      checks.holfuy = { ok: res.ok, status: res.status };
    } catch (error) {
      checks.holfuy = { ok: false, reason: errorMessage(error) };
    }
  }

  checks.githubToken = { ok: Boolean(env.GITHUB_TOKEN) };

  // Open-Meteo -- keine Keys, aber trotzdem prüfen, da alle Wetter-/
  // Schneeseiten komplett davon abhängen
  try {
    const res = await fetch(
      "https://api.open-meteo.com/v1/forecast?latitude=47.7756&longitude=12.4550&hourly=temperature_2m",
      { signal: AbortSignal.timeout(8000) }
    );
    checks.openMeteo = { ok: res.ok, status: res.status };
  } catch (error) {
    checks.openMeteo = { ok: false, reason: errorMessage(error) };
  }

  // Route-System selbst -- wenn das kaputt ist, zeigt der Screenshot-
  // Workflow den Fallback statt der geplanten Seite
  let routeOk = false;
  try {
    if (env.RUDI_KV) {
      await env.RUDI_KV.get("schedule:config");
      routeOk = true;
    }
  } catch (error) {
    routeOk = false;
  }
  checks.routeSystem = { ok: routeOk };

  const allOk = Object.values(checks).every((c) => c.ok);

  return { ok: allOk, checks, timestamp: new Date().toISOString() };
}

async function healthResponse(request, env) {
  const result = await runHealthCheck(env);

  return jsonResponse(
    {
      ok: result.ok,
      service: "R.U.D.I. Worker Platform",
      version: WORKER_VERSION,
      timestamp: result.timestamp,
      checks: result.checks,
    },
    result.ok ? 200 : 503,
    request
  );
}

async function handleNtfyTest(request, env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    return jsonResponse({ error: "TELEGRAM_BOT_TOKEN oder TELEGRAM_CHAT_ID ist nicht gesetzt (Cloudflare → rudi → Settings → Variables and secrets)" }, 400, request);
  }
  try {
    const response = await sendTelegram(env, {
      title: "R.U.D.I. Testnachricht",
      body: "Wenn du das siehst, funktioniert die Einrichtung.",
    });
    const responseBody = await response.text().catch(() => null);
    return jsonResponse(
      { sent: response.ok, telegramStatus: response.status, telegramResponseBody: responseBody },
      response.ok ? 200 : 502, request
    );
  } catch (error) {
    return jsonResponse({ error: "Senden fehlgeschlagen", detail: errorMessage(error) }, 502, request);
  }
}

async function sendAlertIfUnhealthy(env, result) {
  if (result.ok) return;
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    logEvent("healthcheck_failed_no_telegram", { checks: result.checks });
    return;
  }

  const failed = Object.entries(result.checks)
    .filter(([, v]) => !v.ok)
    .map(([k, v]) => `${k}: ${v.reason || `HTTP ${v.status}` || "fehlgeschlagen"}`)
    .join("\n");

  try {
    await sendTelegram(env, {
      title: "R.U.D.I. Problem erkannt",
      body: `Folgende Dienste sind gerade gestört:\n\n${failed}`,
    });
  } catch (error) {
    logEvent("telegram_send_failed", { error: errorMessage(error) });
  }
}

function jsonResponse(payload, status, request, extraHeaders = {}) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      // Alle unsere Endpunkte liefern dynamische/aktuelle Daten -- kein
      // Endpunkt soll je vom Browser gecacht werden. Statt das an jeder
      // Aufrufstelle einzeln zu wiederholen, ist es hier der Standard.
      // Einzelne Aufrufe können es über extraHeaders weiterhin
      // überschreiben, falls je nötig.
      "Cache-Control": "no-store",
      ...corsHeaders(request),
      ...extraHeaders,
    },
  });
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  const allowedOrigin = !origin
    ? "*"
    : CONFIG.allowedOrigins.has(origin)
      ? origin
      : "https://hmmrmnn.github.io";

  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    // WICHTIG (Fix 04.09.2026): ohne Expose-Headers kann JavaScript im
    // Browser einen Header zwar in den Netzwerk-Entwicklertools sehen,
    // aber NICHT per fetch()/response.headers.get() auslesen -- auch
    // wenn der Header technisch in der Antwort steht. Nötig, damit
    // military-radar.html/display.html den echten Datenzeitstempel
    // anzeigen können statt nur "wann hat der Browser abgefragt".
    "Access-Control-Expose-Headers": "X-MARVIN-Fetched-At, X-MARVIN-Data-Age-Seconds",
    Vary: "Origin",
  };
}

function errorMessage(error) {
  if (error instanceof Error) {
    if (error.name === "AbortError") return "Upstream request timed out";
    return error.message;
  }
  return String(error);
}

function logEvent(event, fields = {}) {
  console.log(JSON.stringify({ event, timestamp: new Date().toISOString(), ...fields }));
}
