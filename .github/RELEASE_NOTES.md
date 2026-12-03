Erstes veröffentlichtes Release von Traffic Lab Rhein-Main.

- Reales OSM-Autobahnnetz mit 29.469 gerichteten Segmenten und BASt-Stundenprofilen für 2025.
- Netzsimulation mit Fahrzeugbilanz, endlichem Stauraum und Rückstauübertragung über verbundene Abschnitte und Anschlussstellen.
- Lokale Orientierungskarte mit Flüssen, Wäldern, Orten und Höhenpunkten; volle Browserbreite, Tageszeitslider und einklappbare Optionen.
- Auswahl der Engstelle per Kartenklick oder Combobox, automatische Abschnittsfokussierung und maximale Vergrößerung von 12×.
- Netzaufbau, Zählstellenzuordnung, Randzuflussanpassung und minutengenaue Standardverläufe werden durch `npm run prepare` vorab erstellt. Unveränderte Eingaben verwenden vorhandene Ergebnisse.
- Individuelle Sperrszenarien bleiben interaktiv und starten auf dem vorberechneten unveränderten Verlauf.
- GitHub-Pages-Workflow mit Build-Cache; BASt-/OSM-Neuimport beim manuellen Deploy zuschaltbar.
- Sichtbarer Starthinweis beim direkten Öffnen aus dem Explorer.

Website: https://luckygeorge1975.github.io/tdc.sim.traffic.v1/

Lokal: Node 22+ installieren, `npm run prepare`, dann `npm start`; http://127.0.0.1:8000 öffnen. Python 3.11+ wird nur für einen neuen Datenimport benötigt. Roharchive und generierte Ergebnisse werden aus den versionierten Eingaben reproduziert; sie sind nicht Teil des Quellarchivs.

Validierung: 45 JavaScript-Tests und 34 Python-Tests; Browserprüfung von Karte, Tag-/Quellenwechsel und Sperrszenarien.

Die Ergebnisse sind Szenarien auf Basis vereinfachter Randzuflüsse und Abbiegeanteile, keine validierte Prognose realer Staus. Individuelles Spurwechsel- und Reißverschlussverhalten ist in diesem makroskopischen Netzmodell noch nicht enthalten.
