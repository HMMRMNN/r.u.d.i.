// Klassiker-Radar: alte Flugzeuge rund um Grassau (auf Nutzerwunsch, 19.12.2026).
//
// Erkennung über den ICAO-Typcode, den adsb.lol zu jeder Maschine liefert
// (Feld "t"). Die Codes und Beschreibungen stammen aus der Flugzeug-
// datenbank hinter den adsb.lol-/tar1090-Karten (github.com/wiedehopf/
// tar1090-db, Datenbank von Mictronics), Stand 19.12.2026.
//
// Kategorien (nur für die Anzeige, gemeldet wird bei allen gleich: Start im
// Umkreis von 275 km um Grassau oder Einflug in diesen Umkreis, siehe index.js):
//  "warbird"  – Jagd-, Kampf- und Militärschulflugzeuge, historische Jets,
//               Verkehrsflugzeug-Oldtimer.
//  "oldtimer" – historische Sport- und Reiseflugzeuge, alte Hubschrauber.
export const CLASSIC_TYPES = {
  // Militärtrainer und Jagdflugzeuge
  T6: ["North American T-6 Texan / Harvard", "warbird"],
  T28: ["North American T-28 Trojan", "warbird"],
  P51: ["North American P-51 Mustang", "warbird"],
  B25: ["North American B-25 Mitchell", "warbird"],
  F86: ["North American F-86 Sabre", "warbird"],
  P38: ["Lockheed P-38 Lightning", "warbird"],
  T33: ["Lockheed T-33", "warbird"],
  P40: ["Curtiss P-40 Warhawk / Kittyhawk", "warbird"],
  P47: ["Republic P-47 Thunderbolt", "warbird"],
  P39: ["Bell P-39 Airacobra", "warbird"],
  P63: ["Bell P-63 Kingcobra", "warbird"],
  SPIT: ["Supermarine Spitfire", "warbird"],
  HURI: ["Hawker Hurricane", "warbird"],
  HUNT: ["Hawker Hunter", "warbird"],
  CORS: ["Chance Vought F4U Corsair", "warbird"],
  BCAT: ["Grumman F8F Bearcat", "warbird"],
  HCAT: ["Grumman F6F Hellcat", "warbird"],
  WCAT: ["Grumman F4F Wildcat", "warbird"],
  TBM: ["Grumman TBM Avenger", "warbird"],
  SBD: ["Douglas SBD Dauntless", "warbird"],
  B17: ["Boeing B-17 Flying Fortress", "warbird"],
  B26: ["Douglas A-26 Invader", "warbird"],
  CAT: ["Consolidated PBY Catalina", "warbird"],
  MOSQ: ["de Havilland Mosquito", "warbird"],
  LYSA: ["Westland Lysander", "warbird"],
  ZERO: ["Mitsubishi A6M Zero", "warbird"],
  ME09: ["Messerschmitt Bf 109", "warbird"],
  BF19: ["Messerschmitt Bf 109 (Nachbau)", "warbird"],
  ME62: ["Messerschmitt Me 262 (Nachbau)", "warbird"],
  FW90: ["Focke-Wulf Fw 190 (Nachbau)", "warbird"],
  YAK3: ["Jakowlew Jak-3", "warbird"],
  YAK9: ["Jakowlew Jak-9", "warbird"],
  YK11: ["Jakowlew Jak-11", "warbird"],
  PO2: ["Polikarpow Po-2", "warbird"],
  MG15: ["MiG-15", "warbird"],
  MG17: ["MiG-17", "warbird"],
  MG21: ["MiG-21", "warbird"],
  L29: ["Aero L-29 Delfin", "warbird"],
  VAMP: ["de Havilland Vampire", "warbird"],
  G91: ["Fiat G.91", "warbird"],
  G46: ["Fiat G.46", "warbird"],
  SB35: ["Saab 35 Draken", "warbird"],
  PP2: ["Pilatus P-2", "warbird"],
  PP3: ["Pilatus P-3", "warbird"],
  T34P: ["Beechcraft T-34 Mentor", "warbird"],
  O1: ["Cessna L-19 / O-1 Bird Dog", "warbird"],
  L5: ["Stinson L-5 Sentinel", "warbird"],
  // Historische Verkehrsflugzeuge
  JU52: ["Junkers Ju 52", "warbird"],
  DC3: ["Douglas DC-3 / C-47", "warbird"],
  DC3T: ["Douglas DC-3 (Turboprop)", "warbird"],
  DC4: ["Douglas DC-4", "warbird"],
  DC6: ["Douglas DC-6", "warbird"],
  DC7: ["Douglas DC-7", "warbird"],
  CONI: ["Lockheed Constellation", "warbird"],
  // Historische Sport- und Reiseflugzeuge
  ME08: ["Messerschmitt Bf 108 Taifun", "oldtimer"],
  F156: ["Fieseler Fi 156 Storch", "oldtimer"],
  FW44: ["Focke-Wulf Fw 44 Stieglitz", "oldtimer"],
  KL25: ["Klemm L 25", "oldtimer"],
  KL35: ["Klemm Kl 35", "oldtimer"],
  BU31: ["Bücker Bü 131 Jungmann", "oldtimer"],
  BU33: ["Bücker Bü 133 Jungmeister", "oldtimer"],
  BU81: ["Bücker Bü 181 Bestmann", "oldtimer"],
  ST75: ["Boeing-Stearman Kaydet", "oldtimer"],
  PT22: ["Ryan PT-22 Recruit", "oldtimer"],
  FA62: ["Fairchild PT-19 / M-62 Cornell", "oldtimer"],
  FA24: ["Fairchild F-24 Argus", "oldtimer"],
  DH60: ["de Havilland DH.60 Moth", "oldtimer"],
  DH82: ["de Havilland DH.82 Tiger Moth", "oldtimer"],
  DH89: ["de Havilland DH.89 Dragon Rapide", "oldtimer"],
  DOVE: ["de Havilland DH.104 Dove", "oldtimer"],
  DHC1: ["de Havilland Canada DHC-1 Chipmunk", "oldtimer"],
  AUS4: ["Auster AOP.4", "oldtimer"],
  AUS5: ["Auster AOP.5", "oldtimer"],
  AUS6: ["Auster AOP.6", "oldtimer"],
  WACF: ["Waco F", "oldtimer"],
  N120: ["Nord Norécrin", "oldtimer"],
  SV4: ["Stampe SV.4", "oldtimer"],
  BE17: ["Beechcraft Staggerwing", "oldtimer"],
  BE18: ["Beechcraft 18", "oldtimer"],
  RELI: ["Stinson Reliant", "oldtimer"],
  C195: ["Cessna 195", "oldtimer"],
  DO27: ["Dornier Do 27", "oldtimer"],
  DO28: ["Dornier Do 28", "oldtimer"],
  SB91: ["Saab 91 Safir", "oldtimer"],
  AN2: ["Antonow An-2", "oldtimer"],
  YK12: ["Jakowlew Jak-12", "oldtimer"],
  YK18: ["Jakowlew Jak-18", "oldtimer"],
  YK52: ["Jakowlew Jak-52", "oldtimer"],
  L39: ["Aero L-39 Albatros", "oldtimer"],
  // Alte Hubschrauber
  B47G: ["Bell 47", "oldtimer"],
  ALO2: ["Sud Alouette II", "oldtimer"],
  ALO3: ["Aérospatiale Alouette III", "oldtimer"],
  SYCA: ["Bristol Sycamore", "oldtimer"],
};

