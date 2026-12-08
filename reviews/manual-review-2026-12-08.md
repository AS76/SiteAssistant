# Revisione qualitativa del manuale — 2026-12-08

Fonte di verità: l'app distribuita (nav da `app/domain.mjs` NAV_GROUPS + etichette `app/i18n.mjs`, stati/permessi dai sorgenti `app/` e `server/`). 51 pagine per lingua; parità IT/EN verificata sugli heading (tutte ok).

| Pagina | Voce di menu reale | Scopo dichiarato (titolo) | Verdetto | Note | Parità IT/EN |
|---|---|---|---|---|---|
| `amministrazione/condizioni-demo` | — (non vista app) | Condizioni d'uso della demo | ok |  | ok |
| `amministrazione/configurare-cantiere` | — (non vista app) | Configurare un cantiere | ok |  | ok |
| `amministrazione/import-pianificazione` | — (non vista app) | Importare un export di pianificazione | ok |  | ok |
| `amministrazione/inventario-trattamenti` | — (non vista app) | Inventario dei trattamenti | ok |  | ok |
| `amministrazione/privacy-checklist` | — (non vista app) | Checklist privacy per la messa in esercizio | ok |  | ok |
| `amministrazione/privacy-demo-diritti` | — (non vista app) | Esercizio dei diritti — demo SiteAssistant | ok |  | ok |
| `amministrazione/privacy-demo-informativa` | — (non vista app) | Informativa privacy della demo (artt. 13 e 14 GDPR) | ok |  | ok |
| `amministrazione/privacy-italia-ue` | — (non vista app) | Protezione dei dati in Italia e nell'Unione europea | ok |  | ok |
| `amministrazione/privacy-responsabilita` | — (non vista app) | Privacy e responsabilità di installazione | ok |  | ok |
| `amministrazione/privacy-uk` | — (non vista app) | Protezione dei dati nel Regno Unito | ok |  | ok |
| `concetti/cantiere` | — (non vista app) | Cantiere e giorno operativo | ok |  | ok |
| `concetti/offline` | — (non vista app) | Funzionamento offline e limiti | ok |  | ok |
| `concetti/utenti-ruoli` | — (non vista app) | Utenti e ruoli | da correggere — corretto in questa PR | etichetta menu | ok |
| `guida/accesso` | — (non vista app) | Accesso e account | ok |  | ok |
| `guida/assistente-ai` | — (non vista app) | Assistente dati | ok |  | ok |
| `guida/dati-dimostrativi` | — (non vista app) | Dati dimostrativi | ok |  | ok |
| `guida/funzioni-comuni` | — (non vista app) | Funzioni comuni | ok |  | ok |
| `guida/impostazioni` | — (non vista app) | Impostazioni | ok |  | ok |
| `guida/mobile` | — (non vista app) | Guida rapida mobile | ok |  | ok |
| `guida/percorso-pianificazione` | — (non vista app) | Percorso guidato: dalla pianificazione ai consuntivi | ok |  | ok |
| `index` | — (non vista app) | Benvenuto | ok |  | ok |
| `moduli/anagrafica` | Anagrafica (registry) | Anagrafica | ok |  | ok |
| `moduli/aree` | Aree (areas) | Aree | ok |  | ok |
| `moduli/asset` | Asset (assets) | Asset | ok |  | ok |
| `moduli/attivita` | Attività (tasks) | Attività e verifiche | ok |  | ok |
| `moduli/attrezzature` | Attrezzature (tools) | Attrezzature | ok |  | ok |
| `moduli/avanzamento` | Avanzamento (progress) | Avanzamento di cantiere | ok |  | ok |
| `moduli/cantieri` | Cantieri (sites) | Cantieri | ok |  | ok |
| `moduli/comunicazione-cliente` | Comunicazione cliente (client_messages) | Comunicazione cliente | ok |  | ok |
| `moduli/corrispondenze` | Corrispondenza (correspondence) | Corrispondenza | ok |  | ok |
| `moduli/deviazioni` | Deviazioni (deviations) | Deviazioni | ok |  | ok |
| `moduli/diario` | Diario (diary) | Diario di cantiere | da correggere — corretto in questa PR | data assoluta nella didascalia | ok |
| `moduli/documenti` | Documenti (documents) | Registro documenti | ok |  | ok |
| `moduli/fascicolo-consegna` | Fascicolo di consegna (handover) | Fascicolo di consegna | ok |  | ok |
| `moduli/hse` | HSE (hse) | HSE | ok |  | ok |
| `moduli/idoneita` | Idoneità (certifications) | Idoneità | ok |  | ok |
| `moduli/impatti-economici` | Impatti economici (impacts) | Impatti economici | ok |  | ok |
| `moduli/logistica` | Logistica (logistics) | Logistica | ok |  | ok |
| `moduli/luoghi` | Luoghi (places) | Luoghi | ok |  | ok |
| `moduli/panoramica` | Panoramica (overview) | Panoramica | ok |  | ok |
| `moduli/prenotazioni-ore` | Prenotazioni ore (bookings) | Prenotazioni ore | ok |  | ok |
| `moduli/presenze` | Presenze in cantiere (workforce_presence) | Presenze in cantiere | ok |  | ok |
| `moduli/qualita` | Non conformità (NCR) + Richieste di ispezione (WIR) (quality, wirs) | Registri qualità: NCR e WIR | da correggere — corretto in questa PR | etichetta menu, stati reali in backtick (IT); nota: la voce app resta "Non conformità (NCR)" anche se la pagina copre NCR e WIR (separata "Richieste di ispezione (WIR)") — possibile card per rinominare la voce app | ok |
| `moduli/reporting` | Stato importazioni (reporting) | Stato importazioni | ok |  | ok |
| `moduli/wbs` | Struttura progetto (wbs) | Struttura progetto (WBS) | ok |  | ok |
| `riferimento/api` | — (non vista app) | API REST | da correggere — corretto in questa PR | numero di migrazione assoluto → "ultima migrazione applicata" | ok |
| `riferimento/glossario` | — (non vista app) | Glossario | ok |  | ok |
| `riferimento/novita` | — (non vista app) | Novità | da correggere — corretto in questa PR | etichetta menu, token `issued` (IT) | ok |
| `riferimento/stato-prodotto` | — (non vista app) | Stato del prodotto | da correggere — corretto in questa PR | etichetta menu | ok |
| `riferimento/versione` | — (non vista app) | Versione della demo | ok |  | ok |
| `supporto` | — (non vista app) | Supporto | ok |  | ok |

## Errori cercati e trovati

1. Etichetta di menu errata: le pagine dicevano «Qualità»/«Quality», l'app mostra «Non conformità (NCR)»/«Nonconformances (NCR)» → corretto in qualita, utenti-ruoli, stato-prodotto, novita (IT/EN) e la sidebar del manuale ora è «Registri qualità».
2. Stati inventati in italiano dentro backtick nella pagina NCR/WIR IT (`bozza`, `emesso`, …) al posto dei valori API reali (`draft`, `issued`, …) → corretti; stessa cosa nel changelog (`emesso`→`issued`).
3. Numero assoluto di migrazione in api.md («migrazione 065») → «l'ultima migrazione applicata».
4. Data assoluta che invecchia nella didascalia dello screenshot del Diario → «il giorno operativo scelto».
5. Promesse di feature future al presente: nessuna trovata nelle pagine operative (i «sarà» trovati sono clausole legali/condizioni d'uso, non feature).
6. Passi/permessi/stati: campionati moduli vs `app/domain.mjs`, `server/quality.mjs`, `server/wir.mjs` — stati, transizioni, ruoli e codici 409 corrispondono; nessun passo inesistente trovato.
