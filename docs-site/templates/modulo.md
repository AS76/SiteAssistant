# Modello per le pagine di modulo

File modello per ogni pagina del manuale che descrive una vista o un modulo
(`moduli/*` nella sidebar). Copia questo file, compila le sezioni nell'ordine
dato e cancella i commenti. La pagina inglese (`en/moduli/<slug>.mdx`) è la
traduzione fedele della pagina italiana: stessi titoli, stessi blocchi, stesso
ordine.

Frontmatter richiesto:

```yaml
---
title: <Nome della vista come in navigazione>
description: <Una frase: che cosa mostra la vista e a chi serve.>
---
```

Struttura minima obbligatoria, nell'ordine:

1. **Scopo del modulo.** Due o quattro righe: che cosa fa la vista e che
   problema toglie all'utente. Nessun elenco, nessun link.
2. **Destinatari.** I ruoli che usano la vista (owner, editor, verifier,
   viewer) e i ruoli che invece non la vedono.
3. **Permessi richiesti.** Accesso per modulo o permesso dedicato, con il
   collegamento a [Accessi per modulo](../src/content/docs/concetti/utenti-ruoli.md) e la
   nota su chi concede i permessi. Se il modulo è spento per impostazione
   predefinita, si dice qui.
4. **Prerequisiti.** Ciò che deve esistere prima: import fatti, impostazioni
   di cantiere, connessione. Se un prerequisito manca, la pagina dice che
   cosa succede nell'interfaccia.
5. **Flusso operativo.** Passi numerati, un'azione per passo, con i nomi dei
   comandi dell'interfaccia in grassetto. La pagina apre con una riga «A cosa
   serve: …» solo se il flusso non è autoevidente.
6. **Schermate desktop e mobile.** Quale schermata, che cosa mostra. Uno
   screenshot per vista principale, desktop e — se la vista cambia su
   telefono — mobile. Dichiarare le dimensioni originali dell'immagine.
7. **Limitazioni e comportamenti noti.** Cosa la vista non fa, i limiti
   offline, i messaggi degli stati vuoti e degli errori. Ciò che non è
   verificato resta fuori.
8. **Collegamenti correlati.** Da due a sei collegamenti: guide di processo
   (`src/content/docs/guida/`), altre viste (`src/content/docs/moduli/`), riferimento (`riferimento/`,
   `amministrazione/`). Nessun collegamento decorativo.

## Tono e forma

- Si scrive all'utente, con il «tu». Frasi brevi, un concetto per frase.
- Elenchi puntati per proprietà e valori; elenchi numerati solo per passi in
  sequenza; tabelle solo per tabelle dei permessi o colonne ripetitive.
- I nomi dei comandi e delle viste in grassetto, esattamente come compaiono
  nell'interfaccia. I nomi tecnici (`workforce_presence`) tra apici inversi
  solo alla prima occorrenza, dove serve il collegamento col codice.
- Lunghezza tipica: da una mezza pagina a una pagina e mezza renderizzata.
  Se serve di più, il modulo va spezzato o la pagina è esaustiva per un
  motivo dichiarato.
- Niente promesse: descrivere solo comportamento verificato nel codice. Se
  una funzione manca, si scrive «non disponibile».

## Distinzione da rispettare

- **Guida di processo** (`src/content/docs/guida/`): il «quando e perché», i passi che
  attraversano più viste, il contesto del giorno operativo. Non ripete le
  schermate.
- **Documentazione funzionale** (`src/content/docs/moduli/`): il «come funziona» di una vista:
  permessi, flusso, schermate, limiti. Questa pagina.
- **Riferimento** (`src/content/docs/riferimento/`, `src/content/docs/amministrazione/`): consulta e cerca:
  API, glossario, stato del prodotto, import. Nessuna narrativa, nessun
  flusso.
