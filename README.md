# R.U.D.I.
**R**adar, **U**pdates, **D**isplay &ndash; **I**nfotafel

Sammlung statischer HTML-Seiten (800&times;480, schwarz/wei&szlig; optimiert) f&uuml;r ein E-Ink-Display (TRMNL DIY Kit / Waveshare 7.5").

## Datenquellen & Lizenzen

- **Flugdaten** (Flugradar, Militär, Flying Bulls, Übersicht, Telegram-Meldungen): [adsb.lol](https://adsb.lol), bereitgestellt unter der [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Alle Seiten und Meldungen mit diesen Daten tragen einen entsprechenden Hinweis.
- **Flying-Bulls-Archiv** (`https://rudi.marvinradar.workers.dev/flyingbulls/archive`): eine aus den adsb.lol-Positionen abgeleitete Datenbank. Sie steht ebenfalls unter der **ODbL 1.0** und ist offen als JSON abrufbar. Ältere Einträge stammen zum Teil aus dem [OpenSky Network](https://opensky-network.org).
- **Routen und Flugzeugdaten:** [adsbdb.com](https://www.adsbdb.com).
- **Flugplätze** (Start- und Landeort der Flying Bulls und Klassiker): [OurAirports](https://ourairports.com/data/), gemeinfrei (Public Domain), Auszug in `worker/src/airfields.js`.
- **Flugzeugtypen** (Klassiker-Radar, `worker/src/classics.js`): ICAO-Typcodes und Beschreibungen aus der Flugzeugdatenbank hinter den adsb.lol-/tar1090-Karten ([tar1090-db](https://github.com/wiedehopf/tar1090-db), gepflegt von [Mictronics](https://www.mictronics.de/aircraft-database/)).
- **Flugzeugsymbole:** [tar1090](https://github.com/wiedehopf/tar1090), GPL-2.0 oder später, siehe `vendor/tar1090/`.
- **Lawinenlage und Messstationen:** Lawinenwarndienst Bayern und Lawinenwarndienst Tirol über [avalanche.report](https://avalanche.report) (EAWS).
- **Wetter:** [Open-Meteo](https://open-meteo.com), Deutscher Wetterdienst.
- **Webcams:** [terra-hd.com](https://terra-hd.com).
- **Heizölpreise** (Desktop, Seite „Heizöl“): Tagespreise für PLZ 83224 von [HeizOel24](https://www.heizoel24.de) und [esyoil](https://www.esyoil.com), über den Worker abgefragt (`/heizoel/preise`, Cache 3 h, abends ein Eintrag für den eigenen Verlauf). Tank-Messwerte liegen im Worker-KV (`/heizoel`).
