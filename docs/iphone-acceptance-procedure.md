# Procedura breve di collaudo su iPhone reale (F-13/F-17)

Procedura ripetibile per la verifica owner su **device fisico**. Prepara il
collaudo; non è essa stessa una prova eseguita.

## Intestazione

| Voce | Valore |
|---|---|
| Card | F-13/F-17 (`6e90b9f7-1664-4af6-934e-dedd81aad3ec`), mandato M-D14 |
| Commit atteso | `main` `99127492` o successivo (quello deployato nell'ambiente di collaudo; se l'app non lo mostra, annotare «non osservabile dall'app» e il valore comunicato da Cleo) |
| Tempo stimato | 25–35 minuti |
| Strumento | iPhone fisico, browser Safari iOS (annotare modello e versione iOS nel report) |
| Esito atteso in uscita | Tabella pass/fail/n-a per step (sez. «Chiusura») + screenshot nominati |

### Precondizioni (da chiudere prima di partire)

- **URL/ambiente da confermare con Cleo prima del collaudo.** Nel repo non
  risulta alcun URL ospitato: `README.md` dichiara che il progetto non
  promette né gestisce di default un ambiente pubblico, e le credenziali
  documentate (`http://localhost:8787`, seed locale) valgono **solo** per
  l'installazione locale — non vanno usate su un'istanza remota. Nessun
  indirizzo va inventato.
- Account **sintetico** di collaudo, fornito da Cleo per quell'ambiente,
  con uno di questi ruoli: verificatore assegnato su almeno un'attività
  sacrificabile in stato «da verificare», oppure amministratore/owner del
  cantiere sintetico (per Verify/Reject, passo d). Se l'ambiente ha un
  secondo account sintetico autore di una dichiarazione di avanzamento,
  serve anche quello per la parte progressi del passo d; altrimenti quella
  parte è **n/a dichiarato**, non un fallimento.
- Dati: solo seed sintetici, incluso almeno un'attività «da verificare»
  sacrificabile (le azioni distruttive non si provano mai su dati non
  sacrificabili) e, se disponibile, un asset per il dialogo di dismissione
  (passo c). Modulo `hse` escluso come da configurazione di default
  (serve al passo e).
- Rete: Wi-Fi o rete dati raggiungibile verso l'ambiente; annotare se si
  usa una rete privata fornita per il collaudo.

### Cosa questa procedura NON prova

- **L'emulato non sostituisce il device fisico.** Le evidenze a
  390×844/320×568 raccolte in `docs/mobile-dialog-evidence.md` (F-21,
  Chromium emulato) restano ciò che sono: lì tastiera iOS reale, pinch e
  comportamento di Safari non erano sintetizzabili. Questa procedura
  chiude solo i punti manuali aperti a valle di F-21.
- Non prova il comportamento su Android/browser diversi da Safari iOS,
  né le prestazioni, né la sincronizzazione offline (scenario E di
  `docs/s6-acceptance-validation.md`).
- Comportamenti noti e **non** da segnare come difetto se si ripresentano:
  header di `#modal` non sticky (esce dal viewport dopo lo scroll, azioni
  poi raggiungibili in fondo); il pulsante Annulla/X esplicito chiude
  scartando i dati inseriti senza conferma; il tap sul backdrop non chiude
  nessun dialogo.

### Avviso dati

**Solo dati sintetici.** Nessun dato reale di cantiere, persone o documenti
va inserito, fotografato o caricato durante il collaudo.

## Step

Per ogni riga: azione → atteso → evidenza (una riga di screenshot / esito
pass-fail-n/a). Le righe marcate «fermati e annota» vanno interrotte subito
al manifestarsi del comportamento anomalo, con screenshot prima di
proseguire.

### a. Navigazione generale e hub su Safari iOS

| # | Azione | Atteso | Evidenza |
|---|---|---|---|
| a1 | Apri l'URL in una nuova scheda Safari, accedi con l'account sintetico | Atterraggio su «Oggi» (hash vuoto → Today); nessun riquadro rotto o zoom automatico all'apertura | Screenshot home |
| a2 | Apri uno per uno i cinque hub — «Regia cantiere», «Esecuzione», «Qualità e sicurezza», «Logistica», «Documenti & Governo» — ed entra in una sezione per hub (es. Attività, Luoghi, Documenti) | Ogni sezione si apre e si legge senza scroll orizzontale; le voci raggiungibili col pollice; indietro/avanti di Safari coerenti con gli hash | Esito per hub; screenshot hub aperto |
| a3 | Da una lista, tocca una riga e poi chiudi il dettaglio | Il dettaglio si apre e si chiude senza perdere la posizione in lista | pass/fail |

### b. Tastiera iOS e auto-zoom

| # | Azione | Atteso | Evidenza |
|---|---|---|---|
| b1 | Apri «Nuova attività» (dialogo lungo `#modal`) e tocca il campo titolo, poi un campo più in basso (note/descrizione) | Al focus **nessun auto-zoom** della pagina (i campi sono ≥16px in emulato; qui si verifica su iOS reale); la tastiera non resta a coprire in modo permanente le azioni: scorrendo col dito si raggiungono «Salva»/«Annulla» | Screenshot con tastiera aperta sul campo basso |
| b2 | Ripeti il focus su un secondo form lungo: «Nuovo contributo» diario oppure creazione Luoghi (`.places-dialog`) | Stesso esito: niente zoom indesiderato, azioni raggiungibili con tastiera aperta | Esito + screenshot se diversa da b1 |

### c. Dialoghi lunghi (rimando a F-21)

Riferimento: `docs/mobile-dialog-evidence.md`. Inserire solo testo
sintetico usa-e-getta.

| # | Azione | Atteso | Evidenza |
|---|---|---|---|
| c1 | In «Nuova attività» (`#modal`), scorri il contenuto fino in fondo | Scroll interno fluido; «Salva» e «Annulla» raggiungibili e tappabili in fondo; l'header che esce dal viewport è il comportamento noto, **non** un fallimento | Screenshot fondo dialogo |
| c2 | Con testo inserito e non salvato, tocca il backdrop fuori dal dialogo | Il dialogo resta aperto (nessuna chiusura accidentale) | pass/fail |
| c3 | Con testo inserito, tocca «Annulla» esplicito in `#modal`, poi in `.places-dialog` (crea luogo) e, se disponibile un asset sintetico, in `.assets-dialog` (dismissione) | Il dialogo si chiude scartando il testo, senza conferma: comportamento noto e coerente; annotarlo, non segnarla come difetto | Esito per dialogo; n/a se asset assente |
| c4 | Solo se è collegata una tastiera fisica: Esc con dati inseriti in places/assets | Resta aperto (guardia introdotta da F-21). Senza tastiera fisica: **n/a dichiarato** | Esito o n/a |

### d. Verify/Reject adiacenti — passo distruttivo, fermati e annota

Schermate esatte (verificate nel codice): nella vista «Oggi», la card della
coda verifiche mostra **Verifica** e **Respingi** affiancati più «Apri
dettaglio» (`.verify-actions`, `app/app.mjs` `todayReviewActions`/`verifyCard`);
gli stessi due pulsanti compaiono nel dettaglio attività. Per gli
avanzamenti, la decisione non è due pulsanti ma una **select** Verifica/
Respingi nella sezione dichiarazioni del dettaglio voce di avanzamento
(`app/progress-declarations-ui.mjs`, `reconcileForm`).

Distanza da codice: i due pulsanti sono separati da `gap: 8px` con altezza
minima 44px (`app/styles.css`: `.notebook-actions` r.857/869,
`.verify-actions` r.2712–2715). Non si sovrappongono, ma 8px è una distanza
stretta per un dito: è il rischio che questo passo misura.

| # | Azione | Atteso | Evidenza |
|---|---|---|---|
| d1 | Su «Oggi», individua una card verifica di un'attività sacrificabile «da verificare» di cui sei verificatore assegnato/owner. Fai tocchi deliberati «a vuoto» nella fessura tra i due pulsanti e sul bordo esterno di ciascuno, **senza confermare nulla** | Al massimo si apre il dialogo di transizione sbagliato (annullabile); **fermati e annota** se i pulsanti si sovrappongono, se un tocco nella fessura esegue ripetutamente l'azione opposta a quella mirata, o se un pulsante risulta intoccabile | Screenshot card; esito tocchi a vuoto |
| d2 | Tocca «Verifica» | Si apre il **dialogo** di transizione (nota obbligatoria / evidenza richiesta), nessuna chiusura immediata dell'attività. Chiudi il dialogo con «Annulla» senza inviare | Screenshot dialogo aperto |
| d3 | Tocca «Respingi» | Si apre il dialogo col motivo obbligatorio («Spiega cosa deve essere rifatto…»). Chiudi con «Annulla» senza inviare | Screenshot dialogo aperto |
| d4 | **Non eseguire Reject (né Verify) reali** salvo attività sacrificabile e autorizzazione esplicita di Cleo annotata nel report | Nessuno stato modificato | Nota nel report |
| d5 | Se disponibile una dichiarazione di avanzamento «dichiarata» da un altro account sintetico: apri la voce in «Avanzamento» e apri la select decisione | La select si apre e si usa col dito; **non inviare** la riconciliazione. Se la dichiarazione non c'è: n/a dichiarato | Esito o n/a |

### e. Deep-link

Incolla l'URL completo (ambiente + hash) in una nuova scheda Safari.

| # | Azione | Atteso | Evidenza |
|---|---|---|---|
| e1 | `<URL>#tasks` (modulo abilitato) | Si apre direttamente la sezione Attività (dopo eventuale login, senza passare dalla home) | Screenshot sezione |
| e2 | `<URL>#places` | Si apre la sezione Luoghi | Esito |
| e3 | `<URL>#hse` (modulo escluso di default) | **Avviso esplicito di esclusione, nessun dato** del modulo. **Fermati e annota** se compaiono dati HSE: non navigare oltre, screenshot immediato | Screenshot avviso |
| e4 | Se disponibile un account sintetico con ruolo-limited viewer: `<URL>#certifications` | Pagina di autorizzazione negata, nessun dato. Altrimenti n/a dichiarato (non inventare ruoli) | Screenshot o n/a |

### f. Regressioni iOS note

| # | Azione | Atteso | Evidenza |
|---|---|---|---|
| f1 | Ruota in orizzontale restando su «Oggi», poi in un dialogo aperto | Layout si adatta senza azioni perse né testi tagliati in modo da rendere azioni intoccabili | Screenshot orizzontale |
| f2 | Metti Safari in background / blocca il telefono ~30s con un dialogo aperto, poi torna | Sessione e stato coerenti al ritorno; se il dialogo si chiude, annotare il comportamento osservato (non blocca il collaudo se nessun dato reale è coinvolto) | Esito |
| f3 | Pinch-zoom con due dita sulla home | Lo zoom non è bloccato in modo patologico: la pagina si zooma o resta leggibile, e dopo il pinch la navigazione resta usabile | Esito |
| f4 | Se il ruolo lo consente (owner/editor/demo) e ci sono target odierni: azione foto da «Oggi» → scegli il target sintetico | Si apre il selettore con la **fotocamera** (input `capture=environment`); annulla il selettore **senza inviare**. Alternativa: dropzone foto del diario. Se mancano ruolo/target: n/a dichiarato | Screenshot selettore, o n/a motivato |

## Finding noto da osservare (non corretto in questa procedura)

- **Gap Verify/Reject di 8px** (`app/styles.css:857`, `app/styles.css:2712`):
  pulsanti affiancati con `min-height: 44px`, nessun overlap nel codice, e
  ogni tocco apre prima il dialogo con nota obbligatoria
  (`app/domain.mjs` `transitionRequirements` → `app/app.mjs`
  `showTransition`), quindi un tocco errato non è irreversibile. Resta un
  rischio di tocco accidentale da misurare in d1: se sul device i tocchi
  nella fessura aprono sistematicamente il dialogo opposto, va aperto un
  finding separato con gli screenshot di questo collaudo. Nessuna modifica
  a `app/*` in questa slice.

## Chiusura: come riportare l'esito

Inviare a Cleo, per la card F-13/F-17 (la card **non** si chiude da questa
procedura: resta in attesa dell'evidenza owner):

1. Tabella esiti per riga (a1…f4): **pass / fail / n/a** + una riga di nota.
2. Screenshot nominati `iphone-procedure-<step>-<descrizione>.png`
   (es. `iphone-procedure-b1-tastiera.png`), solo dati sintetici.
3. Contesto osservato: modello iPhone, versione iOS, ambiente/commit
   comunicato, data/ora, durata effettiva.
4. Per ogni fail: difetto riproducibile in **≤5 passi**, screenshot, e
   «se fallisce: fermati e annota» già applicato dove richiesto.
5. Precondizioni non soddisfatte (account/dati mancanti) dichiarate come
   n/a motivati, distinta dai fail.

La procedura è ripetibile così com'è a ogni nuovo commit di collaudo.
