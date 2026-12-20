---
title: Inventario dei trattamenti
description: I trattamenti documentati dal progetto SiteAssistant per l'installazione demo, con finalità, dati, retention e misure. Include il registro accessi alla demo.
---

> **Ambito.** Questa pagina elenca i trattamenti che il progetto SiteAssistant documenta per la propria installazione dimostrativa. **Non è** il registro dei trattamenti dell'organizzazione che installa il software: quel registro lo redige il titolare, che decide finalità, base giuridica e conservazione dei propri dati. Vedi [Privacy e responsabilità](../privacy-responsabilita/) e la [checklist di adozione](../privacy-checklist/).

## Trattamenti documentati

| Trattamento | Finalità | Dati personali | Base giuridica | Retention | Misure principali | Fonte |
| --- | --- | --- | --- | --- | --- | --- |
| Account e inviti | Creare e attivare account, autenticare le persone, assegnare lingua, cantieri, ruoli e permessi, gestire il ciclo di vita dell'accesso | Email, nome, identificativo account, hash di password e token di invito, credenziali passkey, lingua, stato account, invitante, eventuali cantiere e ruolo, esiti di invio | `controller_to_confirm`: il titolare la documenta per la propria installazione | Il link di invito è valido **72 ore**: non è il periodo di conservazione della riga. Gli inviti scaduti, non usati e non revocati sono eleggibili dopo 30 giorni (default) alla pulizia manuale. Account e accessi seguono la politica del titolare e `scripts/erasure-request.mjs` | Password e token salvati come hash; passkey; ruoli e restrizioni; revoca di inviti e sessioni | **T1** |
| Sessioni autenticate | Mantenere, verificare e revocare la sessione dopo accesso con password o passkey | Hash del token di sessione, utente, creazione/scadenza/revoca, ultimo accesso, metodo, IP troncato e user-agent | `controller_to_confirm` | Sessione assoluta massima 7 giorni e scadenza per inattività dopo 12 ore; righe scadute o revocate eleggibili dopo 30 giorni (default) alla pulizia manuale | Cookie tecnico limitato a `/api`, HttpOnly, SameSite=Lax, Secure in produzione; token casuale salvato sul server solo come hash | **T2** |
| Sicurezza, autenticazione e log applicativi | Sapere chi entra, quando e con quali fallimenti; prevenzione abusi, diagnosi, ricostruzione delle operazioni e delle modifiche | Identificativo utente o attore, data e ora, IP troncato, user-agent, esito e classe del motivo; azione, entità e valori prima/dopo in `audit_events`, inclusi gli accessi agli allegati HSE dove registrati | Per il registro accessi demo, finalità di sicurezza dichiarata dal titolare dell'installazione demo; la base giuridica effettiva resta da confermare nella valutazione del titolare | `auth_events`: default 90 giorni, minimo 30 giorni nei trigger DB, pruning manuale con esclusione delle indagini aperte; `audit_events`: default proposto 365 giorni con eventuali legal hold; nessuno scheduler nel repository | IP troncato all'ingest; nessuna password o token nei dettagli; `auth_events` protetto da vincoli append-only con sole eccezioni tecniche documentate; audit separato dagli eventi di autenticazione | **T3** |
| Contenuti operativi inseriti dai valutatori | Valutare il prodotto e registrare attività, diario, avanzamento dichiarato e verificato, deviazioni, verifiche, note e altri contenuti volontari nella configurazione demo | Testi liberi, nomi o riferimenti a esecutori e verificatori, identificativi di chi dichiara, verifica o modifica, valutazioni, percentuali, date e cronologie; possibili dati personali inseriti nei contenuti nonostante la consegna di usare dati sintetici | `controller_to_confirm` | Nessuna retention generale automatica per tutti i contenuti; il titolare definisce periodi e cancellazioni. La pseudonimizzazione di un account non elimina i record di lavoro o l'audit | Ruoli per cantiere/modulo; separazione fra dichiarazione e verifica; cronologie e audit; divieto di inserire dati reali nella configurazione demo | **T4** |
| Allegati e relative copie | Collegare file ai record, conservarli e renderli disponibili agli utenti autorizzati; gestire caricamenti anche offline | Contenuto dei file, nome file, MIME, dimensione, hash del contenuto, cantiere ed entità collegata, utente che carica, data e localizzazioni; possibili dati personali o sanitari nei file | `controller_to_confirm` | Nessun ciclo di vita generale automatico per object storage e backup; il titolare definisce e verifica retention ed eliminazione. `scripts/erasure-request.mjs` gestisce soltanto il proprio perimetro documentato | Metadati nel DB e binari nello storage S3 configurato; credenziali S3 soltanto server-side; accessi per ruolo; copie locali dei caricamenti offline da includere nella valutazione | **T5** |
| Comunicazioni di servizio | Inviare inviti, attivazione e recupero password e registrare l'esito tecnico del trasporto; non marketing | Indirizzo del destinatario, lingua, contenuto del messaggio e link monouso, hash del token/grant, tentativi, stato ed errore di invio, identificativo e fase di accettazione del servizio email | `controller_to_confirm` | Link di invito 72 ore e reset 30 minuti; conservazione delle righe secondo le rispettive regole. Retention di caselle, server SMTP/relay e log del fornitore da definire con il titolare | Nessuna password via email; token/grant come hash nel DB; dettagli di errore limitati; accettazione SMTP distinta dalla consegna; nessun invio marketing generato da queste funzioni | **T6** |

