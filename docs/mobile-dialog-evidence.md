# F-21 — Dialoghi lunghi su mobile: evidenze emulato (390×844, 320×568)

Raccolta evidenze in emulazione Chromium (`tests/browser-mobile-zoom.cjs`,
sezione `checkLongDialogs`, contesti separati `isMobile`/`hasTouch`).
**Nessuna prova su device fisico**: tastiera iOS reale, pinch e comportamento
con tastiera di sistema non sono sintetizzabili in questo harness (già annotato
nel codice: verifica del page-scale via CDP, device fisico rimandato alla card
F-13). Dati: solo seed sintetici esistenti (`server/seed.mjs`, ambiente test).

## Risultati per dialogo × viewport

Metriche lette in pagina allo stato aperto; «dopo scroll» = tutti gli
scroller del dialogo portati in fondo (`scrollTop = scrollHeight`).

| Dialogo | Viewport | Overflow orizz. (scrollW/clientW) | Altezza contenuto/dialogo | Campi ≥16px | Azioni dopo scroll in fondo | Header dopo scroll |
|---|---|---|---|---|---|---|
| `#modal` task-form (nuovo) | 390×844 | pass 356/356 | 1374/774 (scroll interno del dialog) | pass, min 16px (11 campi) | pass: submit e annulla nel viewport (y 716–761) | **no**: header statico, esce dal viewport (y = −593) |
| `#modal` task-form (nuovo) | 320×568 | pass 286/286 | 1392/498 | pass, min 16px (11) | pass (y 441–485) | **no** (y −887) |
| `.hse-inspection-modal` passo 0 | 390×844 | pass 388/388 | 842/842 (fullscreen) | pass, min 16px (5) | pass: footer sempre visibile (submit y 791–835), X header visibile | **sì**: header fuori dall'area di scroll (grid), y 11–55 |
| `.hse-inspection-modal` passo 1 | 390×844 | pass 388/388 | 842/842 | n/a (0 campi testo visibili allo step controlli) | pass (footer fisso) | sì |
| `.hse-inspection-modal` passi 0–1 | 320×568 | pass 318/318 | 566/566 | passo 0: pass min 16px (5) | pass (submit y 515–559) | sì |
| `.places-dialog` create | 390×844 | pass 356/356 | 446/446 (nessuno scroll serve) | pass, min 16px (3) | pass (y 388–433) | sì (contenuto intero visibile) |
| `.places-dialog` create | 320×568 | pass 286/286 | 446/446 | pass, min 16px (3) | pass (y 388–433) | sì |
| `.assets-dialog` decommission | 390×844 | pass 356/356 | 330/330 (nessuno scroll serve) | pass, min 16px (1) | pass (y 273–317) | sì |
| `.assets-dialog` decommission | 320×568 | pass 286/286 | 330/330 | pass, min 16px (1) | pass (y 273–317) | sì |

Note di raggiungibilità:

- **Task edit**: nel client non esiste un form di modifica task separato
  (`showTaskForm` in `app/app.mjs` è l'unico `#task-form`, apertura da
  `new-task`). Esercitato il form nuovo; la marcatura «edita» del brief non
  ha un dialogo distinto da esercitare.
- **HSE**: il modulo `hse` è escluso di default
  (`server/module-access.mjs`, `excludedModules`), come in
  `tests/browser-hse.cjs` l'harness solleva l'esclusione solo nel proprio
  processo per raggiungere il dialogo; lo stato spedito non cambia.
- **Assets**: il dialogo è raggiunto creando luoghi/asset sintetici tramite
  le API reali dalla pagina autenticata (stesso scorciatoio di
  `tests/browser-assets.cjs`), poi aprendo l'azione «decommission» del primo
  asset. Nessun dato forzato nel DOM.
- **Places**: dialogo create aperto dal pulsante reale
  `[data-place-action=create]` alla vista `#places`.

## Chiusura accidentale (Esc / backdrop)

Comportamento **prima** del fix, misurato con dati inseriti e non salvati:

| Dialogo | Esc con dati sporchi | Esc pulito | Tap backdrop | Pulsante Annulla/X esplicito |
|---|---|---|---|---|
| `#modal` task-form | bloccato, resta aperto (guardia `cancel` in `app/app.mjs`) | chiude | non chiude (nessun handler backdrop) | chiude (scarto esplicito, senza conferma) |
| `.hse-inspection-modal` | bloccato (risultati check = stato sporco; guardia anche in salvataggio) | — | n/a: fullscreen, nessuno spazio backdrop | X header chiude anche con dati (scarto esplicito) |
| `.places-dialog` | **chiudeva perdendo i dati** (guardia solo durante il salvataggio) | chiudeva | non chiudeva | chiude (scarto esplicito) |
| `.assets-dialog` | **chiudeva perdendo i dati** (guardia solo durante il salvataggio) | chiudeva | non chiudeva | chiude (scarto esplicito) |