// Beobachtungsliste: einzelne Maschinen mit Quelle, gemeldet nach derselben
// Umkreis-Regel. Zuordnung über Registrierung, Hexcode oder Rufzeichen (die
// Datenbank ist nicht immer aktuell, siehe P-51 OE-EFB).
export const CLASSIC_WATCH = [
  {
    reg: "N306WW", hex: "a337a5", name: "North American T-28B Trojan „Yellow Peril“ (PA-410)",
    note: "Navy-Nr. 138306, Baujahr 1955; im Dezember 2026 mit den Flying Bulls in Formation und vor dem Hangar-7 gesehen (Foto Nutzer). Halter laut FAA: International Air Services Inc., Trustee.",
    source: "FAA-Register / tar1090-db (Hex, Baujahr), aerialvisuals.ca, eurodemobbed.org.uk",
  },
  {
    reg: "D-FUMY", hex: "3d7f70", name: "North American T-28C Trojan",
    note: "Ex US Navy 146246; seit 2012 bei „Bavarian Tailhook“ in Deutschland.",
    source: "aerialvisuals.ca (Airframe Dossier), Flightradar24",
  },
  {
    reg: "HB-RMW", hex: "4b2e32", name: "North American T-28C Trojan „Diamond Girl“",
    note: "Ex US Navy 140613; geflogen vom Schweizer T-28-Piloten Michael Weber (Name auch auf der Haube von N306WW), Wartung Aerotech Grenchen.",
    source: "warbirdregistry.org, key.aero (06.03.2023)",
  },
  {
    reg: "D-FPSI", hex: "3d72c8", name: "North American P-51D Mustang „Lucky Lady VII“",
    note: "Heimat Freiburg/Bremgarten (EDTG).",
    source: "aerialvisuals.ca, mustangsmustangs.com",
  },
  {
    reg: "D-FMBD", hex: "3d691d", name: "Messerschmitt Bf 109 G-6",
    note: "Ex D-FMBB; wieder flugfähig für die Messerschmitt-Stiftung in Manching.",
    source: "flugrevue.de, master194.com",
  },
  {
    reg: "D-IMTT", hex: "3e38f9", name: "Messerschmitt Me 262 (Nachbau)",
    note: "Flugfähiger Nachbau der Messerschmitt-Stiftung, Manching.",
    source: "Flugmuseum Messerschmitt, de.wikipedia.org",
  },
];

// Keine Klassiker, obwohl die Datenbank es behauptet (Doppelbelegung eines
// Kennzeichens): In Deutschland und der Schweiz ergibt sich der Hexcode aus
// dem Kennzeichen, nicht aus dem Flugzeug (tar1090-db: D-C/E/F/G/H/I und HB-
// zu 99,6-100 % nach fester Regel, z.B. D-EDSA..D-EDSW = 3d0e68..3d0e7e).
// Wird ein Kennzeichen neu vergeben, sendet das neue Flugzeug denselben
// Hexcode, und die Datenbank führt weiter den alten Typ. Solche Maschinen
// werden weder gemeldet noch gelistet, auch wenn adsb.lol den alten Typ liefert.
export const CLASSIC_NOT = [
  {
    reg: "D-EDSM", hex: "3d0e74",
    note: "Datenbank: Dornier Do 27. Laut Nutzer (23.12.2026) fliegt unter D-EDSM ein anderes Flugzeug; die Do 27 dieses Kennzeichens (Werknummer 279) führt die Wracks-und-Relikte-Liste als abgestellt in Manching.",
    source: "Hinweis Nutzer, spottingmode.com (Wrecks and Relics, Germany)",
  },
];
