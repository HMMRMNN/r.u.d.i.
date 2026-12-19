#!/usr/bin/env node
/**
 * Holt vergangene Flying-Bulls-Flüge über OpenSky Network nach und
 * schickt sie an den Worker-Import-Endpoint.
 *
 * Existiert, weil der direkte Abruf AUS DEM CLOUDFLARE WORKER heraus
 * (siehe worker/src/index.js, backfillFlyingBulls()) an einem
 * Cloudflare-522 ("Connection timed out") beim OpenSky-OAuth2-Token-
 * Endpoint scheitert -- offenbar blockt OpenSky Cloudflares Netzwerk
 * auf TCP-Ebene, ein normaler Browser/eine normale Server-IP (wie ein
 * GitHub-Actions-Runner) kommt aber durch. Dieses Skript macht also
 * denselben Abruf, nur von einer normalen IP aus, und schickt die
 * Ergebnisse per POST an /flyingbulls/archive/import, das sie dann
 * ins Archiv einträgt (gleiche Dedupe-Logik wie der direkte Abruf).
 *
 * Aufruf: node scripts/flyingbulls-backfill.mjs
 * Benötigt als Umgebungsvariablen:
 *   OPENSKY_CLIENT_ID, OPENSKY_CLIENT_SECRET  -- OpenSky "Api Client"
 *   FLYINGBULLS_IMPORT_TOKEN                  -- muss mit dem gleich-
 *                                                 namigen Cloudflare-
 *                                                 Secret übereinstimmen
 *   DAYS (optional, Standard 30)
 *   RUDI_WORKER (optional, Standard https://rudi.marvinradar.workers.dev)
 */

// WICHTIG: muss mit FLYING_BULLS_REGISTRATIONS in worker/src/index.js
// synchron gehalten werden -- es gibt keinen automatischen Abgleich,
// weil der Worker-Code nicht ohne Weiteres aus einem Plain-Node-Skript
// importierbar ist (Cloudflare-Workers-Modul, kein Standard-ESM-Paket).
const FLYING_BULLS_REGISTRATIONS = [
  "OE-CKW", "OE-ADM", "OE-AMM", "F-AYSB", "N991DM", "OE-EDM", "OE-EAS",
  "OE-LDM", "N996DM", "OE-ARN", "OE-ARO", "N50429", "N68RW", "N25Y",
  "N6123C", "OE-EFB", "F-AZSB", "OE-EMM", "OE-ERB", "OE-FSE", "OE-EMD",
  "OE-FAS", "OE-FRB", "OE-FDM", "D-ICDM", "OE-XTV", "N11FX", "OE-XDM",
  "OE-XSY", "D-HSDM", "D-HTDM", "D-HUDM", "OE-XFB", "N69KL", "OE-XKF",
];

const ADSBDB_API = "https://api.adsbdb.com/v0";
const OPENSKY_TOKEN_URL = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";
const OPENSKY_API = "https://opensky-network.org/api";
const USER_AGENT = "RUDI-Weatherstation/1.0 (+https://hmmrmnn.github.io/r.u.d.i./)";

const DAYS = Number(process.env.DAYS) > 0 ? Math.min(Number(process.env.DAYS), 365) : 30;
const RUDI_WORKER = process.env.RUDI_WORKER || "https://rudi.marvinradar.workers.dev";

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`Fehlt: Umgebungsvariable ${name}`);
    process.exit(1);
  }
  return value;
}

async function resolveIcao24(reg) {
  const response = await fetch(`${ADSBDB_API}/aircraft/${encodeURIComponent(reg)}`, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
  });
  if (!response.ok) throw new Error(`adsbdb HTTP ${response.status}`);
  const data = await response.json();
  const hex = data?.response?.aircraft?.mode_s || data?.response?.mode_s || null;
  if (!hex) throw new Error("adsbdb lieferte keinen mode_s/Hexcode");
  return String(hex).trim().toLowerCase();
}

