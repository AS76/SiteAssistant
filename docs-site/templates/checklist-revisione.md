# Checklist di revisione di una pagina del manuale

Da percorrere in ordine prima di pubblicare una pagina nuova o revisionata.
La struttura attesa è descritta nel [modello](./modulo.md); le regole di stile
nella [guida editoriale](./guida-editoriale.md).

## Contenuto

- [ ] Le otto sezioni del modello sono presenti e nell'ordine: scopo,
      destinatari, permessi, prerequisiti, flusso operativo, schermate,
      limitazioni e comportamenti noti, collegamenti correlati.
- [ ] Ogni affermazione è verificata sul codice di `main`: comandi, permessi,
      limiti, messaggi d'errore e stati vuoti esistono davvero.
- [ ] Le funzioni assenti sono dichiarate «non disponibili», non taciute né
      promesse.
- [ ] Le date, i giorni, gli importi e i calcoli citati sono corretti; se due
      riferimenti si contraddicono, la pagina lo segnala invece di scegliere.
- [ ] Nessun dato reale: solo cantieri e dataset dimostrativi (`FITT-*`,
      `NL-IT-01`, `NL-UK-01`).

## Struttura e stile

- [ ] Titoli stabili e significativi: gli anchor sono citati da altre pagine.
- [ ] Elenchi puntati per proprietà, numerati solo per passi in sequenza,
      tabelle solo dove servono.
- [ ] Nomi dei comandi in grassetto e identici all'interfaccia; nomi tecnici
      in apici inversi solo dove servono.
- [ ] Lunghezza nell'attesa: da mezza pagina a una pagina e mezza
      renderizzata; se la si supera, c'è un motivo dichiarato.
- [ ] Le sezioni di guida di processo, documentazione funzionale e
      riferimento non si sovrappongono: i duplicati sono sostituiti da
      collegamenti.

## Parità IT/EN

- [ ] Esiste la coppia IT+EN con lo stesso slug e la stessa struttura.
- [ ] L'inglese è una traduzione fedele: nessuna sezione extra, nessuna
      differenza di contenuto.
- [ ] I collegamenti interni dell'inglese puntano alle pagine inglesi (o alle
      pagine condivise) e non sono rimasti percorsi italiani.

## Schermate e build

- [ ] Gli screenshot usano il componente `Shot` con le dimensioni originali
      del file; le immagini sono in `public/images/2026-11/` (e `en/` per
      l'inglese) con dati sintetici.
- [ ] Nessun segnaposto: dove non c'è immagine, la pagina lo dichiara in PR.
- [ ] `npm ci` e `npm run build` passano, link check incluso, con
      `DOCS_SITE` e `DOCS_BASE` di produzione.
- [ ] La pagina è aggiunta alla sidebar solo se i criteri di pubblicabilità
      sono tutti veri.
