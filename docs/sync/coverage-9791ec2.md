# Copertura del manuale: commit dopo 988d296 fino a 9791ec2

Pin: origin/main 9791ec2 (2026-12-09). Misura: `git log --no-merges 988d296..9791ec2`.
Il valore `code_commit` di `docs-site/reviewed.json` è il commit di codice più recente di questo elenco.

| Commit | Data | Oggetto | Tipo | Dove è riflesso nel manuale | Esito |
|---|---|---|---|---|---|
| 9791ec2 | 2026-12-09 | feat(seed): conserva le righe create da una persona quando il reset Northline rimuove i fixture (#254) | codice, comportamento visibile in demo | `guida/dati-dimostrativi` IT/EN: frase dopo il paragrafo sul reset in due passi | coperto |
| e5651e5 | 2026-12-09 | fix(seed): legge una chiave del registro legacy nella forma canonica (dentro #254) | codice interno | nessun passo utente; la garanzia visibile è quella di 9791ec2 | nessuna riga propria: il comportamento è già descritto |
| 672c0f3 | 2026-12-09 | test(seed): fallisce se una riga allegato non ha oggetto dichiarato (#252) | test | nessuno | nessun passo utente |
| 6abe52b | 2026-12-09 | docs: il reset notturno avviene in due passi (#250, tag v0.1.0-beta) | documentazione operatore e release | `guida/dati-dimostrativi` IT/EN: paragrafo sui due passi, rimando a `docs/demo-seed-reconciliation.md`; `riferimento/versione` IT/EN: release pubblicata e commit | coperto |
| fb3d32b | 2026-12-09 | feat(seed): allegati demo materializzati (#249) | codice, visibile in demo | `guida/dati-dimostrativi` IT/EN: frase sugli allegati di esempio | coperto |
| 3d3b8fd | 2026-12-09 | fix: redirect delle rotte /privacy/ e /cookie-policy/ con slash finale (#248) | routing | nessun URL con slash finale nel manuale | nessun passo utente |
| 42c7cac | 2026-12-08 | fix(ui): etichetta cliente e stato vuoto presenze (#241) | interfaccia | `moduli/comunicazione-cliente`: etichetta «Comunicazione cliente», già corretta; lo stato vuoto non è descritto e non serve | coperto |
| 635d67d | 2026-12-08 | fix(seed): registra le righe Northline già esistenti (#240) | seed interno | nessun passo utente | nessun passo utente |
| bc675ba | 2026-12-08 | docs: storage S3 compatibile (#239) | documentazione sviluppatore | `docs/architecture.md` | fuori dal manuale utente |
| 501d15f | 2026-12-08 | revisione qualitativa (#238) | documentazione | già nel manuale | coperto |
| 3034a08 | 2026-12-08 | sync del giorno di riferimento (#234) | documentazione | già nel manuale | coperto |
| f42f182, cd5e466, d94714a, 78d9b2b, 0efacee | 2026-12-08 | assistente disattivato, figura diario, versione, data della revisione privacy | documentazione | già nel manuale | coperto |

## Buchi dichiarati
- Nessuno su questo intervallo, dopo le righe di cui sopra.
- Da verificare prima della chiusura: se la frase su «righe create da una persona» debba restare in manuale o solo in `docs/demo-seed-reconciliation.md` (decisione del titolare del progetto).
- Il 180 giorni del registro accessi in `amministrazione/inventario-trattamenti` non è verificato nel codice: segnalato, non modificato in questa tabella.