// Gleicher adsbdb-Aufruf wie resolveIcao24, nur fürs Foto -- getrennt
// gehalten, weil ein fehlendes Foto nie den Hex-Lookup (und damit den
// ganzen Backfill für diese Registrierung) scheitern lassen soll.
async function resolveAircraftPhoto(reg) {
  try {
    const response = await fetch(`${ADSBDB_API}/aircraft/${encodeURIComponent(reg)}`, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    });
    if (!response.ok) return null;
    const data = await response.json();
    const aircraft = data?.response?.aircraft || null;
    return aircraft?.url_photo_thumbnail || aircraft?.url_photo || null;
  } catch {
    return null;
  }
}

async function getOpenSkyToken(clientId, clientSecret) {
  const response = await fetch(OPENSKY_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "User-Agent": USER_AGENT },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }),
  });
  const bodyText = await response.text();
  if (!response.ok) throw new Error(`OpenSky-Token-Anfrage fehlgeschlagen: HTTP ${response.status} -- ${bodyText.slice(0, 200)}`);
  const data = JSON.parse(bodyText);
  if (!data.access_token) throw new Error("OpenSky-Antwort enthält keinen access_token");
  return data.access_token;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// WICHTIG (Fix, nach echtem Fehlschlag): der erste Lauf mit 4-facher
// Nebenläufigkeit über alle Registrierungen hinweg hat OpenSky sofort
// mit "429 Too many requests" gedrosselt -- bei ~1000 Einzelanfragen
// (34 Registrierungen x 1-Tage-Fenster über DAYS Tage) blieb praktisch
// nichts übrig. fetchOpenSkyFlights wiederholt einen 429 jetzt mit
// Backoff (Retry-After-Header, falls vorhanden, sonst steigende
// Wartezeit), UND der Haupt-Loop unten ruft das streng sequenziell
// mit einer festen Pause dazwischen auf statt parallel.
async function fetchOpenSkyFlights(token, icao24, beginSec, endSec, attempt = 1) {
  const url = `${OPENSKY_API}/flights/aircraft?icao24=${encodeURIComponent(icao24)}&begin=${beginSec}&end=${endSec}`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": USER_AGENT } });
  if (response.status === 404) return [];
  if (response.status === 429) {
    if (attempt > 5) throw new Error(`OpenSky HTTP 429 -- nach ${attempt - 1} Wiederholungen aufgegeben`);
    const retryAfterSec = Number(response.headers.get("Retry-After"));
    const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : attempt * 4000;
    await sleep(waitMs);
    return fetchOpenSkyFlights(token, icao24, beginSec, endSec, attempt + 1);
  }
  if (!response.ok) throw new Error(`OpenSky HTTP ${response.status} -- ${(await response.text()).slice(0, 200)}`);
  const data = await response.json();
  return Array.isArray(data) ? data : [];
}

// Für die Hex-Lookups (adsbdb) reicht Nebenläufigkeit -- die haben beim
// ersten Lauf nicht gedrosselt, nur OpenSkys /flights/aircraft tat das.
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Pause zwischen zwei OpenSky-/flights/aircraft-Anfragen. 1000ms ist
// bewusst konservativ gewählt (OpenSky dokumentiert keine genaue
// Obergrenze für diesen Endpoint) -- bei ~1000 Anfragen für 30 Tage
// macht das den Lauf ca. 15-20 Minuten lang, was für einen manuell
// ausgelösten, seltenen Backfill unproblematisch ist. Über
// OPENSKY_REQUEST_DELAY_MS überschreibbar, falls doch angepasst werden muss.
const REQUEST_DELAY_MS = Number(process.env.OPENSKY_REQUEST_DELAY_MS) > 0 ? Number(process.env.OPENSKY_REQUEST_DELAY_MS) : 1000;