Dopo il fix (vedi sotto) Esc con dati sporchi è bloccato anche in
places/assets; l'esito è asserito nel test browser per tutti i dialoghi.
Il tap sul backdrop non chiude in nessun dialogo: comportamento sicuro
rispetto alla perdita accidentale, registrato come caratterizzazione.
Nessun dialogo chiede conferma allo scarto esplicito via Annulla/X: è una
scelta esistente e coerente (azione esplicita dell'utente), non un difetto
di questo incremento.

## Difetto concreto e fix applicato (piccolo)

**Difetto**: in `.places-dialog` e `.assets-dialog` il tasto Esc chiudeva il
dialogo anche con dati inseriti non salvati, perdendo il lavoro senza
alcun avviso — incoerente con la guardia già presente e testata per
`#modal` (`app/app.mjs`, handler `cancel` su `initialFormState`).

**Fix**: stessa guardia, snapshot dello stato iniziale del form alla
apertura (dopo i montaggi dei selettori) e `preventDefault()` su `cancel`
se lo stato è cambiato; il pulsante Annulla esplicito continua a chiudere.

- `app/places-ui.mjs` (`editDialog`)
- `app/assets-ui.mjs` (`openAction`)
- Bump service worker `siteassistant-v15-157` → `v15-158` (`app/sw.js`,
  doc IT/EN `docs-site/.../riferimento/versione.md`, test di pinning).

Nessun difetto di raggiungibilità delle azioni: a entrambi i viewport,
dopo lo scroll fino in fondo, submit e annulla sono raggiungibili e
visibili in tutti i dialoghi esercitati; nessun clipping orizzontale;
font dei campi ≥16px ovunque ci siano campi visibili.

## Comportamento header (registrato, nessuna modifica)

- `#modal` generico: l'intero dialog scorrevole contiene anche
  `.modal-header` (static, non sticky): scorrendo a fondo l'header — e
  quindi la X di chiusura in alto — esce dal viewport. Le azioni primarie
  restano raggiungibili in fondo, quindi non è un difetto di usabilità
  bloccante misurato.
- HSE inspection: header e footer sono righe fuori dall'area di scroll
  (`.hse-form-scroll` interna): restano sempre visibili.

**Proposta di redesign (solo descrizione, non applicata)**: allineare
`#modal` generico al pattern HSE — header sticky in cima all'area di scroll
o layout a griglia con footer azioni fisso — se un futuro incremento lo
riterrà utile. Non serve per correggere un difetto dimostrato: in assenza
di azioni irraggiungibili o perdita di dati residua, il redesign resta
opzionale.

## Difetti dell'harness scoperti e corretti (solo test)

1. L'harness non raggiungeva il login: senza `publicUrl` HTTPS il guard
   same-origin rifiuta ogni login da browser (403 `FORBIDDEN`). Bootstrap
   riscritto sul pattern già usato da `tests/browser-assets.cjs`
   (proxy `/api/*` dietro origine HTTPS sintetica, file statici da disco,
   service worker bloccato).
2. L'asserzione storica «tabella task scrollabile orizzontalmente» non
   vale più a ≤800px: le tabelle diventano card per disegno
   (`app/styles.css`, media `max-width:800px`, overflow visible).
   Misurato: scrollWidth = clientWidth a 320 e 390 — il check ora
   accetta la modalità card senza overflow e registra le metriche.

## Limiti dell'emulato

- Nessuna tastiera iOS/Android reale: il focus con tastiera aperta riduce
  il viewport in modi non riproducibili qui (l'harness esistente riduce
  l'altezza a 330px come approssimazione verticale).
- Pinch-zoom non sintetizzabile in modo affidabile via CDP (annotato nel
  codice); i dialoghi sono verificati a scala 1.
- `100dvh` e safe-area sono quelli di Chromium emulato, non di Safari iOS.
- La prova su device fisico resta la card F-13, separata.

## Raccomandazione

**Fix piccolo applicato** (guardia Esc in places/assets + bump SW);
nessun redesign necessario in base alle evidenze. La proposta di header
sticky/footer fisso per `#modal` resta una descrizione per un eventuale
incremento futuro.