Le categorie di destinatari dipendono dalla riga: utenti autorizzati dell'installazione, amministratori, gestore del database, storage S3, servizio SMTP/relay, provider AI o di ricerca indirizzi soltanto se attivati, e destinatari delle esportazioni o comunicazioni decisi dal titolare. Il titolare completa il proprio registro con fornitori effettivi, ruoli contrattuali, localizzazioni, trasferimenti e basi giuridiche: `controller_to_confirm` è un promemoria documentale, non una base giuridica né una valutazione legale del progetto.

### Fonti tecniche della tabella

Tutte le fonti di codice in tabella e le successive affermazioni tecniche sono state ricontrollate nel checkout il **2026-12-20**. I riferimenti individuano il comportamento tecnico, non approvano finalità, basi giuridiche o retention del titolare.

| Voce | Fonte verificata |
| --- | --- |
| T1 | `server/data-map.mjs:1010–1026` (`invitations`) e `2240–2255` (`users`), `server/token-links.mjs:4`, `server/invitations.mjs:15,117–125,242–254`, `server/auth.mjs:142–156`, `server/retention.mjs:5–14,34–44`, `scripts/erasure-request.mjs`. |
| T2 | `server/auth.mjs:9–11,17,378–408,411–438` (TTL, hash, metadati e cookie) e `server/data-map.mjs:1849–1864` (`sessions`); pulizia in `server/retention.mjs:5–14,34–44`. |
| T3 | `server/auth-events.mjs:4–39`, `server/data-map.mjs:137–188` (`audit_events`, `auth_events`), migrazioni SQLite/PostgreSQL `110_auth_events_retention`, `111_auth_events_user_fk` e `112_auth_events_prune_pending`, `server/retention.mjs:5–27`, `scripts/retention-cleanup.mjs` e `scripts/retention-auth-events.mjs`. |
| T4 | `server/data-map.mjs:551–610` (`deviations`, `diary` e versioni), `1215–1264` (dichiarazioni e eventi di avanzamento), `2145–2161` (`tasks`) e le voci applicative della stessa mappa; pseudonimizzazione e conservazione dei record in `scripts/erasure-request.mjs`. |
| T5 | `server/data-map.mjs:102–134` (`attachment_locations`, `attachments`), `server/s3.mjs`, `app/storage-manifest.mjs` (copie e allegati offline), `scripts/erasure-request.mjs`. |
| T6 | `server/auth-mail.mjs:25–39,51–86`, `server/invitations.mjs:117–125,133–181`, `server/token-links.mjs:4`, `server/data-map.mjs:1010–1026,1108–1126` (inviti e grant di reset) e `server/retention.mjs:5–14`. |

## Registro accessi alla demo

### Perché esiste

Per sapere chi entra nella demo, quando e quanto spesso, e per distinguere un uso normale da un accesso abusivo, senza introdurre una piattaforma di analisi esterna. I dati restano nel database dell'applicazione e non alimentano tracker nel browser.

### Eventi registrati

- `login.success` — accesso riuscito, con password o passkey.
- `login.failure` — accesso fallito, con la **classe di motivo** (per esempio credenziali errate o blocco per troppi tentativi). La password digitata non viene mai registrata.
- `logout` — uscita esplicita.
- `session.expired` — sessione scaduta.
- `activation.used` — attivazione di un invito completata.
- `invitation.sent` — invito inviato.
- `invitation_accepted` — il servizio email ha accettato il messaggio; non è la consegna al destinatario.
- `invitation_delivery_failed` — invio rifiutato o fallito prima dell'accettazione.
- `invitation_delivery_unknown` — accettazione non verificabile; il messaggio potrebbe essere stato accettato.
- `password_reset.requested` — grant di recupero password committato; non dimostra la consegna della mail.
- `password_reset.delivery_failed` — invio di reset fallito prima dell'accettazione; il dettaglio contiene solo `{code}` e il grant esatto viene eliminato.
- `password_reset.delivery_unknown` — accettazione del reset non verificabile; il dettaglio contiene solo `{code}` e il grant resta perché il messaggio potrebbe essere stato accettato.
- `password_reset.completed` — link di reset utilizzato per cambiare la password.
- `invitation.used` — invito utilizzato.