async function main() {
  const clientId = requireEnv("OPENSKY_CLIENT_ID");
  const clientSecret = requireEnv("OPENSKY_CLIENT_SECRET");
  const importToken = requireEnv("FLYINGBULLS_IMPORT_TOKEN");

  console.log(`Flying-Bulls-Backfill: ${FLYING_BULLS_REGISTRATIONS.length} Registrierungen, ${DAYS} Tage zurück.`);

  const token = await getOpenSkyToken(clientId, clientSecret);
  console.log("OpenSky-Token geholt.");

  const errors = [];

  // Hex-Lookups (adsbdb) dürfen parallel bleiben -- haben beim ersten
  // Lauf nicht gedrosselt.
  const icao24ByReg = new Map();
  const photoByReg = new Map();
  await mapWithConcurrency(FLYING_BULLS_REGISTRATIONS, 8, async (reg) => {
    try {
      icao24ByReg.set(reg, await resolveIcao24(reg));
    } catch (error) {
      errors.push({ reg, step: "hex-lookup", error: error.message });
      console.log(`  ${reg}: Hex-Lookup fehlgeschlagen -- ${error.message}`);
    }
    photoByReg.set(reg, await resolveAircraftPhoto(reg));
  });

  const nowSec = Math.floor(Date.now() / 1000);
  // WICHTIG (Fix, nach echtem Fehlschlag): OpenSkys Doku suggeriert 30
  // Tage pro Anfrage, tatsächlich kam "You can only query across 2
  // partitions (days)" zurück -- die reale Obergrenze liegt bei ~2
  // Tagen. 1 Tag pro Fenster bleibt sicher innerhalb der Grenze, egal
  // wie die Tagesgrenzen ("Partitionen") ausgerichtet sind.
  const windowSec = 1 * 24 * 3600;
  const beginSec = nowSec - DAYS * 24 * 3600;

  const tasks = [];
  for (const reg of FLYING_BULLS_REGISTRATIONS) {
    const icao24 = icao24ByReg.get(reg);
    if (!icao24) continue;
    for (let winStart = beginSec; winStart < nowSec; winStart += windowSec) {
      tasks.push({ reg, icao24, winStart, winEnd: Math.min(winStart + windowSec, nowSec) });
    }
  }
  console.log(`${tasks.length} OpenSky-Anfragen geplant, sequenziell mit ${REQUEST_DELAY_MS}ms Pause dazwischen.`);

  const candidates = [];
  const foundByReg = new Map();
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    try {
      const flights = await fetchOpenSkyFlights(token, task.icao24, task.winStart, task.winEnd);
      for (const f of flights) {
        const takeoffAt = Number(f.firstSeen) * 1000;
        const landedAt = Number(f.lastSeen) * 1000;
        if (!Number.isFinite(takeoffAt) || !Number.isFinite(landedAt)) continue;
        candidates.push({
          reg: task.reg,
          callsign: f.callsign,
          origin: f.estDepartureAirport || null,
          destination: f.estArrivalAirport || null,
          photoUrl: photoByReg.get(task.reg) || null,
          takeoffAt, landedAt,
        });
        foundByReg.set(task.reg, (foundByReg.get(task.reg) || 0) + 1);
      }
    } catch (error) {
      errors.push({ reg: task.reg, step: "opensky-fetch", window: [task.winStart, task.winEnd], error: error.message });
    }

    if ((i + 1) % 50 === 0 || i === tasks.length - 1) {
      console.log(`  Fortschritt: ${i + 1}/${tasks.length} Anfragen, ${candidates.length} Flüge bisher, ${errors.length} Fehler.`);
    }
    if (i < tasks.length - 1) await sleep(REQUEST_DELAY_MS);
  }

  for (const [reg, count] of foundByReg) console.log(`  ${reg}: ${count} Flug(e) gefunden.`);

  console.log(`\n${candidates.length} Flüge insgesamt gefunden (${errors.length} Fehler), sende an ${RUDI_WORKER}/flyingbulls/archive/import ...`);

  const importResponse = await fetch(`${RUDI_WORKER}/flyingbulls/archive/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Import-Token": importToken },
    body: JSON.stringify({ flights: candidates }),
  });
  const importBody = await importResponse.text();
  console.log(`Import-Antwort: HTTP ${importResponse.status} -- ${importBody}`);

  if (!importResponse.ok) {
    console.error("Import fehlgeschlagen.");
    process.exit(1);
  }

  if (errors.length) {
    // Gekürzt statt vollständig -- bei vielen Fehlschlägen (z.B. erneutes
    // Rate-Limiting) sprengt die volle Liste sonst das Actions-Log.
    console.log(`\n${errors.length} Fehler (erste 20 zur Diagnose):`);
    console.log(JSON.stringify(errors.slice(0, 20), null, 2));
  }
}

main().catch((error) => {
  console.error("Backfill-Skript abgebrochen:", error);
  process.exit(1);
});
