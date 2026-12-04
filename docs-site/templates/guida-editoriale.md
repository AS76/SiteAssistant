# Guida editoriale del manuale

Regole brevi per scrivere e revisionare le pagine del manuale SiteAssistant
(`docs-site/`). Valgono per italiano e inglese; le pagine inglesi sono
traduzione fedele delle italiane, non riscritture. Il modello di struttura per
le pagine di modulo è in [modulo.md](./modulo.md).

## Tono e registro

- Diretto, concreto, al presente. Si scrive all'utente con il «tu» / "you".
- Niente marketing, niente aggettivi di qualidade, niente frasi fiduciose
  sulle funzioni future. Una funzione mancante si dichiara «non disponibile».
- I titoli dei comandi riproducono l'etichetta dell'interfaccia, con le
  maiuscole/minuscole dell'app.
- Ogni paragrafo ha un lavoro: spiegare, dare un passo, dichiarare un limite.
  Il superfluo si taglia, non il contesto.

## Lunghezza e forma

- Pagina di modulo: da mezza pagina a una pagina e mezza renderizzata.
- Elenchi puntati per proprietà; elenchi numerati solo per passi in sequenza.
- Tabelle solo per permessi o colonne ripetitive.
- Un solo livello di sottosezione dove possibile; titoli stabili, perché gli
  anchor vengono citati da altre pagine: cambiarli rompe i collegamenti.

## Screenshot

- Dati sintetici soltanto: screenshot dell'ambiente dimostrativo (cantieri
  `FITT-*`, `NL-IT-01`, `NL-UK-01`), mai dati reali, mai nomi di persone o
  imprese reali.
- Le immagini vivono in `public/images/2026-11/` e per l'inglese in
  `public/images/2026-11/en/`; il componente `Shot` controlla che le
  dimensioni dichiarate coincidano con quelle del file.
- Uno screenshot mostra una vista intera, con didascalia che dice che cosa
  guardare. Nessun ritaglio ambiguo, nessun mockup disegnato a mano.
- Se uno screenshot non è disponibile, la pagina esce senza immagine e lo
  dichiara nella PR; mai un'immagine segnaposto.

## Criteri di pubblicabilità di una pagina

Una pagina entra nella sidebar solo quando:

1. le otto sezioni del modello sono complete, senza segnaposto;
2. esiste la coppia IT+EN con struttura identica;
3. ogni affermazione è verificata sul codice di `main`;
4. `npm run build` passa, link check incluso.

Finché non sono veri tutti e quattro, la pagina resta skeleton fuori dalla
navigazione.

## Guida di processo, documentazione funzionale, riferimento

Tre oggetti diversi, tre cartelle, nessuna sovrapposizione:

| Tipo | Cartella | Risponde a | Contiene |
| :-- | :-- | :-- | :-- |
| Guida di processo | `guida/` | Quando e perché | Percorsi che attraversano più viste, contesto del giorno operativo, guida mobile |
| Documentazione funzionale | `moduli/` | Come funziona una vista | Scopo, destinatari, permessi, prerequisiti, flusso, schermate, limiti |
| Riferimento | `riferimento/`, `amministrazione/` | Dati esatti da consultare | API, glossario, stato del prodotto, import, privacy |

Una sezione appartiene a un solo posto: se un passo di flusso ripete la
descrizione di una vista, si rimanda con un collegamento invece di duplicare.

## Checklist di revisione

La lista di controllo per chi revisiona è in
[checklist-revisione.md](./checklist-revisione.md).