Per ogni evento il registro conserva l'utente quando esiste, la data e l'ora, l'indirizzo IP troncato, lo user-agent (fino a 1000 caratteri) e un campo tecnico di dettaglio con il metodo di accesso o la classe di motivo. **Nessuna password, nessun token di invito e nessun segreto viene scritto nel registro.**

### Misura sull'indirizzo IP

L'indirizzo viene troncato al momento della registrazione, non conservato per intero e poi ridotto:

- **IPv4**: si conservano i primi tre blocchi, per esempio `203.0.113.0` (cioè /24).
- **IPv6**: si conserva il prefisso /48.

La troncatura è una riduzione, non un'anonimizzazione. Un hash non salato dell'indirizzo sarebbe reversibile con tentativi sullo spazio IPv4 e non renderebbe l'indirizzo non identificabile: per questo il progetto dichiara il troncamento e non usa hash.

### Retention e cancellazione

- **90 giorni** è il periodo di conservazione dichiarato per il registro (default `RETENTION_AUTH_EVENTS_DAYS`), con **minimo 30 giorni** a livello di trigger DB che non può essere aggirato; è fisso per schermo e non modificabile da un job locale.
- Il pruning è manuale e su richiesta: `retention-cleanup` rimuove gli eventi più vecchi della soglia, interrotta quando un'indagine aperta protegge l'evento. Senza `--apply` la procedura è solo un'anteprima.
- Gli eventi **non vengono cancellati** automaticamente: restano per la finestra dichiarata; dopo di essa il job li elimina, ma è manuale e non automatico nel repository — nessun scheduler.

### Significato del vincolo append-only

Il vincolo impedisce modifiche e cancellazioni ordinarie, ma non dichiara che le righe restino per sempre. Le migrazioni `110_auth_events_retention`, `111_auth_events_user_fk` e `112_auth_events_prune_pending`, in entrambi i dialetti, definiscono le uniche eccezioni esaminate:

- la foreign key `ON DELETE SET NULL` può portare `user_id` a `NULL` quando l'account è eliminato, lasciando invariati evento, esito, IP, user-agent, dettaglio e timestamp;
- la procedura di retention può eliminare righe oltre il cutoff (90 giorni di default, minimo 30), escludendo gli eventi con indagine aperta;
- l'evento `account.erasure_objects_pending`, necessario per riprendere una cancellazione oggetti fallita, non è eleggibile al pruning a nessuna età.

Fonti e data di verifica sono quelle della voce **T3**, inclusi `scripts/retention-cleanup.mjs` e `scripts/retention-auth-events.mjs`, **2026-12-20**.

### Base giuridica

La finalità dichiarata è la sicurezza del servizio e la misura dell'uso della demo. La qualificazione giuridica — per esempio l'interesse legittimo del titolare — va confermata dal titolare dell'installazione nella propria valutazione privacy: il software non attribuisce basi giuridiche automatiche e questa pagina non è consulenza legale.

### Dove sono i dati e come si consultano

Il registro è la tabella `auth_events` del database dell'applicazione (SQLite o PostgreSQL). Il report aggregato si ottiene da riga di comando, in sola lettura:

```bash
npm run stats -- --from 2026-11-01 --to 2026-11-30
```

Il report contiene il totale degli accessi riusciti, gli utenti distinti, gli accessi per giorno, l'ultimo accesso per utente e il numero di fallimenti.

### Riferimenti tecnici

- Migrazione `052_auth_activity` per SQLite e PostgreSQL: colonna `sessions.expiry_logged_at` e indice sugli eventi di login nell'`auth_events`.
- `server/auth-events.mjs`: registrazione degli eventi e troncamento dell'indirizzo IP.
- `server/stats.mjs`: report aggregato in sola lettura.
- Commit `5b2727d` (PR #49), che ha introdotto il registro.
- Card di lavoro: questa voce dell'inventario e il registro accessi con report CLI.

Il percorso con cui una persona entra nella demo è descritto in [Accesso e account](../../guida/accesso/).

### Stato e data

Revisione aggiornata il 2026-12-20. Le affermazioni tecniche richiamano le fonti di codice indicate sopra e i controlli esistenti di `tests/docs-privacy-claims.test.mjs`, non un riferimento a un commit che invecchia a ogni modifica. La copertura documentale delle categorie tecniche note non certifica che il registro legale del titolare sia completo: destinatari effettivi, basi giuridiche, trasferimenti e periodi non fissati dal codice richiedono la sua valutazione.
