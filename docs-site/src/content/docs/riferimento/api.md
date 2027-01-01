---
title: API REST
description: Riferimento degli endpoint per chi integra o amministra SiteAssistant.
---

:::tip[Questa pagina è per chi integra]
Se usi soltanto la webapp, non ti serve: questa è la documentazione tecnica dell'interfaccia HTTP che l'applicazione usa "dietro le quinte", utile per chi integra SiteAssistant o per chi lo amministra dal server.
:::

L'API è un servizio HTTP che il frontend chiama direttamente. Non esistono token API: l'autenticazione usa il cookie di sessione `sa_session`, ottenuto dal login e inviato automaticamente dal browser.

**Cosa copre questa pagina.** Verifica del 2026-12-22 contro le rotte correnti di `server/http.mjs`. La pagina documenta le famiglie di endpoint per autenticazione e account, passkey, cantieri e accessi per modulo, luoghi, asset, attività, diario, WBS e presenze (baseline e freeze dello schedule, riepilogo ore, riconciliazione workforce), collegamento membro–dipendente, registro documenti, avanzamento, deviazioni, comunicazioni al cliente, corrispondenze, NCR e WIR, punti ITP, elenco pendenze (punch list), impegni settimanali e PPC, esportazione del fascicolo di consegna, consuntivazione ore, impatti economici, acquisti e logistica, attrezzature (con riconciliazione), abilitazioni e formazione, HSE, registro di audit, eccezioni, panoramica e assistente, stato importazioni, import di pianificazione, allegati, limiti di richiesta ed errori.

**Cosa non copre questa pagina.** Il conteggio è fatto sui pattern di percorso distinti presenti nel dispatcher di `server/http.mjs` (condizioni su `path` e `method`, parametri normalizzati in `{id}`, varianti di query che cambiano la risposta contate come pattern a sé stanti); un pattern è considerato documentato se dichiarato in questa pagina, in tabella, nel testo o con un prefisso di rotte dichiarato. Verifica del 2026-12-22: su 315 pattern, 194 sono documentati in questa pagina e 121 no. I 121 si distribuiscono in:

- Anagrafica di persone e imprese, 10 collezioni sotto `/api/sites/{id}/` (people, companies, teams, affiliations, company-roles, team-memberships, account-links, authority-roles, authority-delegations, authority-snapshots): 42
- Riconciliazione per attività, deviazioni e ispezioni HSE (workforce e attrezzature sono documentate): 20
- Consegne (dossiers, attestazioni, rilasci, collegamenti di esecuzione): 17
- Rotte di supporto (utilizzo assistente, alias `/api/audit`, preferenze account, riautenticazione, certificazioni in scadenza, ultimo import deviazioni, `close-stuck` dei messaggi al cliente, export delle evidenze, revisione workforce): 9
- Sottorotte di dettaglio attività e deviazioni (acceptance, owner, attribution, eventi, letture `?include=`): 6
- Ruoli di cantiere e override: 4
- Findings HSE: 4
- Catalogo delle template di ispezione HSE: 4
- Catalogo KPI: 3
- Collegamenti WBS–luoghi: 3
- Sottorotte ispezioni HSE (status, history, evidence): 3
- Viste: 2
- Sessioni attive: 2
- Ricerca indirizzi: 1
- Giurisdizioni: 1

## Autenticazione e account

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/health` | nessuno | Stato del servizio |
| GET | `/api/notice-status` | nessuno | `Cache-Control: no-store`; `{ "privacy": bool, "cookie": bool, "contact": string \| null }`: l'informativa privacy e cookie sono pubblicabili; `contact` è il contatto del titolare, solo se pubblicabile |
| GET | `/api/privacy/notice` | autenticato | `Cache-Control: no-store`; `{ version, changeClass, summary, requiresAck, acknowledged }`, e per `new_consent` anche `consent: { version, purpose, summary, state, valid }` (`state`: `pending`, `granted`, `withdrawn`); `?lang=it\|en` localizza il riassunto; raggiungibile anche con nuova presa visione o consenso in sospeso |
| POST | `/api/privacy/notice/ack` | autenticato | `{ version, acknowledge: true }` (accettati anche `noticeVersion`/`notice_version` e `acknowledged`); richiede la versione esatta corrente e un booleano esplicito; registra riga e evento in modo atomico e idempotente, non modifica ruoli, cantieri o dati; per `new_consent` risponde `409 PRIVACY_CONSENT_REQUIRED` |
| POST | `/api/privacy/consent` | autenticato | `{ version, purpose, grant: true }` oppure `{ version, purpose, withdraw: true }`; versione e finalità esatte correnti e un solo booleano esplicito; registra atomicamente una riga in `privacy_consent_events` e un evento di autenticazione limitato, è idempotente e non modifica ruoli, cantieri o dati |
| POST | `/api/auth/login` | nessuno | `{ email, password }`; imposta il cookie |
| GET | `/api/auth/me` | autenticato | Utente, ruoli per cantiere e `modules`, gli accessi effettivi del richiedente per cantiere |
| POST | `/api/auth/logout` | autenticato | Revoca la sessione |
| POST | `/api/auth/request` | nessuno | Disabilitato nel codice: risponde sempre `403 ACCESS_REQUESTS_CLOSED` prima del corpo, del database o dell'invio email; `ACCESS_REQUESTS_OPEN` è un flag legacy inerte e non lo riapre |
| GET/POST | `/api/auth/request/decide` | nessuno | Disabilitato nel codice: risponde sempre `403 ACCESS_REQUESTS_CLOSED` prima del database o del consumo di token; `ACCESS_REQUESTS_OPEN` è un flag legacy inerte e non lo riapre |
| POST | `/api/auth/password` | autenticato | Cambio password |
| POST | `/api/auth/forgot` | nessuno | Reset password `{ email }`; i nuovi link email sono `/api/auth/reset#token=…` |
| GET/POST | `/api/auth/reset` | token di reset | GET mostra il handoff del fragment senza token nel HTML; POST consuma il token una sola volta. `?token=` legacy resta accettato solo entro il TTL originale |
| POST | `/api/admin/invitations` | `invitations.manage` | `{ email, locale?, cantiere_id?, role? }` → `201` con metadati dell’invito e stato di invio |
| GET | `/attiva` | link email `/attiva#token=…` | Shell senza dati né token per il handoff del fragment; `?token=` legacy resta accettato solo entro il TTL originale |
| POST | `/api/auth/activate/context` | token di invito | `{ token }` nel body JSON; restituisce locale verificato e modulo legato alla versione dell’informativa, senza email né token |
| POST | `/api/auth/activate` | token di invito | `{ token, password }` → `200` con `{ user }` e cookie di sessione |
| POST | `/api/admin/invitations/{id}/revoke` | `invitations.manage` | Revoca un invito in attesa. Restituisce `200` con `id` e `revoked_at`, oppure `404` |

`POST /api/auth/login` conta solo gli accessi con password falliti per la stessa email e lo stesso indirizzo di rete, in una finestra mobile di **15 minuti**. Un accesso con password riuscito azzera il conteggio. Dopo **10 fallimenti** nella finestra, la richiesta successiva riceve `429 RATE_LIMITED`. Il tempo restante prima di riprovare è espresso in secondi nell'intestazione `Retry-After` e nel campo numerico `retry_after` del corpo JSON. L'accesso con passkey ha un limite separato basato sul numero di richieste.

L'accesso è **su invito personale** e non esiste un modulo pubblico: `POST /api/auth/request` e `GET`/`POST /api/auth/request/decide` sono disabilitati nel codice e rispondono sempre `403` con codice `ACCESS_REQUESTS_CLOSED` prima di leggere il corpo, consultare il database, inviare email o consumare token, indipendentemente dallo stato dell'informativa, dal metodo o dalle intestazioni: nessuna richiesta in sospeso può essere approvata o rifiutata e l'email del richiedente non viene rivelata. La variabile ambiente `ACCESS_REQUESTS_OPEN` è un flag legacy inerte e proibito: anche con valore `1` o `true` non riapre il flusso, perché gli inviti sono l'unica via di onboarding. `POST /api/auth/forgot` resta indipendente: risponde `202 accepted` anche quando l'email non corrisponde a un account, senza rivelare se l'indirizzo esiste; se il servizio email non è configurato, la risposta preliminare uniforme è `503` con codice `MAIL_NOT_CONFIGURED`. Reset e cambio password sono limitati per indirizzo di rete e indirizzo email.

Per un account esistente il grant di reset e l'evento `password_reset.requested` vengono committati prima dell'invio; la mail parte in background e il `202` non attende SMTP o il relay. Un fallimento definitivo aggiunge `password_reset.delivery_failed` con solo `{code}` ed elimina soltanto quel grant; un esito non verificabile aggiunge `password_reset.delivery_unknown` e conserva il grant perché il messaggio potrebbe essere stato accettato. I dettagli non contengono indirizzo, token o URL. L'accettazione del servizio email non garantisce la consegna nella casella né exactly-once. Se il processo termina dopo il commit e prima dell'invio, il grant non recapitato può restare valido fino al TTL di 30 minuti; una richiesta successiva dopo il cooldown lo ruota e non esistono retry automatici o outbox durevole.

`PASSWORD_RESET_COOLDOWN_SECONDS` vale **60** se assente, accetta interi non negativi e `0` disattiva il cooldown. Durante la finestra una nuova richiesta non ruota un link valido, non invia altra mail e non aggiunge un altro evento `password_reset.requested`; dopo cooldown o scadenza il link ruota. Il lock della riga account serializza le richieste concorrenti. Il cooldown è separato dai rate limit e il link nel fragment resta un bearer monouso.

I nuovi link portano il token nel fragment, che non arriva al server nell'URL HTTP. Lo script con hash CSP lo conserva soltanto nella sessione della scheda e lo rimuove da URL e cronologia prima delle richieste; successo o scadenza lo cancellano. Il fragment riduce l'esposizione nei log di server e proxy, ma **il link resta un bearer token monouso**: non renderlo pubblico e continua a proteggere email e dati del browser. La compatibilità `?token=` non viene rinnovata: cutover **18 dicembre 2026 23:59 UTC**, sunset massimo **21 dicembre 2026 23:59 UTC** (72 ore), con reset che scadono naturalmente dopo 30 minuti. Gli endpoint di review restano chiusi e non generano nuovi link.

Un invito vale **72 ore** e si usa una volta sola. `locale` accetta `it` o `en` ignorando maiuscole e spazi ai bordi. Se omessa o vuota vale `en`. L'account nasce senza cantieri. Per assegnarne uno, invia insieme l'UUID `cantiere_id` e uno dei quattro ruoli di cantiere in `role`. L'invitante deve essere owner del cantiere. SiteAssistant verifica di nuovo l'autorità all'attivazione e crea l'account senza appartenenza se nel frattempo è venuta meno.

Le rotte amministrative restituiscono `403` a chi è autenticato senza il permesso. La creazione restituisce `409` se esiste già l'account o un invito ancora valido. Se il servizio email manca, `503 MAIL_NOT_CONFIGURED` e nessun nuovo invito. Un rifiuto o un errore prima dell'accettazione restituisce `503` con codice di errore e metadati dell'invito; un'accettazione non verificabile restituisce `502 MAIL_OUTCOME_UNKNOWN`. I metadati comprendono `id`, `email`, `created_at`, `expires_at`, `locale`, `delivery_status`, `delivery_attempts`, `delivered_at`, `last_delivery_error`, `acceptance_state`, `acceptance_phase`, `acceptance_message_id` e `acceptance_at`. `delivery_status` resta per compatibilità con chi lo legge già: `sent` significa che il servizio email ha accettato il messaggio, non che sia arrivato al destinatario. `acceptance_*` descrive l'accettazione e non la consegna finale; `delivered_at` non viene più scritto e resta vuoto finché non esisterà un flusso separato che raccolga i rimbalzi. Usa la CLI per riprovare un invito fallito o riemettere un invito.

L'attivazione richiede almeno **12 caratteri** e restituisce `410 INVITATION_UNAVAILABLE` per un link inutilizzabile. Il modulo web richiede conferma e risponde `303` verso l'app dopo l'attivazione. Le rotte di invito hanno limiti indipendenti di **10 tentativi in 15 minuti** per indirizzo di rete e per email, quando identificabile. Una presa visione spuntata all'attivazione registra una riga in `privacy_notice_acknowledgements` con canale `activation` solo quando sono presenti versione e indirizzo dell'informativa; l'evento di autenticazione resta registrato come prima.

### Versioni dell'informativa e nuova presa visione

La configurazione dell'informativa dichiara `notice.changeClass` (`editorial`, `non_substantial`, `substantial`, `new_consent`) e un eventuale `notice.changeSummary` limitato. La classe è una politica proposta dall'operatore o dal titolare, non un'approvazione legale. Una classe mancante o sconosciuta viene trattata come `substantial` e fallisce chiusa. `editorial` e `non_substantial` non bloccano l'uso. Con una modifica `substantial`, dopo l'autenticazione il server risponde `409 PRIVACY_NOTICE_REACK_REQUIRED` alle API dei dati, in lettura e scrittura, compresi import, export, amministrazione e assistente, finché la persona non conferma la versione corrente; l'errore non contiene dati privati. `new_consent` è distinta: la risposta è `409 PRIVACY_CONSENT_REQUIRED` e la presa visione generica è rifiutata, perché il consenso separato usa un flusso dedicato e non una casella unica. La configurazione deve dichiarare `notice.consent: { version, purpose, summary? }`: `version` è un identificatore limitato uguale alla versione corrente dell'informativa, `purpose` un identificatore limitato e `summary` un testo opzionale limitato dell'operatore; metadati mancanti, malformati o non corrispondenti falliscono chiusi (`503 PRIVACY_CONSENT_UNAVAILABLE`) e non concedono nulla. Sono una politica dell'operatore o del titolare, non un'approvazione legale né una dichiarazione di conformità. In stato `new_consent` `GET /api/privacy/notice` include `consent: { version, purpose, summary, state, valid }` senza dati privati; le API dei dati restano bloccate con `409 PRIVACY_CONSENT_REQUIRED` finché non esiste un consenso attivo per versione e finalità esatte. `POST /api/privacy/consent` richiede `{ version, purpose, grant: true }` oppure `{ version, purpose, withdraw: true }`: una versione o finalità obsoleta risponde `409 PRIVACY_CONSENT_CHANGED`, campi mancanti o non validi `400 PRIVACY_CONSENT_INVALID`, una decisione assente o non booleana (o entrambi i booleani) `400 PRIVACY_CONSENT_DECISION_REQUIRED`, una modifica non `new_consent` `409 PRIVACY_CONSENT_NOT_REQUIRED`, un'informativa non approvata `503 PRIVACY_NOTICE_UNAVAILABLE`. Una decisione aggiunge atomicamente una riga di evidenza e un evento di autenticazione limitato (`privacy_consent_granted` o `privacy_consent_withdrawn`), è idempotente se ripete lo stato corrente, la concessione sblocca l'uso normale e la revoca ripristina il blocco. Restano accessibili login, logout, `GET /api/auth/me`, preferenze, cambio e recupero password, pagine e stato dell'informativa, salute e file statici. La presa visione inoltra `{ version, acknowledge: true }`; una versione obsoleta o assente risponde `409 PRIVACY_NOTICE_CHANGED`, un riconoscimento non booleano `400 PRIVACY_NOTICE_ACKNOWLEDGEMENT_REQUIRED`, un'informativa non approvata `503 PRIVACY_NOTICE_UNAVAILABLE`. Una ripetizione è idempotente e non duplica riga o evento. Le tabelle `privacy_notice_versions`, `privacy_notice_acknowledgements` e `privacy_consent_events` (migrazione 118, con versione, finalità, decisione `grant`/`withdraw`, metodo, data/ora e utente) sono append-only; non vi sono chiavi esterne verso le versioni e né presa visione né consenso concedono ruoli o modificano cantieri o dati. L'avviso bloccante nell'interfaccia non è aggirabile offline: il service worker e la coda rimandano il replay finché la presa visione o il consenso non sono confermati.

## Passkey (WebAuthn)

Il backend espone le rotte per l'accesso con **passkey** e l'interfaccia le usa: dal modulo di accesso si entra con **Accedi con passkey** o **Usa una passkey senza email**, e la finestra **Sicurezza** delle Impostazioni elenca, rinomina ed elimina le passkey dell'account. Il servizio non è attivo finché il server non riceve `WEBAUTHN_RP_ID` e `WEBAUTHN_ORIGIN`. Senza quelle variabili le rotte rispondono `503 WEBAUTHN_NOT_CONFIGURED` e l'applicazione lo mostra come messaggio; le tabelle del database aggiunte con la migrazione non attivano nulla da sole.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| POST | `/api/auth/webauthn/register/options` | utente autenticato | Opzioni di registrazione; il corpo è un oggetto JSON vuoto |
| POST | `/api/auth/webauthn/register/verify` | utente autenticato | Registra una passkey per l'utente della sessione; risponde `{ id, name }` |
| POST | `/api/auth/webauthn/login/options` | nessuno | `{ email }` oppure `{ discoverable: true }` |
| POST | `/api/auth/webauthn/login/verify` | nessuno | Verifica la passkey, imposta il cookie e risponde `{ user, assurance: "passkey" }` |
| GET | `/api/auth/credentials` | utente autenticato | Passkey dell'utente: `id`, `credential_id`, `name`, `transports`, `created_at`, `last_used_at` |
| PATCH | `/api/auth/credentials/{id}` | utente autenticato | `{ name }`, da 1 a 100 caratteri dopo il taglio degli spazi |
| DELETE | `/api/auth/credentials/{id}` | utente autenticato | Elimina la passkey e revoca le sessioni aperte con essa |

Le opzioni di registrazione e di accesso restituiscono le opzioni per il browser più un `challenge_id` generato dal server. Il client deve conservare `challenge_id` a parte: la risposta della credenziale non lo contiene. La verifica si invia nell'involucro `{ "challenge_id": "…", "response": { "id": "…", "response": {} } }`, dove `response` è la risposta completa del browser; senza un `challenge_id` in forma di UUID o senza `response.id` la risposta è `400 VALIDATION_ERROR`. La sfida scade dopo **cinque minuti** e viene consumata prima della verifica crittografica: una sfida scaduta, già usata o non verificata risponde `401 INVALID_CREDENTIALS`, senza distinguere il motivo. La registrazione esclude le passkey già iscritte dall'utente e richiede la verifica dell'utente; la verifica dell'accesso richiede la stessa verifica e aggiorna il contatore della credenziale, rifiutando un contatore che non avanza.

`login/options` accetta `{ email }` oppure `{ discoverable: true }`: l'email non distingue maiuscole e minuscole e un indirizzo senza account riceve la stessa forma di opzioni, senza che la risposta riveli se l'account esiste. `login/verify` crea una sessione con `auth_method` `webauthn` e `assurance` `passkey`, con la stessa durata delle altre sessioni: al massimo **7 giorni** assoluti e un nuovo accesso dopo **12 ore senza attività autenticata**, verificata dal server. Il `Max-Age` del cookie resta di 7 giorni, ma non mantiene valida una sessione inattiva; il timestamp interno di attività non è esposto. `DELETE` richiede una conferma recente della password, elimina anche l'ultima passkey se resta un fallback password `scrypt` utilizzabile e revoca le sessioni aperte con quella passkey; la password consente di rientrare e registrare una nuova passkey. Se il fallback password non è utilizzabile per uno stato corrotto o legacy non supportato, l'eliminazione dell'ultima passkey risponde `409 LAST_CREDENTIAL`. Una passkey di un altro utente, o un identificativo che non è un UUID, risponde `404 NOT_FOUND` o `400 VALIDATION_ERROR`. Le rotte consumano il limite generale delle richieste; `login/options` e `login/verify` consumano anche il limite dei tentativi di accesso.

`register/verify` ricontrolla la sessione con cui è stata chiesta l'iscrizione: se è stata revocata o è scaduta, la risposta è `401 AUTH_REQUIRED` e la passkey non viene registrata. `PATCH` e `DELETE` fanno lo stesso controllo sulla sessione della richiesta. Un `401` su `login/options`, `login/verify` o `register/verify` non è una sessione scaduta per l'interfaccia: il modulo di accesso e la finestra **Sicurezza** restano aperti e mostrano il messaggio, senza riportare alla schermata di accesso.

## Cantieri

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites` | autenticato | Solo i cantieri di cui sei membro |
| POST | `/api/sites` | owner | `code`, `name`, `location`, `start_date`, `end_date`, `jurisdiction`, `time_zone`, `day_cutoff_time` |
| GET | `/api/sites/{id}` | membro | Dettaglio cantiere |
| PATCH | `/api/sites/{id}` | owner | Aggiorna uno o più campi tra `jurisdiction`, `time_zone`, `day_cutoff_time` e `certification_reminder_days` |
| PATCH | `/api/sites/{id}/assistant` | owner | Aggiorna lo stato e il tempo massimo di risposta dell’assistente |
| GET | `/api/sites/{id}/assistant/authorization` | owner | Dichiarazione di trattamento, idoneità, impronta e stato dell’autorizzazione del cantiere |
| GET | `/api/sites/{id}/module-preset` | membro | Preset degli accessi per modulo del cantiere |
| PUT | `/api/sites/{id}/module-preset` | owner | `{ preset }` con `minimal`, `standard` o `full`; aggiorna il preset |
| GET | `/api/sites/{id}/members` | owner | Elenco membri e ruoli, con le email |
| POST | `/api/sites/{id}/members` | owner | `{ user_id, role }`; `role: null` rimuove |
| GET | `/api/sites/{id}/assignable` | owner/editor/verifier | Membri attivi con `user_id`, `name` e `role`, senza email |
| GET | `/api/member-access?site_id=` | owner | Matrice effettiva degli accessi per modulo, per membro; le email della matrice restano riservate all'owner |
| PUT | `/api/member-access` | owner | `{ site_id, member_id, module, allowed }`; aggiorna un accesso |

Ogni cantiere dichiara una **giurisdizione**, `IT` o `UK`: è il diritto che si applica al cantiere e non dipende dalla lingua dell'interfaccia. Se `POST /api/sites` non la indica vale `IT`, che è anche il valore delle righe create prima dell'introduzione del campo. `GET /api/sites` e `GET /api/sites/{id}` restituiscono `jurisdiction`, `time_zone`, `day_cutoff_time` e `certification_reminder_days`. In creazione questi campi sono facoltativi. Il fuso predefinito è `Europe/Rome` per `IT` e `Europe/London` per `UK`. L'ora di taglio predefinita è `06:00`.

`PATCH /api/sites/{id}` è riservato agli owner e accetta uno o più dei campi `jurisdiction` (`IT` o `UK`), `time_zone` (identificatore IANA), `day_cutoff_time` (ora locale in formato `HH:MM`) e `certification_reminder_days` (preavviso scadenze di Abilitazioni e formazione, intero da 0 a 365; 0 disattiva gli avvisi). I campi omessi conservano il valore corrente. Un corpo vuoto, un campo sconosciuto o un valore non valido restituisce `400 VALIDATION_ERROR`. Il salvataggio scrive un evento `update` con `entity_type` `site` nel registro di audit. La giurisdizione si imposta via API.

Le risposte di elenco e dettaglio dei cantieri includono `assistant_enabled` (booleano) e `assistant_timeout_ms` (intero). I valori predefiniti sono `false` e `20000` anche per i cantieri esistenti al momento dell'introduzione dei campi.

`PATCH /api/sites/{id}/assistant` richiede `enabled` come booleano e accetta `timeout_ms` come intero facoltativo tra `5000` e `60000`, estremi inclusi. Se ometti `timeout_ms`, resta il valore corrente. Il corpo non valido restituisce `400 VALIDATION_ERROR`; chi ha un ruolo diverso da owner riceve `403 FORBIDDEN`. La risposta `200` contiene il cantiere aggiornato. Una modifica dei valori scrive un evento `update` con `entity_type` `site` nell'audit.

L'attivazione (`enabled: true` su un cantiere spento) e la riautorizzazione di un cantiere già attivo richiedono la presa visione esplicita della dichiarazione di trattamento: oltre a `enabled` e all'eventuale `timeout_ms` il corpo deve contenere `fingerprint` (impronta SHA-256 calcolata dal server), `noticeVersion` e `acknowledge: true`; campi diversi da `enabled`, `timeout_ms`, `fingerprint`, `noticeVersion` e `acknowledge` sono rifiutati con `400 VALIDATION_ERROR`. Se manca l'informativa o la dichiarazione non è configurabile o coperta dall'informativa approvata, la risposta è `409 ASSISTANT_AUTHORIZATION_REQUIRED`; se l'impronta o la versione non corrispondono alla configurazione corrente, la risposta è `409 ASSISTANT_AUTHORIZATION_STALE`. Un salvataggio che modifica solo `timeout_ms` su un cantiere già attivo e correttamente autorizzato non richiede una nuova presa visione. La disattivazione (`enabled: false`) non richiede presa visione e accetta solo `enabled` e `timeout_ms`; gli altri campi restituiscono `400 VALIDATION_ERROR`. Il server è autoritativo: la sola interfaccia non basta e la modifica di provider, modello, regione, categorie di dati, conservazione, uso, versione dell'informativa o configurazione effettiva (origine dell'endpoint, modello, routing) invalida l'autorizzazione fino a una nuova presa visione, senza ripiego automatico su un altro provider, modello, regione, conservazione o versione.

`GET /api/sites/{id}/assistant/authorization` è riservato agli owner e restituisce `{ eligible, reason, disclosure, noticeVersion, fingerprint, authorization }`. `disclosure` contiene `provider`, `model`, `region`, `dataCategories`, `retention`, `usage`, `noticeVersion` e l'eventuale `note`; quando la configurazione non è idonea `eligible` è `false`, `reason` indica il motivo e `disclosure` è `null`. `authorization` è `null` se il cantiere non ha mai autorizzato, altrimenti contiene `noticeVersion`, `authorizedAt`, `current` e `stale`. La risposta non contiene chiavi, segreti o identificativi dell'attore. I cantieri già attivi senza riga di autorizzazione restano bloccati dalla chat finché il titolare non autorizza di nuovo. La dichiarazione in `ASSISTANT_DISCLOSURE_JSON` è un'attestazione dell'operatore letta dal software, non una verifica indipendente del contratto con il fornitore, dell'accordo sul trattamento (DPA), della regione effettiva o dell'informativa.

`GET /api/member-access` è riservato agli owner e restituisce `members`, ognuno con `user_id`, `email`, `name`, `role` e `modules`, la mappa dei moduli con il valore effettivo; un altro ruolo riceve `403 FORBIDDEN`. Ogni membro riceve i propri accessi effettivi dalla sessione, in `modules` di `GET /api/auth/me`. La rimozione di un membro con `POST /api/sites/{id}/members` e `role: null` cancella anche le sue righe in `member_module_access`: un reinserimento riparte dal preset del cantiere. `PUT` accetta i moduli `overview`, `tasks`, `deviations`, `diary`, `progress`, `bookings`, `wbs`, `impacts`, `tools`, `certifications`, `sites`, `logistics`, `reporting`, `workforce_names` e `workforce_presence`; `overview` e `sites` restano sempre consentiti e un owner non può escludere se stesso, altrimenti la risposta è `400 ACCESS_INVALID`. Il modulo `hse` è escluso dal perimetro iniziale: una riga per esso risponde `400 ACCESS_INVALID` e la sua chiave resta fissa a `false` in ogni mappa dei moduli. Un modulo escluso risponde `403 MODULE_FORBIDDEN` in lettura e in scrittura; Panoramica, report e assistente non leggono i moduli esclusi.

Gli accessi predefiniti dei membri senza riga in `member_module_access` seguono il preset del cantiere: `minimal` consente solo `overview`, `sites`, `tasks` e `diary`; `standard` consente tutti i moduli tranne quelli stretti (`logistics`, `workforce_names`, `workforce_presence`, `documents`, `quality`); `full` li consente tutti. I moduli stretti richiedono quindi un'autorizzazione esplicita con `allowed: true` fuori dal preset `full`; gli owner del cantiere hanno sempre accesso a tutti i moduli. Un owner può concedere l'accesso da [Accessi per modulo](../../concetti/utenti-ruoli/#accessi-per-modulo) o via API.

`GET /api/sites/{id}/module-preset` restituisce `{ site_id, preset }`; un cantiere nuovo memorizza `minimal`, e in assenza di un valore esplicito la risposta usa `minimal`. La migrazione 113 ha portato a `standard` i cantieri esistenti con preset `NULL`, senza toccare i preset espliciti. `PUT /api/sites/{id}/module-preset` è riservato agli owner e accetta `preset` con i valori `minimal`, `standard` o `full`; un corpo non valido restituisce `400 VALIDATION_ERROR` e chi non è owner riceve `403 FORBIDDEN`. Il preset definisce solo gli accessi predefiniti dei membri senza riga in `member_module_access`: le autorizzazioni e i divieti espliciti restano invariati. Una modifica scrive un evento `update` con `entity_type` `site` nel registro di audit.

`PUT` accetta anche il permesso `assets_write`. Questo permesso riguarda le sole mutazioni degli asset.

## Luoghi

`GET /api/places` richiede `siteId` come UUID e restituisce un array piatto delle righe del cantiere, ordinato per `name` e poi per `id`. L'array contiene solo le righe corrispondenti. Ogni riga espone `parent_id`, che vale `null` per i figli diretti del cantiere, e `archived_at`, che vale `null` per i luoghi attivi.

| Parametro facoltativo | Valori ed effetto |
| :-- | :-- |
| `q` | Porzione letterale del nome, senza distinzione tra maiuscole e minuscole secondo il database. Da 1 a 200 caratteri, escluso il carattere NUL. Gli spazi iniziali e finali sono rimossi. I caratteri `%` e `_` sono letterali. |
| `parentId` | L'UUID di un luogo del cantiere seleziona i suoi figli diretti. `root` seleziona i figli diretti del cantiere. |
| `status` | `active` seleziona i luoghi attivi e `archived` quelli archiviati. |
| `includeArchived` | Quando `status` è omesso, il valore `1` include entrambi gli stati. Il valore predefinito restituisce solo i luoghi attivi. |

I filtri si combinano. Un valore malformato di `q`, `parentId` o `status` restituisce `400 VALIDATION_ERROR`. Un padre di un altro cantiere visibile restituisce `422 CROSS_SITE_REFERENCE`. Un padre assente o non accessibile restituisce `404 REFERENCE_NOT_FOUND`.

Tutti i ruoli con accesso al cantiere possono leggere l'elenco, `GET /api/places/{id}` e `GET /api/places/{id}/history`. L'owner può creare, rinominare, spostare e archiviare. `demo_user` può eseguire queste operazioni nei cantieri sandbox a cui ha accesso. L'editor può gestire gli asset del cantiere e i collegamenti per cui ha i permessi di scrittura del modulo di origine.

`POST /api/places` crea un luogo. `PATCH /api/places/{id}` accetta `name`, `parentId`, un motivo facoltativo `reason` e, se inviato, il `siteId` del cantiere corrente. Per spostare un sottoalbero, invia l'UUID del nuovo padre attivo dello stesso cantiere oppure `parentId: null` per agganciarlo direttamente al cantiere. Un ciclo restituisce `409 PLACE_CYCLE` e un ordine dei tipi incompatibile restituisce `422 PLACE_KIND_ORDER`. Lo spostamento e il relativo audit sono atomici. Ripetere un PATCH a valori già salvati restituisce la riga corrente senza aggiungere un evento.

`POST /api/places/{id}/archive` imposta lo stato di archivio e conserva il luogo e la sua cronologia. Figli attivi o posizioni asset aperte sul luogo bloccano l'operazione con `409`. Le posizioni, i tag e lo stato operativo degli asset sono gestiti dalle operazioni sugli asset.

## Asset

### Revisioni e replay delle scritture

`GET /api/assets` e `GET /api/assets/{id}` espongono `revision`, un intero positivo. Le anagrafiche nuove e quelle presenti all’ultima migrazione applicata partono da `1`. Per aggiornare un asset, invia nel corpo JSON la `revision` letta dalla sua scheda. Il campo è accettato da `PATCH /api/assets/{id}` e dai comandi `move`, `install`, `replace`, `archive` e `tag-transfer-proposal`. Un valore con formato errato restituisce `400 VALIDATION_ERROR`. Una scrittura su un asset nel registro con una revisione superata restituisce `409 ASSET_REVISION_CONFLICT`. Rileggi la scheda prima di riproporre l’operazione. Il server accetta anche le richieste dei client precedenti senza `revision`.

Una nuova scrittura accettata incrementa la revisione di uno. La sostituzione e la registrazione della prima proposta di passaggio del tag incrementano la revisione di entrambe le anagrafiche collegate. Creazione, aggiornamento, installazione, sostituzione, trasferimento e archivio restituiscono la revisione risultante. Una proposta già registrata conserva la propria risposta e, quando accettata di nuovo, la revisione corrente. La risposta alla proposta mantiene il formato descritto sotto.

Invia un UUID nell’header `Idempotency-Key` per rendere ripetibile una creazione o una scrittura. La chiave resta obbligatoria per `install` e `replace` ed è facoltativa sulle altre rotte elencate, incluso `POST /api/assets`. Per ritentare, usa lo stesso utente, la stessa rotta, la stessa chiave e lo stesso corpo, inclusa la revisione originale. Validati i permessi correnti di scrittura, il server restituisce stato HTTP e corpo salvati prima di controllare la revisione corrente, anche dopo una modifica successiva o l’archiviazione. Le risposte salvate prima della migrazione possono non contenere `revision`. Il riuso per una richiesta diversa restituisce `409 IDEMPOTENCY_KEY_REUSED`. L’ordine dei campi JSON è irrilevante.

La revisione, i dati dell’asset, le posizioni o i collegamenti coinvolti, l’audit e la risposta al replay si salvano nella stessa transazione. Un tentativo fallito lascia disponibile la chiave. L’archiviazione conserva lo stato operativo e la proposta di passaggio del tag mantiene distinti i tag delle due anagrafiche.

### Modifiche tracciate

`GET /api/assets/{id}/history` restituisce `200` con gli eventi di audit dell’asset, anche archiviato, dal più recente per data di registrazione. Viewer e verifier leggono la stessa cronologia di editor e owner, in sola lettura. Gli editor possono modificare gli asset quando hanno accesso ad `assets_write`. Il ruolo `demo_user` è ammesso solo nei cantieri sandbox per le appartenenze abilitate. Un asset assente o non accessibile restituisce `404 ASSET_NOT_FOUND`.

Ogni evento ha `kind`, `actorName`, `recordedAt`, `effectiveAt`, `reason` e `changes`. `kind` è uno di `create`, `update`, `install`, `move`, `replace`, `decommission`, `archive` o `proposeTagTransfer`. `actorName` è il nome visualizzato dell’autore oppure `null` se non risolvibile. `recordedAt` è l’istante UTC dell’audit. `effectiveAt` riporta l’istante esplicito di installazione o sostituzione, l’inizio validità del trasferimento oppure l’istante di dismissione o archiviazione assegnato dal server. Vale `null` se l’evento è privo di una data effettiva registrata. `reason` è il motivo registrato, se presente. `changes` riporta i campi anagrafici tracciati come coppie `{ from, to }` e può essere vuoto. I percorsi e i collegamenti di sostituzione si leggono nelle rispettive sezioni della scheda. La cronologia può essere vuota per asset privi di eventi.

Le risposte di errore del modulo asset includono `message` in italiano o inglese, secondo la preferenza dell’account, oppure secondo `lang` o `Accept-Language` in assenza di una preferenza. I client possono continuare a usare `code` e `error`.

### Installazione atomica

`POST /api/assets/{id}/install` installa un asset pianificato. Richiede l’header `Idempotency-Key` con un UUID e un corpo JSON con `placeId` (UUID di un luogo attivo dello stesso cantiere), `effectiveAt` (timestamp UTC nel formato `YYYY-MM-DDTHH:mm:ss.sssZ`) e `reason` facoltativo. Il timestamp deve essere uguale o precedente all’ora corrente. Il server restituisce `200` con l’anagrafica aggiornata e ricava `installed_on` dalla data UTC dell’evento.

Quando cambia il luogo, il server chiude l’intervallo precedente e apre il successivo allo stesso istante. Se il luogo coincide, conserva l’intervallo aperto. Se manca una posizione, la apre. Lo stato `installed`, la posizione, l’audit e la risposta al replay sono salvati nella stessa transazione. Una data incompatibile con l’intervallo aperto restituisce `409 POSITION_TIME_CONFLICT`. Un asset in uno stato diverso da `planned` restituisce `422 ASSET_STATUS_TRANSITION`, mentre un asset archiviato restituisce `409 ASSET_ARCHIVED`.

Lo stesso utente può ritentare la stessa richiesta con la stessa chiave e gli stessi valori, ottenendo la risposta originaria anche dopo l’archiviazione, se conserva l’accesso di scrittura. Il riutilizzo della chiave per una richiesta diversa restituisce `409 IDEMPOTENCY_KEY_REUSED`. Usa il comando atomico quando installazione e posizione fanno parte dello stesso evento. `PATCH /api/assets/{id}` e `POST /api/assets/{id}/move` restano disponibili per i client esistenti.

L’owner e l’editor con permesso `assets_write` possono modificare gli asset. L’owner può revocare il permesso all’editor nelle impostazioni del cantiere o con `PUT /api/member-access`. Il permesso segue il valore predefinito degli accessi ordinari, che abilita gli editor esistenti. Viewer e verifier hanno accesso di lettura. `demo_user` può operare nei cantieri sandbox consentiti.

`POST /api/assets/{id}/archive` archivia logicamente l’asset e chiude l’eventuale intervallo di posizione aperto nel registro. Lo stato operativo e il tag restano registrati sull’asset e la dismissione è un evento separato. `GET /api/assets?siteId={siteId}&includeArchived=1` include gli asset archiviati. `GET /api/assets/{id}` espone `archived_at` e `statusHistory`, con `from`, `to`, `recordedAt` ed `effectiveAt` (`null` se l’istante effettivo non era registrato). `GET /api/assets/{id}/positions` restituisce anche gli intervalli chiusi e i percorsi registrati. Il filtro `asOf` dell’elenco si applica alle posizioni.

### Sostituzione con successore

`POST /api/assets/{id}/replace` richiede un `Idempotency-Key` in formato UUID e un corpo `{ successorId, effectiveAt, reason }`. L’asset uscente deve essere installato e nel registro. Seleziona come successore un’altra anagrafica dello stesso cantiere, pianificata o installata, disponibile e senza un predecessore. `effectiveAt` usa il formato UTC `YYYY-MM-DDTHH:mm:ss.sssZ`. Deve essere uguale o precedente all’ora corrente e successivo all’inizio della posizione aperta. Rispetta inoltre la data di installazione e l’eventuale sostituzione precedente nella catena. `reason` è obbligatorio e ammette fino a 2000 caratteri.

La risposta `200` contiene l’anagrafica uscente aggiornata con `successorId` ed `effectiveAt`. Il server salva in una transazione il legame, lo stato `replaced`, la chiusura della posizione, l’audit e la risposta al replay. Le matricole e i tag restano sulle rispettive anagrafiche. La posizione e lo stato del successore si gestiscono con i rispettivi comandi. Un replay segue le stesse regole di `/install`. Per passare da `installed` a `replaced` usa `/replace`. `PATCH /api/assets/{id}` rifiuta tale transizione con `422 ASSET_SUCCESSOR_REQUIRED`.

`GET /api/assets/{id}` espone `predecessor` e `successor` anche dopo l’archiviazione. Ogni collegamento contiene `{ id, tag, name, effectiveAt, reason, tagTransferProposal }`. Un collegamento assente vale `null`, anche per gli asset sostituiti prima dell’introduzione del legame. Un successore di un altro cantiere visibile restituisce `422 CROSS_SITE_REFERENCE`. Un riferimento assente o inaccessibile restituisce `404 REFERENCE_NOT_FOUND`. Un successore indisponibile o già collegato restituisce rispettivamente `409 ASSET_SUCCESSOR_INACTIVE` o `409 ASSET_SUCCESSOR_LINKED`.

`POST /api/assets/{id}/tag-transfer-proposal`, con l’UUID del predecessore nel registro e il corpo `{}`, salva separatamente la proposta per il legame esistente. Restituisce `200` con `{ status: "pending", tag, proposedAt }`, visibile in `tagTransferProposal` su entrambe le schede. In assenza di proposta il campo vale `null`. Ripetere l’azione restituisce la proposta già salvata. Il passaggio del tag richiede un’approvazione separata.

## Attività

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/tasks?site_id=&status=&kind=` | membro | Filtri opzionali; accetta anche `siteId` |
| POST | `/api/tasks` | owner/editor/verifier | Supporta `Idempotency-Key`; `kind` vale `ordinary` (predefinito) o `corrective` |
| GET | `/api/tasks/{id}` | membro | Include la cronologia eventi |
| POST | `/api/tasks/{id}/transition` | owner/editor/verifier | `{ to, note?, reason? }` |

`POST /api/tasks` accetta i nomi `executor` e `verifier` insieme agli identificativi `executor_id` e `verifier_id`: i nomi restano sull'attività come riferimento leggibile, gli identificativi la collegano agli account e sono quelli che contano per i permessi. Con gli identificativi, la verifica e la riapertura spettano al verificatore designato o a un owner; senza identificativi — un'attività assegnata con un nome libero — servono solo gli owner. Esecutore e verificatore devono restare due persone diverse anche per identificativo, altrimenti la risposta è `400 SEPARATE_PEOPLE_REQUIRED`. `GET /api/sites/{id}/assignable` è l'elenco che usa il modulo di creazione: solo membri attivi, senza email, per owner, editor e verificatori; `/members` resta riservato agli owner e continua a includere le email.

### Ubicazione delle attività

| Metodo | Percorso | Risposta |
| :-- | :-- | :-- |
| GET | `/api/tasks/{id}/location` | `200` con `{ area, current, history }`. `current` è il collegamento principale o `null`. `history` elenca i collegamenti conclusi dal più recente. |
| PUT | `/api/tasks/{id}/location` | `200` con il collegamento salvato. Invia `{ placeId, assetId?, expectedLinkId? }`. |
| DELETE | `/api/tasks/{id}/location?linkId={linkId}` | `204` dopo aver concluso quel collegamento. Restituisce `204` anche se lo stesso collegamento era già concluso. |

Il contratto usa gli UUID del luogo e dell’asset facoltativo dello stesso cantiere. Il luogo dev’essere attivo e l’asset deve essere pianificato o installato e disponibile. È possibile scegliere esplicitamente un luogo diverso dalla posizione dell’asset. Il collegamento conserva `recorded_path` come array di nodi `{ id, kind, name }`, il suo UUID, la versione, l’autore e le date. Lo storico include la chiusura `removed` o `replaced` e i riferimenti risolti con nome e stato correnti, inclusi gli elementi archiviati e le attività chiuse.

Il PUT con la stessa coppia restituisce il collegamento esistente. Per evitare di sovrascrivere una modifica concorrente, specifica `expectedLinkId` con l’UUID del collegamento corrente oppure `null` quando il campo è libero. Un valore superato dà `409 TASK_LOCATION_CHANGED`. DELETE agisce sull’UUID richiesto anche dopo una sostituzione. PUT e DELETE accettano `Idempotency-Key`. Un replay con la stessa chiave e richiesta restituisce la risposta originale. L’uso della chiave per una richiesta diversa restituisce `409 IDEMPOTENCY_KEY_REUSED`.

`POST /api/tasks` accetta i campi opzionali `placeId` e `assetId` e, quando li usa, restituisce `location`. La creazione dell’attività e del collegamento avviene in un’unica transazione. Il testo `area` e il riferimento WBS restano indipendenti. I client che inviano solo `area` continuano a usare lo stesso contratto. Un nuovo tentativo con un luogo archiviato o un asset indisponibile restituisce rispettivamente `409 PLACE_ARCHIVED` o `409 TASK_LOCATION_ASSET_INACTIVE`. Un riferimento di un altro cantiere visibile dà `422 CROSS_SITE_REFERENCE`. Un riferimento assente o inaccessibile dà `404 REFERENCE_NOT_FOUND`.

La lettura richiede l’appartenenza al cantiere e l’accesso al modulo Attività. Le scritture del collegamento sono consentite a owner ed editor con accesso al modulo e al `demo_user` nei siti sandbox. Il selettore usa `GET /api/places` con `status=active` e il filtro `q` per la ricerca. La coda conserva `area`, WBS e il contenuto della bozza quando deve correggere i riferimenti prima del replay.

## Diario

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/diary?site_id=` | membro | Voci del cantiere; accetta anche `siteId` |
| POST | `/api/diary` | owner/editor/verifier | Una voce per cantiere/data/turno |
| PATCH | `/api/diary/{id}` | owner o editor entro il giorno operativo corrente | Rettifica il contenuto con motivazione obbligatoria |
| GET | `/api/diary/{id}/versions` | membro del cantiere con accesso al diario | Versioni precedenti, dalla più recente |

`POST /api/diary` usa il fuso e l'ora di taglio del cantiere. Ometti `operational_date` e `shift` per far assegnare entrambi dal server al salvataggio. Se invii la data senza il turno, il server assegna il turno corrente. Per registrare una data e un turno specifici, invia `operational_date` in formato `YYYY-MM-DD` e `shift` con valore `day` o `night`. Gli eventuali campi `time_zone` e `day_cutoff_time` devono coincidere con quelli del cantiere, altrimenti la risposta è `400 VALIDATION_ERROR`. La voce registra entrambi i valori alla creazione.

Una rettifica accetta uno o più campi tra `plan`, `actual`, `impediments` e `next_step`. Ogni rettifica richiede `motivation` di almeno 10 caratteri esclusi gli spazi iniziali e finali, altrimenti risponde `400 MOTIVATION_REQUIRED`. La data operativa resta fissa. Alla successiva ora di taglio nel fuso corrente del cantiere termina il permesso dell’editor. Ogni rettifica archivia la versione precedente con autore della rettifica (`author_id`), data e ora (`created_at`) e motivo (`motivation`).

Le due liste accettano sia `site_id` sia `siteId`, perché le attività e il diario usavano storicamente il secondo nome. Un parametro di query non previsto viene rifiutato con `400 VALIDATION_ERROR` invece di essere ignorato: un filtro scritto male non restituisce un elenco non filtrato.

## Struttura progetto (WBS) e presenze (HR)

Queste aree sono esposte in **sola lettura**. L'import degli snapshot tramite endpoint dedicati è riservato agli owner; l'import di pianificazione dall'interfaccia copre anche Time Schedule e presenze (vedi [Import degli export di pianificazione](#import-degli-export-di-pianificazione)).

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/wbs?site_id=` | membro | Albero della struttura |
| GET | `/api/wbs?site_id=&flat=1` | membro | Tabella piatta |
| GET | `/api/wbs/{id}` | membro | Nodo con figli immediati |
| POST | `/api/wbs/import` | owner | Promuove uno snapshot Time Schedule |
| GET | `/api/employees?site_id=` | membro con `workforce_names` | Dipendenti del cantiere |
| GET | `/api/employees/{id}` | membro con `workforce_names` | Dipendente con i suoi work days |
| GET | `/api/work-days?site_id=&employee_id=&from=&to=` | membro con `workforce_names` | Presenze filtrate per intervallo |
| POST | `/api/employees/import` | owner | Promuove uno snapshot presenze |

L'import degli snapshot via `POST /api/employees/import` classifica il turno a partire dall'orario locale di inizio e dall'ora di taglio del cantiere. Data operativa e orari sono conservati come forniti dalla sorgente.

### Baseline e freeze dello schedule

Lo schedule corrente resta modificabile con le rotte WBS qui sopra. Baseline e freeze sono un livello di evidenza separato, in sola aggiunta: nessuna importazione li crea né li aggiorna, e una correzione è sempre una nuova revisione numerata. Le letture richiedono l'accesso al modulo `wbs`; le dichiarazioni sono riservate agli owner.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites/{siteId}/schedule` | membro | Digest e numero di voci dello schedule corrente, baseline originale, ultima baseline, ultimo freeze e segnalazioni di discostamento |
| GET | `/api/sites/{siteId}/schedule/baselines` | membro | Storia delle revisioni, dalla più vecchia |
| POST | `/api/sites/{siteId}/schedule/baselines` | owner | `{kind: "original", label?, motivation?}` oppure `{kind: "revised", supersedes_id, label?, motivation}` |
| GET | `/api/sites/{siteId}/schedule/baselines/{id}` | membro | Metadati e voci catturate |
| GET | `/api/sites/{siteId}/schedule/baselines/{id}/export` | membro | JSON canonico riproducibile, con `X-Content-SHA256` |
| GET | `/api/sites/{siteId}/schedule/freezes` | membro | Storia dei freeze, dal più vecchio |
| POST | `/api/sites/{siteId}/schedule/freezes` | owner | `{cutoff_at, time_zone, baseline_id?, kpi_rules, motivation, supersedes_id?}` |
| GET | `/api/sites/{siteId}/schedule/freezes/{id}` | membro | Metadati, baseline di riferimento e voci catturate |
| GET | `/api/sites/{siteId}/schedule/freezes/{id}/export` | membro | JSON canonico riproducibile, con `X-Content-SHA256` |

La prima baseline è `original` (revisione 0) e ve ne è una sola per cantiere. Ogni baseline successiva è `revised`: una nuova copia dell'intero schedule corrente, numerata in sequenza, motivata con un testo non vuoto e legata all'ultima esistente in `supersedes_id`; le revisioni ramificate sono rifiutate. Lo snapshot conserva i valori catturati e non dipende dalle righe correnti: modificare lo schedule dopo non tocca la baseline, e l'API riporta `matches_current` per ogni baseline e freeze.

Un freeze è una dichiarazione dell'owner che registra il cutoff (`cutoff_at`, istante UTC non successivo alla dichiarazione), il fuso orario IANA, la baseline di riferimento con la sua revisione, le regole KPI fornite dal project manager e le voci correnti con il loro conteggio e un digest SHA-256. Il primo freeze non ha predecessore; una correzione punta in `supersedes_id` all'ultimo freeze, riceve il numero successivo e una nuova istantanea, e il freeze precedente resta leggibile ed esportabile com'era. L'incremento non ricostruisce lo schedule storico e non valuta le regole KPI: le registra.

Gli export di baseline e freeze sono funzioni pure della dichiarazione e delle righe catturate, senza data di generazione né valori dello schedule corrente: ripetere il download restituisce byte e SHA-256 identici anche dopo modifiche e import successivi. Codici dedicati: `SCHEDULE_EMPTY`, `BASELINE_EXISTS`, `BASELINE_REQUIRED`, `BASELINE_REVISION_CONFLICT`, `FREEZE_EXISTS`, `FREEZE_REVISION_CONFLICT`, `FREEZE_NOT_FOUND`. Per ora la funzione è raggiungibile solo via API: manca un pannello dedicato nell'interfaccia.

### Riepilogo ore e presenze in cantiere

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/workforce/summary?site_id=&group_by=&from=&to=` | membro con `bookings` | Ore della sorgente raggruppate per `company`, `day` o `period` |
| GET | `/api/workforce/presence?site_id=&date=` | membro con `workforce_presence` | Presenze previste per un giorno operativo |

Entrambe le rotte richiedono `site_id` come UUID e date valide nel formato `YYYY-MM-DD`. Il riepilogo richiede `group_by`, `from` e `to`. L'intervallo include entrambe le date e deve coprire da 1 a 366 giorni. I parametri non validi restituiscono `400 VALIDATION_ERROR`.

Il riepilogo restituisce un array con `group_key`, `work_time`, `open_hours` e `booked_hours`. La chiave è l'impresa (o `null` se manca), la data operativa o l'intervallo `from/to`. Un totale della sorgente vale `null` se il dato manca in almeno una giornata del gruppo. Un intervallo senza giornate restituisce un array vuoto.

Le presenze richiedono `date` e restituiscono `first_name`, `last_name`, `company`, `shift`, `start_time` e `finish_time` per le giornate associate a un dipendente. La risposta omette gli identificativi dei dipendenti e i totali delle ore lavorate.

### Collegamento dei dipendenti al registro

Prefisso delle rotte `/api/sites/{siteId}/people-reconciliation/workforce`. Collega una riga dipendente alla persona del registro del cantiere, con lo stesso schema degli altri collegamenti al registro: il collegamento non crea un rapporto di lavoro e non tocca ore, presenze o certificazioni. L’accesso richiede entrambi i moduli, **Nominativi e ore individuali** e **Registro**, e un ruolo owner o editor: verificatori e viewer ricevono `403 WORKFORCE_FORBIDDEN`, anche sugli elenchi. Attivazione e annullamento restano riservati all’owner. Questa parte è **solo via API**: l’interfaccia non espone ancora i comandi.

| Metodo e percorso | Accesso | Dati |
| :-- | :-- | :-- |
| `POST /previews` | owner/editor | `{ occurrences: [{ recordId, field: "person" }] }`, da 1 a 50 |
| `POST /adoption` | owner | Attiva i collegamenti per il cantiere |
| `POST /batches` | owner/editor | `{ batchId, decisions: [{ recordId, field: "person", revision, decision }] }` |
| `GET /batches?recordId=…`, `GET /batches/{batchId}` | owner/editor | Storico recente e dettaglio con snapshot |
| `POST /batches/{batchId}/apply` | owner/editor | Applica le decisioni registrate e restituisce gli esiti |
| `POST /batches/{batchId}/rollback` | owner | `{ reason }`, compensazione e disattivazione per cantiere |

L’unico campo riconciliabile è `person`. L’anteprima restituisce, per ciascuna riga, la persona già collegata e i candidati del registro — le persone attive con nome uguale o che inizia per il nome della riga, fino a 50 — oltre al digest `revision`, al numero di matricola, a nome, impresa, squadra e capo, alla provenienza della riga (importazione da workbook o promozione tipizzata) e al collegamento corrente. Le date di assunzione e cessazione della sorgente restano fuori dal collegamento e non compaiono nella risposta.

Ogni voce di `decisions` richiede `action`: `unresolved` con `reason`, `create` con `name` e `reason`, oppure `link` con `id` e `revision`; `link` non chiede una motivazione. `create` risponde `409 WORKFORCE_PERSON_AMBIGUOUS` se esiste già una persona attiva con lo stesso nome normalizzato. Le decisioni richiedono che un owner abbia attivato la riconciliazione del cantiere: senza attivazione la risposta è `409 RECONCILIATION_DISABLED`. Se la riga di origine cambia dopo l’anteprima la richiesta risponde `409 RECONCILIATION_STALE`; se cambia la persona del registro scelta, l’esito del lotto è `conflicting` con codice `WORKFORCE_PERSON_CHANGED`. Ripetere lo stesso `batchId` con lo stesso contenuto restituisce la ricevuta precedente; un’occorrenza cambiata dopo la decisione richiede una nuova anteprima.

`apply` scrive il collegamento e una riga `workforce_person_link` nel registro di audit; `rollback` rimuove il collegamento. Il collegamento conserva numero di matricola e identificativo del dipendente come provenienza, senza chiave esterna verso la riga dipendente. Se un’importazione successiva elimina la riga dipendente, il collegamento resta conservato con la sua provenienza, la persona del registro non cambia e una nuova anteprima per quell’occorrenza risponde `404 RECONCILIATION_SOURCE_NOT_FOUND`. Se cambia l’identità di origine della riga, il collegamento non è più corrente, l’occorrenza torna da risolvere con i candidati proposti e la riga precedente resta nello storico. Il collegamento non modifica la riga dipendente: nome, impresa e ore restano quelli dell'importazione.

## Mappatura membro–dipendente

Il collegamento tra un membro del cantiere — un account con ruolo — e un dipendente dell'organico è una riga esplicita che dichiara l'owner, un membro e un dipendente alla volta: nessun confronto per nome o indirizzo e-mail, quindi una persona con lo stesso nome non viene mai collegata da sola. Solo l'owner legge e scrive; l'interfaccia non espone ancora i comandi. La mappatura alimenta oggi il filtro `own=1` dell'elenco di avanzamento (vedi [Avanzamento di cantiere](#avanzamento-di-cantiere)); l'interfaccia non espone né la mappatura né il filtro. Senza collegamento un membro non ha alcun perimetro di «proprie attività»: l'assenza è il comportamento predefinito, non un errore.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites/{siteId}/member-workforce-links` | owner | Elenco dei collegamenti del cantiere, con nome ed e-mail del membro e squadra derivata |
| PUT | `/api/sites/{siteId}/member-workforce-links/{memberId}` | owner | `{ employee_id }`: crea il collegamento del membro; un membro già collegato risponde 409, per cambiare impiegato si elimina e si ricrea |
| DELETE | `/api/sites/{siteId}/member-workforce-links/{memberId}` | owner | Rimuove il collegamento |

Il membro deve appartenere al cantiere: un membro di un altro cantiere risponde `404 MEMBER_NOT_FOUND`, non un divieto che confermerebbe l'altro sito. Un membro ha un solo collegamento e un dipendente risponde a un solo membro nello stesso cantiere: un secondo collegamento su uno dei due lati risponde `409 MEMBER_WORKFORCE_LINK_EXISTS`. Un membro o un collegamento inesistente risponde `404` (`MEMBER_NOT_FOUND`, `MEMBER_WORKFORCE_LINK_NOT_FOUND`).

La riga non ha chiave esterna verso il dipendente: una promozione HR che elimina la proiezione dell'organico conserva la mappatura come provenienza. La squadra non si copia: si legge dall'attribuzione dell'organico per lo stesso cantiere e dipendente, e i campi squadra valgono `null` quando la riga dipendente non esiste più o l'attribuzione memorizzata non corrisponde più all'identità e alla revisione correnti della sorgente. Ogni scrittura lascia una riga di audit con `entity_type` `member_workforce_link`; la voce non compare nelle letture del registro destinate a chi non è owner.

## Registro documenti

Il registro dei documenti del cantiere è un modulo stretto: ogni richiesta richiede l'accesso al modulo `documents`, concesso solo con la spunta esplicita in **Accessi per modulo**. Scrivono solo owner ed editor; il ruolo dimostrativo non scrive mai nel registro. Un documento o una revisione di un altro cantiere risponde `404 DOCUMENT_NOT_FOUND` o `404 DOCUMENT_REVISION_NOT_FOUND`, non «vietato».

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/documents?site_id=&limit=` | membro con `documents` | Elenco dei documenti più recenti, ognuno con tutte le revisioni e i metadati dei file. `limit` è un intero tra 1 e 500, predefinito 100. |
| POST | `/api/documents` | owner/editor con `documents` | `{ site_id, number, title, category, issuer }`; `number` è unico nel cantiere, `category` vale `drawing`, `procedure`, `instruction`, `report` o `other` |
| GET | `/api/documents/{id}` | membro con `documents` | Documento con revisioni dalla più recente e stato di ciascuna |
| POST | `/api/documents/{id}/revisions` | owner/editor con `documents` | `{ title?, note?, label?, supersedes_revision_id? }`; un titolo vuoto eredita il titolo del documento; `supersedes_revision_id` deve essere la revisione corrente |
| POST | `/api/documents/revisions/{id}/attachment` | owner/editor con `documents` | `{ filename, content_type, data_base64 }`; stesse regole del documento di un messaggio al cliente: 10 MiB, elenco chiuso di tipi, tipo ed estensione che devono coincidere |
| GET | `/api/documents/revisions/{id}/attachment` | membro con `documents` | Scarica il file della revisione |
| POST | `/api/documents/revisions/{id}/issue` | owner/editor con `documents` | `{ note? }`; emette la revisione |
| POST | `/api/documents/{id}/withdraw` | owner/editor con `documents` | `{ reason }` con almeno tre caratteri; il documento resta leggibile e rifiuta nuove revisioni |

Una revisione non si riscrive: lo stato (`draft`, `issued`, `superseded`) si deriva dagli eventi in sola aggiunta, e l'emissione registra chi l'ha fatta e quando senza toccare la riga della revisione né il file della revisione sostituita. L'emissione richiede un file (`409 DOCUMENT_REVISION_FILE_REQUIRED`) e vale solo per la revisione con sequenza più alta del documento (`409 DOCUMENT_REVISION_OUT_OF_ORDER`); una revisione già emessa risponde `409 DOCUMENT_REVISION_ALREADY_ISSUED`, e una modifica del file dopo l'emissione risponde `409 DOCUMENT_REVISION_FROZEN`. Un documento ritirato risponde `409 DOCUMENT_WITHDRAWN` a ogni nuova revisione, emissione o ritiro ripetuto. Un numero già usato nel cantiere risponde `409 DOCUMENT_NUMBER_EXISTS`, un'etichetta di revisione già usata nel documento `409 DOCUMENT_REVISION_LABEL_EXISTS`. I testi hanno limiti propri: numero 120, titolo 300, emittente 200, etichetta 60, note e motivo 2000 caratteri.

Il file di una revisione vive nella tabella degli allegati con `entity_type` `document_revision`: stessi byte nell'object store, stesso limite di 10 MiB e stesso elenco di tipi dei documenti dei messaggi al cliente, e si legge anche dalle rotte generali di [Allegati](#allegati). Il caricamento risponde `413 ATTACHMENT_TOO_LARGE` o `415 UNSUPPORTED_MEDIA_TYPE` come le altre scritture di allegati, e una revisione emessa non accetta né sostituzione né eliminazione del file.

L'elenco dei documenti non è paginato oltre `limit`: chiede il massimo del server chi vuole tutto, e una risposta troncata non si presenta come il registro intero.

Ogni revisione porta anche `issuedByName`, il nome di chi ha emesso la revisione (l'attore dell'evento di emissione, non chi l'ha preparata): resta `null` su una bozza e quando il nome non è più disponibile.

## Avanzamento di cantiere

Le voci di avanzamento importate dal sistema di cantiere sono visibili nella vista **Avanzamento**. I campi importati restano in sola lettura; il completamento degli step si registra dall'applicazione o via API.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/site-progress?site_id=&wbs_id=&include_descendants=true&own=` | membro | `wbs_id` filtra il nodo esatto per impostazione predefinita. `include_descendants=true` include anche i discendenti della gerarchia operativa. `own=1` restringe l'elenco al perimetro derivato di chi chiama (vedi sotto); `own=0` è il predefinito e copre tutto il cantiere. Un altro valore risponde `400 VALIDATION_ERROR`. `X-WBS-Scope` indica `all`, `exact` o `subtree`. `X-Total-Count` conta le voci nel perimetro. |
| GET | `/api/site-progress/{id}` | membro | Voce con `booked_hours` (somma delle ore registrate in app), `planned_hours` e gli step |
| PATCH | `/api/site-progress/{id}` | owner/editor | `{ planned_hours }`: aggiorna solo le ore pianificate |
| POST | `/api/site-progress/import` | owner | Promuove uno snapshot di avanzamento |
| GET | `/api/progress-types?site_id=` | membro | Tipi di avanzamento del cantiere |
| POST | `/api/progress-types` | owner | Crea un tipo; i pesi degli step devono sommare 100 |
| DELETE | `/api/progress-types/{id}` | owner | Elimina un tipo non assegnato |
| PATCH | `/api/site-progress/{id}/progress-type` | owner | Assegna o toglie un tipo (`progress_type_id`) |
| PUT | `/api/site-progress/{id}/steps` | owner/editor | `{ steps: [{ step_id, percent }] }`; aggiunge una registrazione allo storico |
| GET | `/api/site-progress/{id}/declarations` | membro nel perimetro | Dichiarazione aperta della voce; fuori dal perimetro risponde `404` |
| POST | `/api/site-progress/{id}/declarations` | owner/editor/site_manager/supervisor/verifier | `{ percent, note?, version? }`; `version` è obbligatoria per ridichiarare e una versione superata o assente risponde `409 PROGRESS_DECLARATION_CONFLICT` |
| POST | `/api/site-progress/declarations/{id}/reconcile` | owner/editor/site_manager | `{ decision: "verified"\|"rejected", verified_percent?, note?, version }`; l'autore non può mai riconciliare la propria dichiarazione |
| GET | `/api/site-progress/declarations/{id}/events` | membro nel perimetro | Storico in sola aggiunta: `declared`, `redeclared`, `verified`, `rejected` |
| GET | `/api/progress/curve?site_id=&from=&to=` | membro con `progress` | Curva per sezione, per giorno di calendario |

Ogni voce riporta descrizione, area PLC, sezione, avanzamento e avanzamento pianificato, scostamento, assegnatario, date pianificate ed effettive, ritardo atteso, `planned_hours`, `booked_hours` e i contrassegni `has_files`, `has_notes`, `has_deviations`. Quando la voce è collegata a un nodo WBS, la risposta include anche `wbs_code` e `wbs_description` del nodo; senza collegamento i due campi sono `null`. Il collegamento alla voce WBS avviene solo quando area PLC e sezione individuano **un solo** nodo; in tutti gli altri casi la voce resta senza collegamento. `planned_hours` è un numero o `null`; se è `null`, l'earned value usa le ore del nodo WBS collegato, quando presenti.

Con `own=1` l'elenco si restringe al perimetro «proprie attività» di chi chiama. Il perimetro non si archivia: si deriva alla lettura dal collegamento membro–dipendente dichiarato dall'owner e dalla squadra che l'organico attribuisce al dipendente, e contiene le voci di avanzamento il cui nodo WBS ha un'attività del cantiere ancora assegnata a quella squadra (assegnazione valida e modulo attività con riconciliazione adottata, squadra non archiviata). Il perimetro si compone con i filtri `site_id` e `wbs_id`: sono un vincolo in più, non una query separata. Il comportamento è a chiusura difettosa: senza collegamento, con il dipendente sparito dall'organico, senza squadra o con la squadra archiviata la lista è vuota, mai «tutto il cantiere». Un cambio squadra o un'assegnazione chiusa cambia il perimetro alla lettura successiva, senza copie da allineare. Il filtro agisce solo in lettura dell'elenco e del conteggio: la lettura del dettaglio e le scritture (ore pianificate, step, dichiarazioni) non sono filtrate.

L'elenco e il dettaglio delle voci restituiscono anche i campi di verifica. I conteggi riguardano lo stesso cantiere e lo stesso nodo WBS della voce e valgono `0` per una voce senza nodo.

- `verification_open_tasks` conta le attività con stato `to_verify`.
- `verification_conflict` vale `true` quando il valore effettivo `progress_pct` è esattamente `100` e `verification_open_tasks` è maggiore di `0`.
- `open_verifications` è il conteggio precedente, che include anche le attività con `acceptance_state = 'declared'`.

Il conflitto dipende dallo stato `to_verify`: un'accettazione formale (`acceptance_state = 'accepted'`) è un dato separato e non è il criterio dell'avviso. `open_verifications` non è un conteggio delle accettazioni formali.

Un tipo di avanzamento è un elenco di step con un peso. La somma dei pesi deve essere **100**, altrimenti la creazione è rifiutata con `WEIGHTS_NOT_100`. Se una voce ha un tipo assegnato, l'avanzamento restituito è `computed` (media pesata degli step); senza step registrati vale `0`, non il valore importato. Ogni `PUT` inserisce una riga in `progress_entries`: lo storico non viene riscritto e le curve si calcolano da lì.

`GET /api/progress/curve` raggruppa le registrazioni e le date pianificate con orario per giorno di calendario nel fuso del cantiere. Un valore salvato come sola data conserva il giorno originario. Se `to` è omesso, l'intervallo termina alla data locale corrente. Se `from` è omesso, l'intervallo copre 90 giorni inclusi gli estremi. L'intervallo può coprire fino a 400 giorni. I limiti si indicano in formato `YYYY-MM-DD`.

`PATCH /api/site-progress/{id}` accetta solo `{ planned_hours }`, con un numero tra **0** e **1000000** oppure `null` per tornare alle ore del nodo WBS. Qualsiasi altro campo è rifiutato con `VALIDATION_ERROR`; l'accesso è riservato a owner ed editor del cantiere.

La dichiarazione di avanzamento resta distinta dal valore importato e dalla verifica: dichiarato e verificato hanno autore, istante e nota propri, e nessuna scrittura tocca l'avanzamento importato né quello pianificato. Esiste una sola dichiarazione per voce e la lettura restituisce al massimo una riga, con i nomi di chi ha dichiarato e di chi ha verificato. Una nuova dichiarazione riporta lo stato a `declared` e azzera la verifica precedente, perché i nuovi numeri non sono stati verificati. Ogni nota è al massimo 2000 caratteri. La riconciliazione accetta `decision` `verified` con `verified_percent` obbligatorio (0–100) oppure `rejected`, che non ammette `verified_percent` e richiede una `note` di almeno tre caratteri: il rifiuto non conserva chi l'ha dato né una percentuale, autore, istante e motivo restano solo nella cronologia. Una dichiarazione la cui voce è stata ritirata da un'importazione resta leggibile con la sua cronologia, ma una verifica risponde `409 PROGRESS_DECLARATION_ITEM_RETIRED`, e una scrittura fuori dal perimetro «proprie attività» risponde `403 PROGRESS_DECLARATION_OUTSIDE_PERIMETER`. La cronologia (`events`) ordina gli eventi per versione, ciascuno con percentuale di partenza e di arrivo, autore, istante, nota e versione.

`GET /api/site-progress/status?site_id=&stagnation_days=` deriva, per ogni voce del cantiere, lo stato della dichiarazione senza una colonna di stato: `undeclared`, `declared`, `verified` o `rejected`, con `stagnating: true` quando una voce dichiarata o respinta non si muove da più giorni del parametro `stagnation_days` (predefinito 14, non negativo). Una voce verificata non risulta mai ferma, perché la verifica è una decisione che la chiude. La risposta porta percentuale dichiarata, percentuale verificata, percentuale consolidata — la verificata solo quando la versione corrente è verificata, altrimenti la dichiarata —, autore e istante della dichiarazione e della verifica, versione e istante dell'ultima attività. Le letture seguono gli stessi perimetri delle dichiarazioni: owner, editor e site manager leggono tutto il cantiere, gli altri ruoli solo le voci nel perimetro «proprie attività», e una voce fuori perimetro risponde `404` come se non esistesse. È una lettura: l'endpoint non scrive alcuno stato.

## Deviazioni

Le deviazioni nascono dall'import di pianificazione e l'interfaccia le consulta in sola lettura. Sulla proiezione importata lavora un workflow interno che separa la dichiarazione del lavoro completato dalla verifica indipendente: lo stato effettivo è `workflow_status` quando esiste, altrimenti lo stato di origine (`imported_status` nella risposta), e le scritture interne non riscrivono mai i valori importati.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/deviations?site_id=&status=&priority=` | membro | Elenco per cantiere, con filtri opzionali |
| POST | `/api/deviations` | owner/editor | Crea una deviazione: `{ site_id, title, problem_description?, priority?, assigned_to?, due_date? }` |
| GET | `/api/deviations/{id}` | membro | Dettaglio con i collegamenti espliciti (`links`) |
| POST | `/api/deviations/import` | owner | Promuove uno snapshot deviazioni |
| POST | `/api/deviations/{id}/transition` | vedi sotto | Cambio di stato interno |
| GET | `/api/deviations/{id}/due-date` | membro | Scadenza originale e corrente, date di dichiarazione e chiusura, proroghe |
| POST | `/api/deviations/{id}/due-date/extensions` | owner/editor o membro | `{ due_date, reason }`: proroga formale o impegno informale |
| GET | `/api/deviations/{id}/aging?site_id=` | membro | Giorni di ritardo sulla scadenza corrente |
| GET | `/api/deviations/reconciliation?site_id=` | membro | Controlli sulle date del cantiere |

Gli stati ammessi sono `open`, `approved`, `in_progress`, `work_completed`, `closed`, `rejected`. Uno stato di origine sconosciuto o assente resta vuoto (`null`) e viene contato nell'import: non viene mai interpretato come `open`. I collegamenti puntano a `site_progress_item`, `work_day`, `task` o `diary`; l'import non li crea e non li elimina da solo.

Le transizioni interne seguono il grafo: da `open` verso `approved` (approva), `in_progress` (avvia) o `rejected` (rifiuta); da `approved` verso `in_progress` o `rejected`; da `in_progress` a `work_completed` con la dichiarazione del lavoro; da `work_completed` a `closed` con la verifica, o indietro a `in_progress`; da `closed` e da `rejected` si torna a `in_progress` con la riapertura. Approvare, avviare e dichiarare è riservato a owner ed editor; verificare, rifiutare e riaprire a owner e verificatori. Chi ha dichiarato il lavoro completato non può verificare né respingere la stessa deviazione. `note` è obbligatoria per dichiarazione, verifica e rifiuto, `reason` per la riapertura; il corpo accetta `{ to, note?, reason? }`. La dichiarazione registra `declared_completed_date`, la chiusura verificata registra `internal_closed_date`: sono due fatti distinti, e `closed_date` resta il valore importato, mai riscritto. Una transizione eseguita su uno stato cambiato nel frattempo risponde `409 INVALID_TRANSITION`.

La creazione via API richiede il modulo `deviations` e il ruolo owner o editor. `due_date` è facoltativa: se manca, la scadenza è il giorno corrente nel fuso del cantiere più il riferimento del cantiere `deviation_due_days` in giorni di calendario, un intero da 0 a 365 impostabile con `PATCH /api/sites/{id}` (0 significa: la deviazione scade lo stesso giorno). Una data esplicita vince sempre sul riferimento. La risposta è `201`, con la riga creata e `due_day`, il giorno di calendario risolto.

Le scadenze sono date di calendario (`YYYY-MM-DD`), non istanti: il server le conserva come mezzogiorno locale del cantiere, così un cambio di ora legale non sposta il giorno, e `due_date_day` conserva il giorno esplicito anche se il fuso del cantiere cambia dopo. Non esiste calendario lavorativo: sabato, domenica e festivi contano come gli altri giorni. La scadenza corrente vive su `due_date`; quella originale si ricava dal primo movimento del registro proroghe e non viene mai riscritta. Ogni proroga scrive una riga in sola aggiunta con data di partenza, data proposta, motivo obbligatorio, autore e istante: una proroga di owner o editor è autorizzata, sposta la scadenza corrente e scrive un evento di audit; un altro membro con accesso al modulo può registrare un impegno informale, che resta nello storico con `authorised: false` senza spostare la scadenza. Una proroga senza motivo è rifiutata con `400 VALIDATION_ERROR` e non scrive nulla. Le importazioni successive aggiornano la proiezione di origine ma non sovrascrivono una scadenza prorogata internamente. `GET /api/deviations/{id}/due-date` restituisce `original_due_date`, `current_due_date`, `declared_completed_date`, `closed_date` (chiusura interna), `source_closed_date` (importata) e la `history` ordinata per istante e identificativo, con il nome dell'autore.

`GET /api/deviations/{id}/aging?site_id=` calcola `days_overdue` a ogni chiamata dalla scadenza corrente e dal giorno corrente nel fuso del cantiere: è positivo solo dopo la scadenza, vale `0` altrimenti, e nessun contatore è memorizzato, quindi un cambio di fuso o una lettura successiva non restituiscono un valore stantio. Il dato è descrittivo: non attribuisce colpe né decide se un impegno informale è stato rispettato.

`GET /api/deviations/reconciliation` restituisce `counts` e `items`. `counts` contiene i due controlli — `closed_without_date` e `close_before_approval` — e `items` una riga per segnalazione, con `kind`, `id`, `deviation_no`, `title`, `official_status` e `disagreement_days`. Serve l'accesso al modulo `deviations` e `site_id` è obbligatorio: se manca o non è un UUID la risposta è `400 VALIDATION_ERROR`. I controlli confrontano le date ufficiali importate e non guardano gli stati interni; `disagreement_days` resta `null` quando la distanza non è calcolabile.

## Comunicazioni al cliente

Le comunicazioni al cliente sono messaggi formali registrati sul cantiere: oggetto, corpo in testo semplice, lingua, destinatari con ruolo (a, cc, ccn) e un riferimento libero all'attività del cantiere. La vista **Comunicazione cliente** dell'interfaccia copre elenco, composizione, revisione, approvazione e invio (vedi [Comunicazione cliente](../../moduli/comunicazione-cliente/)); il documento allegato e i modelli di testo restano solo via API. La funzione non ha una chiave di modulo: autorizza per ruolo di cantiere, tutti i membri leggono, owner ed editor scrivono, inviano e annullano.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites/{siteId}/client-messages` | membro | Elenco per cantiere, dal più recente |
| POST | `/api/sites/{siteId}/client-messages` | owner/editor | Crea un messaggio in stato bozza |
| GET | `/api/sites/{siteId}/client-messages/{id}` | membro | Dettaglio con stato e riepilogo di consegna |
| PATCH | `/api/sites/{siteId}/client-messages/{id}` | owner/editor | Aggiornamento parziale; sostituisce l'insieme dei destinatari |
| DELETE | `/api/sites/{siteId}/client-messages/{id}` | owner/editor, solo owner se annullato | Elimina il messaggio e la sua cronologia |
| POST | `/api/sites/{siteId}/client-messages/{id}/transition` | vedi sotto | `{ to, note?, version? }`: cambio di stato del ciclo di revisione |
| POST | `/api/sites/{siteId}/client-messages/{id}/send` | owner/editor | `{ version? }` opzionale: invia un messaggio approvato, una volta sola |
| POST | `/api/sites/{siteId}/client-messages/{id}/retry` | owner/editor | `{ version? }` opzionale: ritenta solo i destinatari la cui consegna è stata rifiutata |
| GET | `/api/sites/{siteId}/client-messages/{id}/events` | membro | Cronologia degli stati, dalla più antica |
| GET | `/api/sites/{siteId}/client-messages/{id}/deliveries` | membro | Riepilogo di consegna ed esito per ciascun destinatario |
| POST | `/api/sites/{siteId}/client-messages/{id}/attachment` | owner/editor | Carica il documento del messaggio (base64); solo in bozza o respinto |
| GET | `/api/sites/{siteId}/client-messages/{id}/attachment` | membro | Scarica il documento |
| DELETE | `/api/sites/{siteId}/client-messages/{id}/attachment` | owner/editor | Rimuove il documento; solo in bozza o respinto |
| GET | `/api/sites/{siteId}/client-message-templates` | membro | Modelli del cantiere, predefiniti sotto le sovrascritture |
| PUT | `/api/sites/{siteId}/client-message-templates` | owner/editor | `{ code, locale, subject, body }`: crea o sostituisce un modello del cantiere |

Il ciclo di revisione parte da `draft` e ammette solo queste transizioni: da `draft` a `in_review` (owner/editor), da `in_review` a `approved` (solo owner), da `in_review` a `rejected` (solo owner, con nota di almeno 3 caratteri), da `rejected` di nuovo a `draft` (owner/editor, per la riscrittura), da `draft`, `in_review` o `rejected` a `cancelled` (owner/editor). Un editor non può approvare: chi rivede non è un delegato dell'autore. Ogni transizione appone una riga nella cronologia del messaggio e scrive la propria voce di audit nella stessa transazione; una transizione eseguita su uno stato cambiato nel frattempo risponde `409 CLIENT_MESSAGE_TRANSITION`.

Un messaggio approvato è congelato: nessuna transizione ne esce, modificarlo o eliminarlo risponde `409 CLIENT_MESSAGE_LOCKED`. Un cambiamento significa un messaggio nuovo. In `in_review` le modifiche sono rifiute con lo stesso codice, perché chi rivede deve vedere esattamente ciò che è stato messo in revisione, destinatari compresi.

L'invio richiede lo stato `approved` e avviene una volta sola: il primo chiamante che ottiene la presa in carico vince, il secondo riceve `409 CLIENT_MESSAGE_ALREADY_SENT`. La consegna è un messaggio per destinatario, così un indirizzo in ccn non compare mai negli header degli altri. L'esito si registra per ciascun destinatario: `accepted` (il servizio di posta ha accettato il messaggio), `unknown` (l'accettazione non è dimostrabile) o `rejected` (rifiutato) con il codice in `last_delivery_error`; `delivered_at` è scritto solo per un destinatario accettato. Il riepilogo del messaggio è `accepted` solo se lo sono tutti: un esito misto resta `rejected` a livello di messaggio, mentre le righe dei destinatari dicono quali indirizzi sono passati. Il messaggio inviato con esito `rejected` o `unknown` non è un errore HTTP: la risposta è `200` con l'esito registrato. Non esiste un tentativo successivo: una consegna rifiutata o sconosciuta chiude il messaggio, e un processo interrotto dopo la presa in carico lascia il messaggio in `sending`, né inviato né reinviabile. Un rimbalzo successivo all'accettazione non è tracciato: l'esito registra ciò che il servizio di posta ha accettato, non ciò che la casella ha ricevuto.

I modelli di testo sono per cantiere e per lingua (`progress_update` e `deviation_notice` hanno testi predefiniti in italiano e inglese); un segnaposto senza valore resta visibile nel testo invece di sparire. La rendicontazione della consegna non è una conferma della lettura: registra l'accettazione del trasporto, non l'approvazione di una persona.

Un messaggio porta **un solo documento**, e solo finché è in bozza o respinto: con l'invio in revisione, l'approvazione o l'annullamento il documento si blocca insieme al messaggio e una scrittura risponde `409 CLIENT_MESSAGE_LOCKED`. Caricamento e rimozione sono a owner ed editor; la lettura a tutti i membri del cantiere, anche dopo l'approvazione. Il limite è **10 MiB** con un elenco chiuso di tipi dichiarati: PDF, immagini raster (png, jpeg, gif, webp, tiff, bmp), testo normale, csv e tsv, documenti Office (doc, docx, xls, xlsx, ppt, pptx), OpenDocument (odt, ods, odp) e rtf. Eseguibili, archivi compressi e SVG non sono ammessi, e il tipo dichiarato deve coincidere con l'estensione del nome del file: una discrepanza risponde `415 UNSUPPORTED_MEDIA_TYPE`, un file troppo grande `413 ATTACHMENT_TOO_LARGE`. Un secondo caricamento sostituisce il primo nella stessa transazione e i byte del documento sostituito si cancellano solo dopo il commit. Se una revisione pubblicata o sostituita del fascicolo di consegna referenzia il documento, la sostituzione o l'eliminazione del messaggio rispondono `409 HANDOVER_REVISION_IN_USE` e il file resta leggibile. Il caricamento avanza la `version` del messaggio — il documento è parte di ciò che il revisore approva — e la risposta porta la `message_version` da usare per le scritture successive. Il documento fa parte della traccia del messaggio: il caricamento scrive una voce di audit sul messaggio e ogni download una lettura. Lo stesso allegato si legge anche dalle rotte generali di [Allegati](#allegati) con `entity_type=client_message`; provenienza e collegamenti di evidenza non si applicano.

Errori principali: `404 MESSAGE_NOT_FOUND` per un messaggio inesistente o di un altro cantiere, `409 CLIENT_MESSAGE_LOCKED` per una scrittura che lo stato congela, `409 CLIENT_MESSAGE_TRANSITION` per una transizione non ammessa, `409 CLIENT_MESSAGE_NOT_APPROVED` per un invio prima dell'approvazione, `409 CLIENT_MESSAGE_ALREADY_SENT` e `409 CLIENT_MESSAGE_DELIVERY_CONFLICT` per un secondo invio o una presa in carico di un altro mittente, `409 MESSAGE_CONFLICT` per una `version` superata, `503 MAIL_NOT_CONFIGURED` quando il server non ha un servizio di posta configurato (rifiuto prima della presa in carico). Un `site_id` nel corpo che non corrisponde al percorso risponde `400 VALIDATION_ERROR` prima di toccare il messaggio.

## Registro corrispondenze

Il registro corrispondenze tiene le comunicazioni formali del cantiere: RFI, istruzioni, comunicazioni, lettere e trasmittali, in entrata o in uscita. Una trasmissione è un fatto registrato — canale, istante della registrazione, momento effettivo facoltativo dichiarato da chi registra — non una dichiarazione che qualcosa sia arrivato alla controparte: nessuna rotta invia posta. Tutte le rotte richiedono il modulo `documents`; scrivono solo owner ed editor, la lettura spetta a ogni membro con il modulo. La scrittura è solo online: il client non accoda queste operazioni offline.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/correspondence?site_id=&kind=&status=&due=&limit=&now=&due_soon_days=` | membro con `documents` | Elenco dal più recente. `kind` è uno di `rfi`, `instruction`, `notice`, `letter`, `transmittal`; `status` uno di `open`, `answered`, `closed`, `cancelled`. `due=overdue` o `due=due_soon` filtra le voci aperte che richiedono risposta (finestra `due_soon_days`, 7 per impostazione predefinita, fino a 365); `now` sposta il giorno di riferimento nei test. `limit` va da 1 a **500** (predefinito 100) e la risposta resta un array, senza intestazioni di paginazione: oltre la pagina l'elenco è dichiaratamente parziale. |
| POST | `/api/correspondence` | owner/editor | Registra una voce: `{ site_id, kind, number, subject, direction, counterparty, response_required, body?, due_date?, document_revision_id?, amends_correspondence_id?, recipients? }`. `recipients` è un elenco di `{ kind: "to"\|"cc", name, email? }`; un trasmittale richiede almeno un destinatario `to`. `due_date` è una data di calendario `YYYY-MM-DD`; `document_revision_id` deve essere una revisione già emessa del cantiere. `amends_correspondence_id` collega una voce alla precedente che integra. La creazione scrive il primo evento `recorded`. Un numero duplicato per lo stesso tipo risponde `409 CORRESPONDENCE_NUMBER_EXISTS`. |
| GET | `/api/correspondence/{id}` | membro con `documents` | Dettaglio con destinatari, documenti elencati, eventi, istantanee e allegati. Un elemento di un altro cantiere risponde `404`. |
| PATCH | `/api/correspondence/{id}` | owner/editor | Modifica la testa: `{ version, subject?, body?, counterparty?, due_date?, response_required? }`. Ammessa solo prima della prima trasmissione e fuori dagli stati terminali: altrimenti `409 CORRESPONDENCE_ALREADY_TRANSMITTED` o `409 CORRESPONDENCE_LOCKED`. Una `version` superata risponde `409 CORRESPONDENCE_CONFLICT`. |
| POST | `/api/correspondence/{id}/events` | owner/editor | `{ event, version, channel?, effective_at?, note? }`. `event` è `transmitted`, `answered`, `closed` o `cancelled`. `transmitted` richiede `channel` (`email`, `pec`, `portal`, `handover`, `post`, `other`), avviene una sola volta e scrive l'istantanea immutabile; `answered` è ammesso solo se `response_required` è attivo e lo stato è `open`; `cancelled` richiede una `note` di almeno 3 caratteri. `effective_at` è un istante ISO **con fuso esplicito** (per esempio `2026-01-31T09:30+01:00`), normalizzato a UTC: un valore senza fuso risponde `400 VALIDATION_ERROR`. |
| POST | `/api/correspondence/{id}/transmittal-items` | owner/editor | Solo su un trasmittale (`409 CORRESPONDENCE_NOT_TRANSMITTAL` altrove): `{ version, items }` con `items` uguale a un elenco di `document_revision_id` (UUID, o oggetti `{ document_revision_id }`). L'elenco si riscrive per intero; ogni revisione deve esistere ed essere già emessa nel cantiere (`409 CORRESPONDENCE_REVISION_NOT_ISSUED`), i duplicati rispondono `400`. |
| POST | `/api/correspondence/{id}/attachment` | owner/editor | Carica un allegato con `Idempotency-Key`, come per le revisioni dei documenti. Ammesso solo prima della trasmissione e fuori dagli stati terminali. Limite **10 MiB**, tipi ammessi come per i documenti. |
| GET | `/api/correspondence/{id}/attachments/{attachmentId}` | membro con `documents` | Scarica un allegato. |
| DELETE | `/api/correspondence/{id}/attachments/{attachmentId}` | owner/editor | Elimina un allegato; bloccato dopo la trasmissione o la chiusura. |

La testa di una voce è modificabile solo fino alla prima trasmissione o chiusura: eventi e istantanee sono in sola aggiunta, e l'istantanea scritta con la trasmissione — contenuto, destinatari, elenco ordinato dei documenti trasmessi e manifest degli allegati — è immutabile, con il suo `snapshot_hash`. Un'integrazione successiva è una nuova voce collegata tramite `amends_correspondence_id`, mai una riscrittura. Ogni scrittura porta la `version` letta e una superata risponde `409 CORRESPONDENCE_CONFLICT`: nessuna sovrascrittura. La cronologia distingue `recorded_at`, scritto dal server, da `effective_at`, dichiarato da chi registra: un valore antidatato non riscrive mai la registrazione. Ogni azione scrive una voce di audit (`correspondence`, `correspondence_snapshot`, `correspondence_transmittal_item`); un elemento di un altro cantiere risponde sempre `404`, non `403`.

## Registro NCR

Il registro NCR tiene le non conformità di cantiere rispetto a quanto richiesto. Quattro fatti restano distinti: registrare una risposta, accettarla, verificare la risoluzione e chiudere il rapporto. Accettare una risposta non è verificare che i lavori siano stati corretti, e chiudere un NCR non è un'accettazione contrattuale delle opere. Tutte le rotte richiedono il modulo `quality`, spento per impostazione predefinita; scrivono solo owner ed editor — il ruolo dimostrativo è escluso — e l'accettazione, il rifiuto e la verifica della risoluzione richiedono il permesso di verifica: owner ed editor lo hanno sempre, gli altri ruoli quando vantano la capacità `verify` dei modelli di ruolo.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/quality/ncrs?site_id=&status=&severity=&place_id=&asset_id=&limit=` | membro con `quality` | Elenco dal più recente. `status` è uno di `draft`, `issued`, `response_recorded`, `response_accepted`, `resolution_verified`, `closed`, `cancelled`; `severity` uno di `low`, `medium`, `high`, `critical`. `limit` va da 1 a **500** (predefinito 100). |
| POST | `/api/quality/ncrs` | owner/editor con `quality` | Crea una bozza: `{ site_id, title, description, severity, source?, external_reference?, place_id?, asset_id?, responsible_company_id? , responsible_company_name?, document_revision_id? }`. `source` vale `internal` (predefinito), `external`, `client` o `audit`. L'impresa responsabile è un'impresa del registro oppure, in sua assenza, un nome libero obbligatorio; il nome scritto è l'istantanea all'atto e non viene riscritto. `document_revision_id` deve essere una revisione già emessa del cantiere. Il numero è progressivo per cantiere, allocato in modo atomico, con numero visibile `NCR-0001`; una collisione risponde `409 QUALITY_NCR_NUMBER_EXISTS`. Un luogo o un asset inesistenti rispondono `404`. |
| GET | `/api/quality/ncrs/{id}` | membro con `quality` | Dettaglio con risposte, eventi e allegati. Un NCR di un altro cantiere risponde `404`. |
| PATCH | `/api/quality/ncrs/{id}` | owner/editor con `quality` | Modifica la bozza: `{ version, title?, description?, severity?, source?, external_reference?, place_id?, asset_id?, responsible_company_id?/responsible_company_name?, document_revision_id? }`. Ammessa solo sullo stato `draft`: altrove `409 QUALITY_NCR_LOCKED`. Una `version` superata risponde `409 QUALITY_NCR_CONFLICT`. |
| POST | `/api/quality/ncrs/{id}/events` | owner/editor; gli eventi di verifica richiedono il permesso di verifica | `{ event, version, note?, ... }`. `event` è `issued`, `response_recorded`, `response_accepted`, `response_rejected`, `resolution_verified`, `closed` o `cancelled`. `issued` richiede titolo, descrizione, gravità e impresa responsabile (`409 QUALITY_NCR_INCOMPLETE` altrove). `response_recorded` registra una risposta immutabile con `disposition` (`rework`, `repair`, `replace`, `reject`, `use_as_is`, `other`) e nota obbligatoria; `use_as_is` richiede anche `technical_authorization_ref`. `response_accepted` e `response_rejected` richiedono il permesso di verifica e agiscono sulla risposta corrente: l'autore di una risposta non la accetta (`409 QUALITY_NCR_SELF_ACCEPT`), un rifiuto la lascia in storia e riporta la testa a `issued`, così la risposta corretta prende la sequenza successiva. `resolution_verified` richiede almeno un allegato di evidenza (`409 QUALITY_NCR_EVIDENCE_REQUIRED`), `resolution_evidence_note` e l'autore della risposta accettata non può verificare (`409 QUALITY_NCR_SELF_VERIFY`). `closed` segue la verifica ed è riservato a chi scrive; `cancelled` è ammesso fuori dagli stati terminali e richiede una nota. |
| GET | `/api/quality/ncrs/{id}/responses` | membro con `quality` | Elenco delle risposte con la loro sequenza. |
| POST | `/api/quality/ncrs/{id}/attachment` | owner/editor con `quality` | Carica un allegato con `Idempotency-Key`, come per le revisioni dei documenti. Limite **10 MiB**, tipi ammessi come per i documenti. Rifiutato dalla verifica della risoluzione in poi con `409 QUALITY_NCR_EVIDENCE_FROZEN`: l'evidenza è congelata. Ogni caricamento avanza la versione dell'NCR. |
| GET | `/api/quality/ncrs/{id}/attachments/{attachmentId}` | membro con `quality` | Scarica un allegato, anche dopo la chiusura. |
| DELETE | `/api/quality/ncrs/{id}/attachments/{attachmentId}` | owner/editor con `quality` | Elimina un allegato; bloccato dalla verifica della risoluzione in poi con `409 QUALITY_NCR_EVIDENCE_FROZEN`. |

Gli eventi sono in sola aggiunta e portano autore, istante e versione del rapporto; ogni atto scrive una riga di audit. Un elemento di un altro cantiere risponde sempre `404`, non `403`.

## Registro WIR

Il registro WIR (*work inspection request*, richiesta di ispezione dei lavori) chiede l'ispezione di un'opera e ne registra l'esito. Non è una dichiarazione di avanzamento né un'accettazione contrattuale: la richiesta nomina il luogo ispezionato e, quando la specifica conta, la revisione emessa del documento che descrive l'opera. L'ispezione è un atto separato, compiuto da un'altra persona: chi richiede non può ispezionare la propria richiesta. La voce **Richieste di ispezione (WIR)** dell'interfaccia espone elenco, creazione, dettaglio, ispezione, chiusura e annullamento; le rotte restano quelle sotto.

Tutte le rotte richiedono il modulo `quality`, spento per impostazione predefinita. Creazione, chiusura e annullamento spettano a owner, editor e site manager; l'ispezione richiede il permesso di verifica (owner ed editor lo hanno sempre, gli altri ruoli quando vantano la capacità `verify`), mentre i file restano riservati a owner ed editor.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/quality/wirs?site_id=&status=&place_id=&limit=` | membro con `quality` | Elenco dal più recente. `status` è uno di `requested`, `passed`, `failed`, `closed`, `cancelled`; `place_id` filtra per luogo. `limit` va da 1 a **500** (predefinito 100). |
| POST | `/api/quality/wirs` | owner/editor/site manager con `quality` | Crea la richiesta: `{ site_id, title, description, place_id, external_reference?, asset_id?, document_revision_id?, itp_point_code?, itp_point_id?, supersedes_wir_id? }`. `place_id` è obbligatorio (400 senza, `404 QUALITY_WIR_PLACE_NOT_FOUND` se il luogo non esiste). `document_revision_id` deve essere una revisione già emessa del cantiere (`409 QUALITY_WIR_REVISION_NOT_ISSUED` altrimenti). `itp_point_code` è testo libero, registrato così com'è; `itp_point_id` collega la WIR a un punto ITP dello stesso cantiere (`404 QUALITY_WIR_ITP_POINT_NOT_FOUND`, `409 QUALITY_WIR_ITP_POINT_MISMATCH` se luogo o revisione non corrispondono a quelli del punto) e alimenta la sua proiezione `wirs` e il rilascio dell'hold. Il numero è progressivo per cantiere, allocato in modo atomico, con numero visibile `WIR-0001`; una collisione risponde `409 QUALITY_WIR_NUMBER_EXISTS`. Una revisione o un WIR sostituito di un altro cantiere rispondono `404`. |
| GET | `/api/quality/wirs/{id}` | membro con `quality` | Dettaglio con eventi e allegati. Un WIR di un altro cantiere risponde `404`. |
| POST | `/api/quality/wirs/{id}/events` | `inspected`: permesso di verifica; `closed` e `cancelled`: owner/editor/site manager | `{ event, version, note?, outcome? }`. `event` è `inspected`, `closed` o `cancelled` — `requested` si scrive solo alla creazione (`409 QUALITY_WIR_TRANSITION` altrimenti). `inspected` esige `outcome` (`passed` o `failed`) e una nota; un esito negativo richiede un motivo di almeno 3 caratteri e può collegare `quality_ncr_id`, un NCR dello stesso cantiere non annullato (`409 QUALITY_WIR_NCR_INVALID` altrimenti). Chi ha richiesto non può ispezionare la propria richiesta (`409 QUALITY_WIR_SELF_INSPECT`). `closed` è ammesso solo da `passed`. `cancelled` è ammesso solo da `requested` — dopo l'ispezione il fascicolo è prova — e richiede una nota. Una `version` superata risponde `409 QUALITY_WIR_CONFLICT`. |
| POST | `/api/quality/wirs/{id}/attachment` | owner/editor con `quality` | Carica un allegato con `Idempotency-Key`, come per il registro NCR. Limite **10 MiB**, tipi ammessi come per i documenti. Ammesso solo finché la richiesta è `requested`: dopo l'ispezione `409 QUALITY_WIR_EVIDENCE_FROZEN`. Ogni caricamento o eliminazione avanza la versione del WIR. |
| GET | `/api/quality/wirs/{id}/attachments/{attachmentId}` | membro con `quality` | Scarica un allegato, anche dopo l'ispezione. |
| DELETE | `/api/quality/wirs/{id}/attachments/{attachmentId}` | owner/editor con `quality` | Elimina un allegato; solo finché la richiesta è `requested`, altrimenti `409 QUALITY_WIR_EVIDENCE_FROZEN`. |

Gli eventi sono in sola aggiunta e portano autore, istante e versione della richiesta; ogni atto scrive una riga di audit. Un WIR di un altro cantiere risponde sempre `404`, non `403`.

## Punti ITP (Inspection and Test Plan)

I **punti ITP** sono il registro dei punti di ispezione e prova del cantiere: `hold` (bloccanti) e `witness` (presenza). Tutte le rotte richiedono il modulo `quality`, spento per impostazione predefinita. Leggono tutti i membri del cantiere con il modulo; creano e modificano owner, editor e site manager. Verifica, rifiuto, rilascio e rinuncia richiedono il permesso di verifica (owner ed editor lo hanno sempre, gli altri ruoli quando vantano la capacità `verify`) e una persona diversa dal creatore (`403 ITP_POINT_CREATOR_EXCLUDED`). Un punto o un evento di un altro cantiere risponde `404 ITP_POINT_NOT_FOUND`.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/quality/itp-points?site_id=&status=&type=&site_progress_item_id=&limit=` | membro con `quality` | Elenco dal più recente. Accetta anche `siteId` e `siteProgressItemId`. `status` è uno di `planned`, `ready`, `verified`, `released`, `rejected`; `type` è `hold` o `witness`. `limit` va da 1 a **500** (predefinito 100). |
| POST | `/api/quality/itp-points` | owner/editor/site manager con `quality` | Crea un punto: `{ site_id, code, type, title, acceptance_criteria, site_progress_item_id?, place_id?, document_revision_id? }`. `code` e `title` arrivano a 120 e 300 caratteri, `acceptance_criteria` a 20000. Per un `hold` `site_progress_item_id` è obbligatorio; per un `witness` è facoltativo. Il luogo deve essere attivo e dello stesso cantiere; la revisione di documento deve esistere nello stesso cantiere. Il punto nasce `planned`, versione 1. |
| GET | `/api/quality/itp-points/{id}` | membro con `quality` | Dettaglio con `events` in ordine di versione e `wirs` collegate (proiezione in sola lettura, con stato e istanti). |
| PATCH | `/api/quality/itp-points/{id}` | owner/editor/site manager con `quality` | `{ version, code?, title?, acceptance_criteria?, place_id?, document_revision_id? }`. Modifica solo un punto `planned` (`409 ITP_POINT_LOCKED` altrimenti) e non permette di cambiare `site_id`, `type`, `status` o `site_progress_item_id` (`409 ITP_POINT_LINK_IMMUTABLE` per quest'ultimo). Se il punto ha WIR collegate, luogo e revisione non si cambiano (`409 ITP_POINT_LINK_HAS_WIRS`). Una versione superata risponde `409 ITP_POINT_CONFLICT`. |
| GET | `/api/quality/itp-points/{id}/events` | membro con `quality` | Cronologia in sola aggiunta, ordinata per versione. |
| POST | `/api/quality/itp-points/{id}/events` | `ready`/`notified`: owner/editor/site manager; verifica, rilascio, rifiuto e rinuncia: permesso di verifica | `{ event, version, note? }`. `event` è `ready`, `notified`, `verified`, `released`, `rejected` o `waived`. Una versione superata risponde `409 ITP_POINT_CONFLICT`, una transizione non ammessa `409 ITP_POINT_TRANSITION`. |

Il punto nasce `planned` e avanza con la sequenza `ready` → `verified` → `released`. Un `hold` può essere rifiutato da `ready` con una nota di almeno 3 caratteri (`rejected`); un `witness` può essere notificato da `ready` (`notified`, che non cambia stato) oppure rinunciato da `ready` (`waived`, con nota di almeno 3 caratteri, che lo porta a `released` senza verifica). `verified`, `released`, `rejected` e `waived` sono riservati al permesso di verifica e a chi non ha creato il punto. Il rilascio di un `hold` richiede che la WIR collegata più recente sia `passed` o `closed` (`409 ITP_HOLD_WIR_REQUIRED`); la verifica e il rifiuto non sbloccano l'avanzamento. Ogni punto e ogni evento scrivono una voce di audit `itp_point` nella stessa transazione.

Un `hold` non rilasciato, anche se `verified` o `rejected`, blocca le dichiarazioni di avanzamento e le ridichiarazioni sulla voce collegata con `409 ITP_HOLD_POINT_BLOCKING`; un `witness` non blocca mai. Gli eventi sono in sola aggiunta e portano autore, istante, nota e versione.

## Elenco pendenze (Punch list)

L'**Elenco pendenze** (*punch list*) registra lavori residui su un luogo o un asset del cantiere. Tutte le rotte richiedono il modulo `quality`. Leggono tutti i membri con il modulo; creano e modificano owner, editor e site manager. Verifica, chiusura, rifiuto e verifica fallita richiedono il permesso di verifica e una persona diversa da chi ha risolto la voce (`409 PUNCH_ITEM_RESOLVER_EXCLUDED`). Una voce di un altro cantiere risponde `404 PUNCH_ITEM_NOT_FOUND`.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/quality/punch-items?site_id=&status=&severity=&place_id=&asset_id=&responsible_team_id=&responsible_company_id=&limit=` | membro con `quality` | Elenco dal più recente. Accetta anche `siteId`, `placeId`, `assetId`, `responsibleTeamId` e `responsibleCompanyId`. `status` è uno di `open`, `in_progress`, `resolved`, `verified`, `closed`, `rejected`; `severity` uno di `blocking`, `major`, `minor`. `limit` va da 1 a **500** (predefinito 100). Un parametro non previsto risponde `400 VALIDATION_ERROR`. |
| POST | `/api/quality/punch-items` | owner/editor/site manager con `quality` | Crea una voce: `{ site_id, title, description, severity, place_id \| asset_id, responsible_team_id \| responsible_company_id, requested_at? }`. `title` arriva a 300 caratteri, `description` a 20000. Serve esattamente un luogo o un asset attivo e esattamente una squadra o un'impresa attiva dello stesso cantiere. `requested_at` è un istante UTC ISO con millisecondi; se manca vale l'istante di creazione. La voce nasce `open`, versione 1. |
| GET | `/api/quality/punch-items/{id}` | membro con `quality` | Dettaglio con `events` in ordine di versione. |
| PATCH | `/api/quality/punch-items/{id}` | owner/editor/site manager con `quality` | `{ version, title?, description?, severity?, responsible_team_id?, responsible_company_id? }`. Modifica solo una voce `open` (`409 PUNCH_ITEM_LOCKED` altrimenti); area, `site_id`, `status` e `requested_at` sono immutabili (`409 PUNCH_ITEM_AREA_IMMUTABLE` per l'area). Resta esattamente un responsabile tra squadra e impresa. Abbassare la gravità da `blocking` a `major` o `minor` richiede il permesso di verifica. Una versione superata risponde `409 PUNCH_ITEM_CONFLICT`. |
| GET | `/api/quality/punch-items/{id}/events` | membro con `quality` | Cronologia in sola aggiunta, ordinata per versione. |
| POST | `/api/quality/punch-items/{id}/events` | `started`/`resolved`: owner/editor/site manager; verifica, chiusura, rifiuto e verifica fallita: permesso di verifica | `{ event, version, note?, resolution_note? }`. `event` è `started`, `resolved`, `verified`, `verification_failed`, `closed` o `rejected` (`created` solo alla creazione). Una versione superata risponde `409 PUNCH_ITEM_CONFLICT`, una transizione non ammessa `409 PUNCH_ITEM_TRANSITION`. |

Il ciclo è `open` → `in_progress` (`started`) → `resolved` (`resolved`, con `resolution_note` o `note` obbligatoria e fino a 5000 caratteri) → `verified` → `closed`. Da `resolved`, `verification_failed` con una nota di almeno 3 caratteri riporta la voce a `in_progress` e cancella la risoluzione; da `open` o `in_progress`, `rejected` con una nota di almeno 3 caratteri chiude la voce come `rejected`. `closed` e `rejected` sono terminali. Chi ha risolto la voce non può verificarla, chiuderla, respingerla né far fallire la verifica. Gli eventi sono in sola aggiunta e portano autore, istante, nota e versione; ogni scrittura scrive una voce di audit `punch_item` nella stessa transazione.

Una voce `blocking` in stato non terminale (`open`, `in_progress`, `resolved`, `verified`) blocca le decisioni di rilascio e l'uso di esecuzione sulla stessa area esatta con `409 PUNCH_ITEM_BLOCKING`; `major` e `minor` non bloccano, e `closed` e `rejected` smettono di bloccare. I conteggi per area sono restituiti da `GET /api/sites/{id}/handover/areas`: ogni area espone `punch` con `open`, `blocking_open` e `by_severity` (`blocking`, `major`, `minor`), calcolati sulle sole voci non terminali, e `blocked_by_punch` come booleano. Le voci non terminali sono quelle in `open`, `in_progress`, `resolved` e `verified`; le chiavi area sono `place:{id}` e `asset:{id}`.

## Impegni settimanali e PPC

Gli **impegni settimanali** legano un'attività del cantiere a una promessa verificabile. Tutte le rotte richiedono il modulo `tasks`. La lettura e il PPC sono aperti a ogni membro del cantiere con il modulo; le scritture seguono i ruoli indicati sotto. Un impegno di un altro cantiere risponde `404 COMMITMENT_NOT_FOUND`; un modulo non concesso `403 MODULE_FORBIDDEN`, un ruolo insufficiente `403 FORBIDDEN`.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites/{siteId}/commitments?week_start=&from=&to=&status=&limit=` | membro con `tasks` | Elenco in sola lettura. `week_start` deve essere un lunedì `YYYY-MM-DD`; `from` e `to` vanno indicati insieme e delimitano il giorno promesso. Un filtro data mantiene sempre le proposte senza giorno promesso. `status` è uno di `proposto`, `preso`, `mantenuto`, `mancato`, `annullato`; `limit` va da 1 a **500** (predefinito 500). |
| POST | `/api/sites/{siteId}/commitments` | owner/editor/demo user con `tasks` | Propone un impegno: `{ task_id, result, criterion, promised_day?, responsible_kind?, responsible_name? }`. `result` e `criterion` sono obbligatori (fino a 4000 caratteri); `responsible_kind` è `crew` o `company` e va indicato insieme a `responsible_name` (fino a 300). L'attività deve essere dello stesso cantiere e non un'attività dimostrativa usa e getta (`409 TASK_NOT_PERSISTENT`). Nasce `proposto`, versione 1. |
| GET | `/api/sites/{siteId}/commitments/{id}` | membro con `tasks` | Dettaglio con campi dell'attività (`task_title`, `task_status`, `task_company`), `deadline_at` quando c'è un giorno promesso ed `events` in ordine di istante. |
| POST | `/api/sites/{siteId}/commitments/{id}/take` | membro non viewer con `tasks`; la trascrizione per altri richiede owner/editor/demo user | `{ promised_day, confirmation_form, taken_by_id?, result?, criterion?, responsible_kind?, responsible_name? }`. `confirmation_form` è `structured_confirmation`, `diary_entry` o `attachment`. La presa porta lo stato `preso` e fissa il calendario dell'operazione. Se non ripetuto, il responsabile resta quello della proposta oppure è ricavato dall'impresa dell'attività. Serve un verificatore distinto disponibile (`owner` o `verifier` con modulo `tasks`) altrimenti `409 VERIFIER_NOT_AVAILABLE`. |
| POST | `/api/sites/{siteId}/commitments/{id}/outcome` | annullamento proposta: autore o owner/editor/demo user; annullamento impegno preso e esito: owner/verifier | `{ outcome, ... }` con `outcome` `mantenuto`, `mancato` o `annullato`. `annullato` richiede `reason_code` (e `reason_note` o `reason` per `other` e `to_determine`) e chiude proposte e impegni presi. `mancato` è ammesso solo dopo la scadenza (`409 NOT_YET_MISSED`) e richiede `reason_code`. `mantenuto` richiede `confirmed_by_id`, `confirmed_at` con `Z` o offset esplicito e `confirmation_source`, senza poter cambiare `confirmation_form` (`409 CONFIRMATION_FORM_LOCKED`). |
| POST | `/api/sites/{siteId}/commitments/weeks/{week}/publish` | owner/editor con `tasks` | Pubblica la settimana con lunedì `YYYY-MM-DD`: `{}`. Congela in uno snapshot gli impegni `preso` con giorno promesso nella settimana `[week, week+7)`. Una seconda pubblicazione della stessa settimana risponde `409 WEEK_ALREADY_PUBLISHED`. Risponde `201` con `{ id, site_id, week_start, week_end, version, published_by_id, published_at, item_count }`. |
| GET | `/api/sites/{siteId}/commitments/weeks/{week}/ppc` | membro con `tasks` | PPC della settimana (lunedì `YYYY-MM-DD`), calcolato sullo snapshot pubblicato e sugli esiti correnti. |

I codici di motivo sono `predecessor_incomplete`, `materials`, `equipment`, `crew_availability`, `access_permit`, `decision_information`, `interference`, `environmental`, `priority_change`, `insufficient_confirmation`, `to_determine` e `other`; per `other` e `to_determine` la nota è obbligatoria. La scadenza di un impegno è l'ora di taglio iniziale del giorno operativo successivo al giorno promesso, con fuso e ora di taglio fissati alla presa. `mantenuto` richiede una conferma attribuita a un membro del sito diverso da chi verifica e da chi ha preso l'impegno, non futura e precedente alla scadenza (`409 CONFIRMATION_IN_FUTURE`, `409 CONFIRMATION_LATE`, `409 CONFIRMATION_NOT_ADMISSIBLE`). Chi ha preso l'impegno non può chiuderlo. Le scritture `POST` di proposta, presa, esito e pubblicazione accettano `Idempotency-Key` e ripetono la stessa ricevuta.

Il PPC è `100 × numerator / denominator` sullo snapshot congelato: il numeratore conta gli impegni `mantenuto` con conferma ammissibile, il denominatore tutte le voci dello snapshot. Un denominatore zero non è un 100%: la risposta ha `status: "not_applicable"`, `applicable: false`, `percentage: null`. Senza snapshot pubblicato la risposta ha `published: false`, `status: "no_plan"`. Se la settimana è terminata e restano esiti aperti, la risposta è `409 WEEK_OUTCOMES_OPEN` con il numero e gli identificativi degli esiti aperti; altrimenti lo stato è `provisional` o `consolidated` (`provisional` anche se la settimana non è ancora finita). La risposta espone anche `numerator`, `denominator`, `percentage`, `open_outcomes`, `cancellations` per codice e `added_after_publication` (`total`, `open`, `kept`): gli impegni presi dopo la pubblicazione restano gestibili ma fuori dal denominatore.

## Consuntivazione ore

Le ore si registrano anche dalla vista **Consuntivazione ore**. Tutte e tre le rotte richiedono sia `bookings` sia `workforce_names`, oltre ai ruoli sul cantiere indicati sotto.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/time-bookings?site_id=&site_progress_item_id=&work_day_id=` | membro | Elenco per cantiere, con filtri opzionali |
| POST | `/api/time-bookings` | owner/editor | `{ work_day_id, site_progress_item_id, hours }` |
| DELETE | `/api/time-bookings/{id}` | owner/editor | Elimina una prenotazione |

Le ore sono un numero finito e non negativo. Presenza e voce di avanzamento devono appartenere allo **stesso cantiere** (`TIME_BOOKING_SITE_MISMATCH`), e per la stessa coppia esiste una sola prenotazione (`TIME_BOOKING_DUPLICATE`).

## Impatti economici

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/cost-impacts?site_id=&status=` | membro | Elenco per cantiere, con filtro di stato |
| GET | `/api/cost-impacts/{id}` | membro | Dettaglio con le deviazioni collegate |
| POST | `/api/cost-impacts` | owner/editor/verifier | `{ site_id, title, deviation_ids, claim_amount?, settlement_amount? }` |
| POST | `/api/cost-impacts/{id}/transition` | owner/verifier | `{ to, result?, claim_amount?, settlement_amount? }` |

Un impatto nasce sempre `open`, richiede il titolo e **almeno una deviazione** dello stesso cantiere. Gli stati sono `open`, `notification_sent`, `submitted`, `closed`; i passaggi ammessi sono `open → notification_sent`, `notification_sent → submitted`, `submitted → closed` e `open → closed`. La chiusura richiede un esito tra `settled`, `dropped` e `rejected` e registra la data di chiusura; gli importi possono essere aggiornati durante il passaggio.

## Ordini di acquisto

Gli **ordini di acquisto** registrano ciò che il cantiere ha ordinato a un fornitore, con una riga per voce ordinata, e ne seguono l'esecuzione. Si gestiscono dalla vista **Logistica** (vedi [Logistica](../../moduli/logistica/)) e via API. Serve il modulo `logistics`, spento per impostazione predefinita (vedi [Cantieri](#cantieri)), mentre gli owner del cantiere lo hanno sempre. Con il modulo concesso leggono tutti i ruoli del cantiere, `viewer` compreso; scrivono owner ed editor. I cantieri dimostrativi contengono due ordini per cantiere, con righe nei quattro stati.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/purchase-orders?site_id=&status=` | membro con modulo `logistics` | Elenco del cantiere in ordine di creazione; filtro di stato facoltativo |
| POST | `/api/purchase-orders` | owner/editor | `{ siteId, poNo, supplierName, orderedOn, notes? }`; risponde `201` |
| GET | `/api/purchase-orders/{id}` | membro con modulo `logistics` | Ordine con le righe in `items`, in ordine di `lineNo` |
| PATCH | `/api/purchase-orders/{id}` | owner/editor | `{ supplierName?, orderedOn?, notes? }` |
| POST | `/api/purchase-orders/{id}/status` | owner/editor | `{ status, note? }` |
| POST | `/api/purchase-orders/{id}/items` | owner/editor | `{ lineNo?, materialNo?, description, unit?, quantity, wbsId? }`; risponde `201` |
| PATCH | `/api/purchase-orders/{id}/items/{itemId}` | owner/editor | Aggiorna solo i campi inviati della riga |
| POST | `/api/purchase-orders/{id}/items/{itemId}/status` | owner/editor | `{ status }` |

`site_id` è obbligatorio e deve essere un UUID; l'elenco accetta solo quel nome, non `siteId`, e uno stato sconosciuto risponde `400 VALIDATION_ERROR`. `poNo` è obbligatorio, fino a 80 caratteri e **univoco nel cantiere** (`409 PO_DUPLICATE_NUMBER`). `supplierName` è obbligatorio fino a 200 caratteri, `orderedOn` è una data `YYYY-MM-DD`, `notes` arriva a 10000 caratteri e una stringa vuota vale `null`. Un ordine nasce `open` e senza righe; `PATCH` cambia fornitore, data e note e ignora gli altri campi: numero e stato non si modificano da lì.

Nelle righe `description` è obbligatoria fino a 500 caratteri, `materialNo` arriva a 10000, `unit` a 20 e `quantity` è positiva, fino a **999999999.999**, con al massimo tre decimali. `lineNo` è un intero positivo e univoco nell'ordine (`409 PO_DUPLICATE_LINE`); se manca vale l'ultimo numero più uno. `wbsId` è facoltativo e deve appartenere al cantiere dell'ordine.

Gli stati dell'ordine sono `open`, `template_generated`, `in_execution`, `completed` e `not_relevant`; quelli di una riga `open`, `in_execution`, `completed` e `not_relevant`. Le transizioni della riga sono `open → in_execution`, `in_execution → completed` e il passaggio a `not_relevant` da uno stato non finale; una riga finale non cambia più e risponde `409 PO_STATUS_CONFLICT`. `executionStartedOn`, `completedOn` e `notRelevantOn` si scrivono da soli con il giorno del passaggio, in UTC.

Lo stato dell'ordine si aggiorna da solo quando cambiano le righe: `in_execution` se almeno una riga è in esecuzione, `not_relevant` se tutte sono non rilevanti, `completed` se tutte sono finali, altrimenti resta `open` — o `template_generated` se l'ordine è già passato da quello stato. Dalla rotta di stato l'ordine passa a `template_generated` solo da `open`, a `completed` solo quando tutte le righe sono finali e a `not_relevant` solo quando tutte sono non rilevanti; `in_execution` non si imposta a mano. Un ordine finale non cambia più stato, e `closedAt` viene scritto solo dalla chiusura esplicita.

Le transizioni dell'ordine accettano una `note` facoltativa, che finisce in `changes.note` della riga di audit. Non esistono rotte `DELETE`: un ordine e le sue righe non si eliminano. Codici dedicati: `PO_NOT_FOUND` (404), `PO_ITEM_NOT_FOUND` (404), `PO_DUPLICATE_NUMBER` (409), `PO_DUPLICATE_LINE` (409), `PO_STATUS_CONFLICT` (409).

## Colli

Un **collo** raggruppa le righe di un ordine in un'unità di spedizione e registra quanto è stato imballato di ciascuna: è il passaggio tra l'ordine e la spedizione. Si legge e si scrive anche dalla vista **Logistica**, scheda **Pacchi** (vedi [Logistica](../../moduli/logistica/#i-pacchi)); gli stessi dati restano disponibili qui. Serve il modulo `logistics`, come per gli ordini; leggono tutti i ruoli del cantiere, `viewer` compreso, e scrivono owner ed editor.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/packages?site_id=&purchase_order_id=` | membro con modulo `logistics` | Colli del cantiere in ordine di creazione; filtro facoltativo per ordine |
| POST | `/api/packages` | owner/editor | `{ siteId, purchaseOrderId, packageNo?, notes?, items }`; risponde `201` |
| GET | `/api/packages/{id}` | membro con modulo `logistics` | Collo con le righe imballate in `items` |
| POST | `/api/packages/{id}/close` | owner/editor | Chiude il collo; non ha corpo |

`site_id` è obbligatorio e deve essere un UUID; `purchase_order_id` restringe l'elenco a un ordine. `packageNo` è facoltativo, fino a 80 caratteri e **univoco nell'ordine**: se manca, il servizio assegna il primo numero libero nella forma `PKG-001`, `PKG-002` e così via, contando solo i numeri già in quella forma. Un numero già usato risponde `409 PACKAGE_DUPLICATE_NUMBER`. `notes` arriva a 10000 caratteri.

`items` è obbligatorio e contiene almeno una voce `{ purchaseOrderItemId, quantityPacked }`: ogni riga dell'ordine compare **una volta sola** nel collo e `quantityPacked` è positiva, fino a **999999999.999**, con al massimo tre decimali. La riga deve appartenere all'ordine indicato, altrimenti la risposta è `404 PACKAGE_ITEM_NOT_FOUND`. La somma delle quantità imballate di una riga, su **tutti** i colli dell'ordine, non può superare la quantità ordinata: un totale maggiore risponde `400 PACKAGE_QUANTITY_EXCEEDED` e non lascia righe parziali. Il collo nasce `open`.

Il primo collo che imballa una riga ancora `open` la porta in `in_execution` con il giorno dell'operazione come `executionStartedOn`; le righe già avviate, completate o non rilevanti non cambiano, e la data di inizio già presente resta quella. Dopo l'inserimento lo stato dell'ordine viene ricalcolato con le stesse regole degli ordini. `POST /api/packages/{id}/close` porta il collo a `closed` e scrive `closedAt`; chiuderlo di nuovo risponde `409 PACKAGE_STATUS_CONFLICT`. Non esistono rotte `DELETE`: un collo non si elimina. Ogni collo, ogni riga imballata e l'eventuale passaggio di stato della riga lasciano una riga nel [registro di audit](#registro-di-audit). Codici dedicati: `PACKAGE_NOT_FOUND` (404), `PACKAGE_ITEM_NOT_FOUND` (404), `PACKAGE_DUPLICATE_NUMBER` (409), `PACKAGE_STATUS_CONFLICT` (409), `PACKAGE_QUANTITY_EXCEEDED` (400).

## Spedizioni

Una **spedizione** raggruppa uno o più colli e ne segue il viaggio, con le ricezioni di quanto arriva. Si legge e si scrive anche dalla vista **Logistica**, scheda **Spedizioni** (vedi [Logistica](../../moduli/logistica/#le-spedizioni)); gli stessi dati restano disponibili qui. Serve il modulo `logistics`; leggono tutti i ruoli del cantiere, `viewer` compreso, e scrivono owner ed editor.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/shipments?site_id=&status=` | membro con modulo `logistics` | Spedizioni del cantiere in ordine di creazione; filtro di stato facoltativo |
| POST | `/api/shipments` | owner/editor | `{ siteId, shipmentNo, carrier?, shippedOn?, expectedOn?, notes?, packageIds }`; risponde `201` |
| GET | `/api/shipments/{id}` | membro con modulo `logistics` | Spedizione con `packages` e `receipts` |
| POST | `/api/shipments/{id}/status` | owner/editor | `{ status, note? }` |
| POST | `/api/shipments/{id}/receipts` | owner/editor | `{ purchaseOrderItemId, quantityReceived, note? }`; risponde `201` |

`shipmentNo` è obbligatorio, fino a 80 caratteri e **univoco nel cantiere** (`409 SHIPMENT_DUPLICATE_NUMBER`); `carrier` arriva a 200 caratteri, `notes` a 10000. `shippedOn` ed `expectedOn` sono date `YYYY-MM-DD` facoltative. `packageIds` è obbligatorio, con almeno un collo, ognuno una volta sola: i colli devono appartenere al cantiere della spedizione (`400 SHIPMENT_PACKAGE_SITE_MISMATCH`) e un collo può stare in **una sola** spedizione (`409 SHIPMENT_PACKAGE_TAKEN`). La spedizione nasce `planned`.

Gli stati sono `planned`, `in_transit`, `arrived` e `received`, e si avanzano **un passo alla volta**: un salto o un passo indietro risponde `409 SHIPMENT_STATUS_CONFLICT`. Il passaggio ad `arrived` scrive `arrivedOn` con il giorno corrente; `received` richiede almeno una ricezione già registrata. La transizione accetta una `note` facoltativa, che finisce in `changes.note` della riga di audit.

Le **ricezioni** registrano quanto è arrivato di una riga ordinata: `purchaseOrderItemId` deve essere una riga **contenuta in uno dei colli della spedizione** — una voce `package_items` di quei colli —, altrimenti la risposta è `404 SHIPMENT_ITEM_NOT_FOUND`; una spedizione già `received` rifiuta nuove ricezioni con `409 SHIPMENT_STATUS_CONFLICT`. Inoltre `quantityReceived` è **non negativa** — lo zero è ammesso — fino a 999999999.999 con al massimo tre decimali, e `note` è facoltativa. Una ricezione non cambia lo stato della riga ordinata: resta un dato della spedizione e si legge in `receipts`. Non esistono rotte `DELETE`: una spedizione non si elimina e una ricezione non si annulla. Codici dedicati: `SHIPMENT_NOT_FOUND` (404), `SHIPMENT_ITEM_NOT_FOUND` (404), `SHIPMENT_DUPLICATE_NUMBER` (409), `SHIPMENT_PACKAGE_TAKEN` (409), `SHIPMENT_STATUS_CONFLICT` (409), `SHIPMENT_PACKAGE_SITE_MISMATCH` (400).

## Attrezzature

Il registro delle attrezzature è lo stesso che si gestisce dalla vista **Attrezzature**. La lettura è aperta a tutti i membri del cantiere; la scrittura a owner ed editor.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/tools?site_id=&company=` | membro | Registro del cantiere; filtro opzionale ed esatto per appaltatore |
| POST | `/api/tools` | owner/editor | `{ site_id, name, code?, company?, status?, location?, notes? }` |
| PATCH | `/api/tools/{id}` | owner/editor | Aggiorna solo i campi inviati |
| DELETE | `/api/tools/{id}` | owner/editor | Elimina la riga |

`name` è obbligatorio, da 1 a 120 caratteri. `code`, `company`, `location` e `notes` sono testo libero, fino a 10000 caratteri, e possono essere `null`. Lo stato vale `available`, `in_use`, `maintenance` o `retired`; se manca in creazione vale `available`. L'elenco è ordinato per appaltatore, con le righe senza appaltatore in fondo, poi per nome. L'eliminazione è **logica**: `DELETE` toglie la riga dall'elenco, dai filtri e dalle letture successive, ma la conserva nel [registro di audit](#registro-di-audit).

### Collegamento al registro imprese

Prefisso delle rotte `/api/sites/{siteId}/people-reconciliation/tools`. L’accesso richiede entrambi i moduli, Attrezzature e Registro. Il ruolo simulato mantiene il CRUD testuale nel proprio ambiente demo.

| Metodo e percorso | Accesso | Dati |
| :-- | :-- | :-- |
| `POST /previews` | owner/editor/verifier/viewer | `{ occurrences: [{ recordId, field: "company" }] }` |
| `POST /adoption` | owner | Attiva i collegamenti per il cantiere |
| `POST /batches` | owner/editor | `{ batchId, decisions: [{ recordId, field: "company", revision, decision }] }` |
| `GET /batches?recordId=…`, `GET /batches/{batchId}` | owner/editor | Storico recente e dettaglio con snapshot |
| `POST /batches/{batchId}/apply` | owner/editor | Applica le decisioni registrate e restituisce gli esiti |
| `POST /batches/{batchId}/rollback` | owner | `{ reason }`, compensazione e disattivazione per cantiere |

L’anteprima è di sola lettura e restituisce il digest `revision` e i suggerimenti per un massimo di 50 occorrenze. Ogni decisione include `action` e `reason`. Per `link` inviare `companyId`, `companyRevision` e `relationship`. Per `create` inviare `name` e `relationship`. `unresolved` registra la motivazione. I valori di `relationship` sono `owner`, `custodian` e `supplier`.

Riutilizzare lo stesso UUID `batchId` e lo stesso contenuto per ripetere un’approvazione. L’applicazione ripetuta restituisce la ricevuta precedente. Le occorrenze cambiate o in conflitto sono riportate nell’esito e richiedono una nuova revisione. Con l’adozione attiva e l’accesso al Registro, `GET /api/tools` include `company_id`, `company_label`, `company_relationship` e `company_archived_at`. `company` e il filtro esatto per appaltatore conservano il significato originario.

## Abilitazioni e formazione

Le certificazioni dei dipendenti si gestiscono dalla vista **Abilitazioni e formazione**. La lettura è aperta a owner, editor e verificatori; la scrittura a owner ed editor. Il ruolo `viewer` non accede: le certificazioni sono dati personali e la risposta è `403 CERT_FORBIDDEN`.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/certifications?site_id=&employee_id=&category=&status=&within=` | owner/editor/verifier | Elenco con stato calcolato e giorni residui |
| GET | `/api/certifications?site_id=&summary=1` | owner/editor/verifier | Solo i conteggi per stato e il totale |
| POST | `/api/certifications` | owner/editor | `{ siteId, employeeId, name, category?, issuer?, issuedOn?, expiresOn?, outcome?, notes? }` |
| PATCH | `/api/certifications/{id}` | owner/editor | Aggiorna solo i campi inviati |
| DELETE | `/api/certifications/{id}` | owner/editor | Elimina la riga |

`site_id` è obbligatorio nell'elenco. La categoria vale `qualification`, `training` o `other`; se manca in creazione vale `other`. La categoria strutturata `medical` è esclusa da questa versione: creare o modificare una certificazione con `medical` e filtrare per essa restituiscono `400 CERT_INVALID`; le righe mediche pregresse restano conservate nel database ma sono escluse dall'elenco, dal riepilogo e dall'endpoint delle scadenze, e le letture o le scritture su di esse rispondono `404 CERT_NOT_FOUND`. Lo stato vale `expired`, `expiring`, `valid` o `no_expiry` ed è **calcolato**, non memorizzato: `days_left` è la differenza in giorni tra scadenza e oggi, negativa per le scadute e `null` per le certificazioni senza scadenza. `within` è la finestra in giorni per «in scadenza» (da 0 a 365); senza `within` vale la finestra del cantiere (`certification_reminder_days`, 5 giorni per impostazione predefinita) e con `within` esplicito vince il valore richiesto. Con finestra 0 nessuna certificazione è `expiring`: quella che scade oggi resta `valid`.

`name` è obbligatorio, da 1 a 120 caratteri; `issuer` arriva a 200 caratteri, `outcome` a 500 e `notes` a 2000. `issued_on` ed `expires_on` sono date `YYYY-MM-DD` e la scadenza non può precedere il rilascio. L'`employee_id` deve appartenere al cantiere. L'eliminazione è **logica**: la riga esce dagli elenchi, dai contatori e dai dettagli e resta nel [registro di audit](#registro-di-audit). Codici dedicati: `CERT_INVALID` (400), `CERT_FORBIDDEN` (403), `CERT_NOT_FOUND` (404).

## HSE

> **Non in questa versione.** L'HSE specialistico è **escluso dal perimetro iniziale**: nessun preset, nessuna concessione per membro e nessun ruolo, compresi owner e utente demo, può attivare il modulo `hse`. Tutti gli endpoint di quest'area e delle sezioni seguenti (attrezzature, ispezioni, catalogo, riconciliazione) rispondono `403 MODULE_FORBIDDEN` per ogni ruolo. Le righe e le voci di audit esistenti restano conservate nel database, senza cancellazioni. L'interfaccia non offre la voce di navigazione e un deep link alla vista mostra un avviso esplicito.

Il registro HSE si gestisce dalla vista **HSE**. La lettura è aperta a owner, editor e verificatori; la scrittura a owner ed editor. Il ruolo `viewer` non accede: la risposta è `403 HSE_FORBIDDEN`. Il registro è separato dagli altri moduli e non alimenta la Panoramica né il report.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/hse-events?site_id=&type=&severity=&from=&to=` | owner/editor/verifier | Eventi del cantiere, dal più recente; filtri opzionali |
| GET | `/api/hse-events?site_id=&summary=1` | owner/editor/verifier | Solo i conteggi per tipo, per gravità e il totale |
| POST | `/api/hse-events` | owner/editor | `{ siteId, occurredOn, type, severity, eventNo?, location?, personsInvolved?, measures?, notes?, deviationId? }` |
| PATCH | `/api/hse-events/{id}` | owner/editor | Aggiorna solo i campi inviati |
| DELETE | `/api/hse-events/{id}` | owner/editor | Elimina la riga |

`site_id` è obbligatorio nell'elenco. `occurred_on` è obbligatoria in creazione ed è una data `YYYY-MM-DD`; `type` vale `near_miss`, `accident`, `observation`, `inspection` o `external_visit`; `severity` vale `low`, `medium` o `high`. I due tipi `inspection` ed `external_visit` sono quelli che l'applicazione scrive da sola quando si registra un'ispezione HSE (vedi [Ispezioni HSE](#ispezioni-hse)): in scrittura, con `POST` e `PATCH`, sono accettati solo `near_miss`, `accident` e `observation`, e un altro valore risponde `400 HSE_INVALID`. Il modulo di inserimento manuale propone gli stessi tre tipi, mentre il filtro **Tipo** della vista offre tutti e cinque.

Il riepilogo con `summary=1` conta tutti e cinque i tipi: `by_type` contiene sempre `inspection` ed `external_visit`, a zero quando il cantiere non ha ispezioni, oltre a `by_severity` e `total`. Il contatore **Totale** della vista conta tutte le righe, comprese quelle nate dalle ispezioni. `event_no` è facoltativo, fino a 120 caratteri, e **univoco nel cantiere** quando presente. `location` arriva a 200 caratteri, `measures` e `notes` a 2000; `persons_involved` è un intero tra 0 e 2147483647 e non accetta nomi. `deviation_id` è facoltativo e deve appartenere allo stesso cantiere. Il registro non contiene dati sanitari e non ha relazioni con i dipendenti: si registrano fatti, luoghi, misure e un conteggio di persone. L'eliminazione è **logica**: la riga esce dagli elenchi, dai contatori e dai dettagli e resta nel [registro di audit](#registro-di-audit). Un `event_no` già usato **resta riservato anche dopo l'eliminazione logica** della riga: riusarlo su un altro evento risponde `400 HSE_INVALID`, perché il numero identifica un evento e non deve passare a un altro. Agli eventi si possono allegare immagini e PDF: accesso, regole e traccia delle letture sono in [Allegati](#allegati). Ogni riga dell'elenco porta anche `inspection_id` e `asset_id`: sono l'ispezione e il soggetto da cui la riga nasce, e valgono `null` per i tre tipi manuali. Servono all'interfaccia per il comando **Apri l'ispezione**; filtri, ordinamento e riepilogo non cambiano. Codici dedicati: `HSE_INVALID` (400), `HSE_FORBIDDEN` (403), `HSE_NOT_FOUND` (404).

## Attrezzature HSE e catalogo delle ispezioni

Le **attrezzature HSE** sono ciò che il cantiere deve ispezionare: strumenti, opere di cantiere e dispositivi di protezione individuale. Si creano e si modificano dalla vista **Ispezioni** della sezione HSE; l'eliminazione è solo via API. Owner, editor e verificatori leggono. Solo owner ed editor scrivono. Serve il modulo `hse`, in lettura e in scrittura: un membro escluso dal modulo riceve `403 MODULE_FORBIDDEN`.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/hse/assets?siteId=` | membro | Elenco del cantiere, senza le righe eliminate |
| POST | `/api/hse/assets` | owner/editor | `{ siteId, templateCode, name, code?, notes?, toolId?, active? }` |
| PATCH | `/api/hse/assets/{id}` | owner/editor | Aggiorna solo i campi inviati |
| DELETE | `/api/hse/assets/{id}` | owner/editor | Elimina la riga |
| GET | `/api/hse/inspection-templates?siteId=` | membro | Catalogo dei modelli della giurisdizione del cantiere |

`siteId` è obbligatorio e deve essere un UUID. `templateCode` è obbligatorio e deve appartenere al catalogo della **giurisdizione del cantiere**: un modello dell'altra giurisdizione risponde `400 TEMPLATE_JURISDICTION_MISMATCH`, un codice sconosciuto o assente `400 VALIDATION_ERROR`. `name` è obbligatorio, da 1 a 200 caratteri e **univoco nel cantiere** dopo il taglio degli spazi: un nome già in uso risponde `409 DUPLICATE_ASSET_NAME`. `code` arriva a 60 caratteri, `notes` a 2000, e una stringa vuota vale `null`. `active` è un booleano e vale `true` quando manca. `toolId` è facoltativo e deve puntare a un'attrezzatura non eliminata dello **stesso cantiere**.

`kind` e `category` non si inviano: se compaiono nel corpo vengono ignorati, perché sono **derivati dal modello**. `kind` vale `tool`, `site_work` o `ppe`; `category` è quella del modello (`lifting`, `lifting_accessories`, `ppe`, `scaffolding`). L'elenco è ordinato per categoria e nome, esclude le righe eliminate e arricchisce ogni riga con `templateTitle` e `jurisdiction`.

Ogni riga dell'elenco dice anche a che punto è l'ispezione, con quattro campi calcolati: `lastInspectionOn` è la data dell'ultima ispezione, `lastOutcome` il suo esito (`pass`, `pass_with_notes` o `fail`), `nextDueOn` la sua scadenza; tutti e tre valgono `null` quando l'attrezzatura non è mai stata ispezionata. `status` riassume la situazione in un valore, nell'ordine: `never` se non c'è nessuna ispezione, `failed` se l'ultimo esito è `fail`, `overdue` se `nextDueOn` è precedente a oggi, `due_soon` se scade entro i prossimi **30 giorni** (oggi compreso), `ok` in tutti gli altri casi, compreso un esito positivo senza scadenza. Per «ultima ispezione» conta la data dell'ispezione, poi la data di inserimento, poi l'identificativo; le date si confrontano sul calendario del server. I quattro campi sono solo nell'elenco: `GET /api/hse/assets/{id}` restituisce la riga senza di essi. L'eliminazione è **logica**: la riga esce dagli elenchi e le letture successive rispondono `404 HSE_ASSET_NOT_FOUND`, ma resta nel registro di audit; il nome torna disponibile per una nuova attrezzatura e, per liberare il vincolo, la riga eliminata viene rinominata in `<nome> (deleted <id>)`.

Il catalogo restituisce `{ jurisdiction, templates }`, con le sole famiglie della giurisdizione del cantiere. Ogni modello ha `code`, `jurisdiction`, `kind`, `category`, `title`, `reference`, `intervalMonths`, `draft` e `items`, dove ogni voce ha `code` e `label`: sono **controlli visivi**, non prove strumentali.

| Codice | Giurisdizione | Famiglia | Intervallo | Riferimento |
| :-- | :-- | :-- | :-- | :-- |
| `it_lifting` | IT | Apparecchi di sollevamento | 24 mesi | D.Lgs. 81/2008, Allegato VII |
| `it_ppe` | IT | Dispositivi di protezione individuale | 12 mesi | D.Lgs. 81/2008, Titolo III, Capo II |
| `it_scaffolding` | IT | Ponteggi | 3 mesi | D.Lgs. 81/2008, Titolo IV |
| `uk_lifting` | UK | Lifting equipment | 12 mesi | LOLER 1998 |
| `uk_lifting_accessories` | UK | Lifting accessories | 6 mesi | LOLER 1998 |
| `uk_ppe` | UK | Personal protective equipment | 12 mesi | PPE at Work Regulations 1992 |
| `uk_scaffolding` | UK | Scaffolding | 3 mesi | Work at Height Regulations 2005 |

Oggi tutti i modelli sono `draft: true`: sono in bozza, non ancora attivati. Owner, editor e verificatori leggono il catalogo; un cantiere che non esiste risponde `404 SITE_NOT_FOUND` e la lettura non lascia righe nel registro di audit. Codici dedicati delle attrezzature: `VALIDATION_ERROR` (400), `TEMPLATE_JURISDICTION_MISMATCH` (400), `DUPLICATE_ASSET_NAME` (409), `HSE_ASSET_NOT_FOUND` (404).

## Ispezioni HSE

Un'**ispezione HSE** registra l'esito dei controlli di un'attrezzatura HSE in una data. Ogni ispezione è una riga e ogni controllo del modello è una riga a parte: l'ispezione conserva l'etichetta di ogni controllo com'era nel modello il giorno della compilazione, così una modifica successiva al modello non riscrive un'ispezione passata. Si registrano dalla scheda del soggetto nella vista **Ispezioni** dell'interfaccia (vedi [HSE](../../moduli/hse/#registrare-unispezione)) e via API; si leggono dall'API e dalla scheda del soggetto, che mostra stato, storico e singoli controlli (vedi [HSE](../../moduli/hse/#aprire-un-soggetto-stato-storico-e-controlli)). Owner, editor e verificatori leggono. Solo owner ed editor scrivono. Serve il modulo `hse`, in lettura e in scrittura.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/hse/inspections?siteId=&assetId=` | membro | Elenco del cantiere, dalla data dell'ispezione più recente |
| POST | `/api/hse/inspections` | owner/editor | `{ siteId, assetId, performedOn, performedBy, performerRole?, mode, outcome, notes?, nextDueOn?, items }` |
| GET | `/api/hse/inspections/{id}` | membro | Ispezione con le voci dei controlli e l'attrezzatura |

`siteId` è obbligatorio e deve essere un UUID. `assetId` è obbligatorio: l'attrezzatura deve appartenere allo stesso cantiere e non essere eliminata, altrimenti la risposta è `404 ASSET_NOT_FOUND`. `performedOn` è obbligatoria ed è una data `YYYY-MM-DD`. `performedBy` è obbligatorio, da 1 a 200 caratteri dopo il taglio degli spazi; `performerRole` è facoltativo. `mode` vale `internal` o `external`, `outcome` vale `pass`, `pass_with_notes` o `fail`: entrambi sono obbligatori. `notes` è facoltativo.

`items` deve contenere **ogni voce del modello esattamente una volta**: una voce mancante o ripetuta risponde `400 INSPECTION_ITEMS_INCOMPLETE`, un codice che il modello non prevede `400 INSPECTION_ITEMS_UNKNOWN`, un `result` diverso da `ok`, `not_ok` o `na` `400 VALIDATION_ERROR`. `label` e `position` non si inviano: l'etichetta e l'ordine sono quelli del modello. Un solo controllo rifiutato annulla l'intera ispezione: non restano righe parziali né voci nel registro di audit.

`nextDueOn` è facoltativo. Se manca, la scadenza si calcola sommando l'intervallo del modello alla data dell'ispezione, con il giorno riportato all'ultimo del mese quando non esiste (31 gennaio più 24 mesi fa 31 gennaio; 31 agosto più 6 mesi fa 28 febbraio, o 29 in un anno bisestile). `nextOn` è accettato come alias; se arrivano entrambi con valori diversi la risposta è `400 VALIDATION_ERROR`. Un `nextDueOn` esplicito vale come scelta: per lasciare la scadenza calcolata dal modello, ometti il campo.

`GET /api/hse/inspections` richiede `siteId`; `assetId` restringe l'elenco a una sola attrezzatura e deve appartenere allo stesso cantiere. `GET /api/hse/inspections/{id}` restituisce la riga con `items`, nell'ordine del modello, e l'attrezzatura. Un'ispezione resta leggibile dopo l'eliminazione logica dell'attrezzatura: è storia del cantiere, non un dato dell'attrezzatura.

Registrare un'ispezione scrive anche una **riga nel registro HSE**: tipo `inspection` per un controllo interno, `external_visit` per uno esterno; gravità `high` per un esito `fail`, `medium` per `pass_with_notes`, `low` per `pass`; `occurred_on` è la data dell'ispezione, `location` il codice dell'attrezzatura (il nome quando il codice manca) e `notes` il nome dell'attrezzatura seguito dal titolo del modello. La riga lascia `event_no`, `persons_involved`, `measures` e `deviation_id` a `null`, nasce nella stessa transazione dell'ispezione, scrive la propria voce di audit e il suo identificativo torna nell'ispezione come `hse_event_id`. Un `hseEventId` inviato nel corpo viene ignorato: il registro non si aggancia a un evento scelto dal client. Se una delle due scritture o una delle due voci di audit fallisce, non resta nulla: né riga di registro, né ispezione, né controlli.

Le ispezioni non si modificano e non si eliminano: non esistono rotte `PATCH` né `DELETE`, e una correzione è una nuova ispezione. Codici dedicati: `VALIDATION_ERROR` (400), `INSPECTION_ITEMS_INCOMPLETE` (400), `INSPECTION_ITEMS_UNKNOWN` (400), `ASSET_NOT_FOUND` (404), `INSPECTION_NOT_FOUND` (404).

## Registro di audit

Ogni inserimento, modifica ed eliminazione di un evento HSE, di una certificazione, di un'attrezzatura del registro o di un'attrezzatura HSE, ogni ispezione HSE registrata, ogni scrittura su un ordine di acquisto o su una sua riga, su un collo, su una spedizione o su una ricezione — e ogni cambio di giurisdizione di un cantiere — lascia una riga nel registro di audit, scritta nella stessa transazione della scrittura: se la scrittura fallisce, la traccia non viene salvata. In più, ogni download di un allegato di un evento o di un'ispezione HSE lascia una riga `read`: è scritta fuori dal download, quindi se fallisce il file viene servito lo stesso e l'errore resta nei log.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/audit-events?site_id=&entity_type=&entity_id=` | owner/verifier | Righe dalla più recente, a pagine con `limit` e `offset` |

`site_id` è obbligatorio; `entity_type` vale `hse_event`, `certification`, `tool`, `hse_asset`, `hse_inspection`, `purchase_order`, `purchase_order_item`, `package`, `package_item`, `shipment`, `shipment_receipt`, `wbs`, `site`, `progress_declaration`, `document` o `document_revision` e `entity_id` è l'identificativo della riga da tracciare. Per `site` la riga riguarda il cantiere stesso: `entity_id` è il suo identificativo e `site_id` coincide con esso, e l'unica modifica tracciata è oggi il cambio di giurisdizione. Per `purchase_order_item` l'`entity_id` è quello della riga e `site_id` è il cantiere dell'ordine, perché la riga non ne ha uno proprio. Le righe con `entity_type` `wbs` registrano creazione, modifica e archivio dei nodi della struttura progetto, inclusi i cambi portati dagli import quando la riga persistente cambia davvero: una rilettura di valori identici non produce eventi. Leggerle richiede l'accesso al modulo `wbs`: chi non lo ha riceve `403` filtrando per quel tipo e non le vede nemmeno negli elenchi senza filtro. L'accesso generale è per ruolo sul cantiere: leggono owner e verificatori, non editor e non viewer, anche quando sono loro a scrivere le righe tracciate. Non esistono rotte di scrittura: il registro è in sola aggiunta e non si modifica né si elimina dall'API. Un'ispezione HSE produce due righe `create`: una con `entity_type` `hse_inspection` e una con `entity_type` `hse_event`, per la riga di registro che nasce con l'ispezione. Non esistono rotte che modifichino o eliminino un'ispezione, quindi non compaiono righe `update` o `delete` con `entity_type` `hse_inspection`. Anche ordini di acquisto, righe, colli, spedizioni e ricezioni non si eliminano: per quei `entity_type` non compaiono righe `delete`.

Fra le righe di audit, quelle `workforce_person_link` restringono ulteriormente la lettura: anche fra owner e verificatori, le legge solo un owner del cantiere con i moduli **Nominativi e ore individuali** e **Registro**. Una richiesta esplicita da un verificatore, o da un owner senza i due moduli, risponde `403`; negli elenchi senza filtro le righe restano escluse per chi non ha quel ruolo e quei moduli.

Le righe con `entity_type` `progress_declaration` registrano la creazione e gli aggiornamenti delle dichiarazioni di avanzamento. Leggerle richiede l'accesso al modulo **Avanzamento**: chi non lo ha riceve `403` filtrando per quel tipo e non le vede nemmeno negli elenchi senza filtro. Un verificatore le legge solo per le voci nel proprio perimetro «proprie attività»: negli elenchi senza filtro le righe fuori perimetro restano escluse.

Le righe con `entity_type` `document` e `document_revision` registrano creazione, emissione, ritiro e aggiunta di revisioni del registro documenti. Il registro è un modulo stretto e il suo audit segue la stessa regola: leggerle richiede l'accesso al modulo `documents`, chi non lo ha riceve `403` filtrando per quel tipo e gli elenchi senza filtro escludono le righe dei documenti, così i titoli e gli emittenti del registro non escono dal modulo.

Ogni riga riporta `entity_type`, `entity_id`, `action` (`create`, `update`, `delete`, `read`), `at`, `actor` — l'identificativo dell'utente che ha scritto —, `actor_name` — il nome dell'utente, ricavato dalla tabella utenti e `null` quando l'utente non è più presente — e `changes`, un oggetto JSON. In `create` contiene i campi valorizzati della riga creata; in `delete` l'intera riga com'era prima; in `update` solo i campi cambiati, nella forma `{ "campo": { "from": …, "to": … } }`, senza `id`, `site_id`, `created_at`, `updated_at` e `deleted_at`. In `read` contiene `{ "attachment": { "id": …, "filename": … } }`, con `entity_type` `hse_event` o `hse_inspection` e l'`entity_id` dell'evento o dell'ispezione: descrive solo l'oggetto aperto, senza copia della riga né dati delle persone. La lista dei metadati (`GET /api/attachments`) non scrive una lettura. Una modifica che non cambia alcun campo resta registrata con `changes` vuoto. Le transizioni di un ordine di acquisto scrivono in `changes` anche la `note` inviata, quando c'è.

L'interfaccia usa lo stesso endpoint nel pannello **Ultime modifiche** delle viste HSE, Abilitazioni e formazione e Attrezzature, con `limit=20` e senza `entity_id`; le pagine successive si leggono con `offset`. Le letture degli allegati agli eventi HSE compaiono nel pannello come azione `read`, con il nome del file; quelle degli allegati alle ispezioni no, perché il pannello filtra gli eventi, e si leggono con `entity_type=hse_inspection`.

L'eliminazione è quindi **logica** per i quattro tipi eliminabili — eventi HSE, certificazioni, attrezzature del registro e attrezzature HSE: la riga sparisce dagli elenchi, dai contatori e dai dettagli e le letture successive rispondono con il codice «non trovato» del modulo, ma resta leggibile nel registro di audit. Fanno eccezione le certificazioni mediche pregresse escluse da H3-6d: le righe e le relative voci di audit restano archiviate, ma queste voci sono escluse da ogni lettura e conteggio del registro, con o senza filtro, paginazione compresa. Codici dedicati del registro: `AUDIT_INVALID` (400) per un identificativo non UUID, un `entity_type` sconosciuto o filtri non validi.

## Esportazione del fascicolo di consegna

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites/{siteId}/handover/dossiers/{id}/export` | membro del cantiere | Esporta una revisione pubblicata o vecchia in un pacchetto ZIP verificabile. Ammette solo `lang` e `revisionId`. |

`lang` vale `it` (predefinito) o `en`; un valore diverso, una query sconosciuta o un parametro duplicato rispondono `400 VALIDATION_ERROR`. `revisionId` facoltativo è l'UUID della revisione da esportare; se manca si usa la revisione pubblicata corrente del fascicolo. Una bozza o un fascicolo senza revisione pubblicata rispondono `409 HANDOVER_REVISION_NOT_PUBLISHED`, una revisione assente o di un altro fascicolo `404 HANDOVER_REVISION_NOT_FOUND`, un fascicolo assente o di un altro cantiere `404 HANDOVER_DOSSIER_NOT_FOUND`. Senza sessione valida la risposta è `401`; un non membro del cantiere riceve `403`. Ogni ruolo del cantiere, `viewer` compreso, può esportare.

La risposta `200` è `application/zip` (`Content-Disposition: attachment; filename="handover-dossier-{revision}-{lang}.zip"`), con intestazioni `X-Export-SHA256` (SHA-256 del manifesto), `X-Export-Generated-At` (istante ISO), `Cache-Control: no-store` e `X-Content-Type-Options: nosniff`. Il pacchetto usa ZIP store-only senza ZIP64 e contiene `manifest.json`, `dossier.json`, `summary.pdf` nella lingua richiesta, `attestations/{posizione a 3 cifre}-{id}.json` per ogni attestazione e `attachments/{attachmentId}/{filename}` per gli allegati visibili. Il commento ZIP porta `export_id` e `generated_at`, che restano fuori da `manifest.json`; a parità di dati e lingua il manifesto e il contenuto sono riproducibili. `manifest.json` include revisione, stato di verifica dell'impronta (`verified`, `invalid`, `not_verifiable_in_selection`), file, allegati mancanti, riferimenti ristretti esclusi, riepilogo attestazioni, decisioni di rilascio ed eventi di stato. I riferimenti che il chiamante non può leggere o di un altro cantiere sono esclusi e contati in `restricted_refs_excluded`, senza identificativi. I digest degli allegati sono ricalcolati e una discrepanza è dichiarata come `digest_mismatch` senza bloccare l'esportazione; un oggetto assente dallo storage è elencato tra gli allegati mancanti. Un errore transitorio dello storage risponde `503 STORAGE_UNAVAILABLE`.

I limiti sono **5000 riferimenti**, **200 allegati** e **256 MiB** complessivi di allegati: il superamento risponde `413 HANDOVER_EXPORT_TOO_LARGE` con `limit` e `resource` (`refs`, `attachments` o `attachment_bytes`), prima di avviare lo streaming o scrivere l'audit. Prima di trasmettere la risposta il server scrive una voce di audit `read` sul fascicolo; se l'audit non è disponibile risponde `503 AUDIT_UNAVAILABLE` senza inviare il pacchetto. L'esportazione non è una firma digitale o qualificata e non ricalcola uno stato di rilascio.

## Eccezioni

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/exceptions` | autenticato | Aggregatore in sola lettura di sette regole, sul cantiere indicato o su tutti i cantieri accessibili. Nessuna scrittura e nessuna riga creata. |

Parametri di query: `site_id` (o `siteId`, UUID), `rule`, `urgency` (`critical`, `high`, `attention`), `limit` (1–500, predefinito 200), `include_future_planned` (booleano `true`/`false`/`1`/`0`, predefinito `false`) e le soglie `ncr_days` (1–365, predefinito 7), `wir_days` (0–365, predefinito 0), `punch_days` (0–365, predefinito 0), `correspondence_days` (1–365, predefinito 7), `commitments_days` (7–90, predefinito 14) e `attendance_grace_minutes` (0–720, predefinito 0). Un parametro sconosciuto, un UUID malformato, un `rule` o `urgency` sconosciuto o un intero fuori intervallo rispondono `400 VALIDATION_ERROR`. Un cantiere non accessibile risponde `404 SITE_NOT_FOUND`. Senza `site_id` l'ambito copre tutti i cantieri accessibili del chiamante.

La risposta `200` contiene `computedAt`, `scope: { siteId, accessibleSiteCount }`, `allClear`, `partialData`, `summary: { total, byUrgency, evaluatedRules, unavailableRules }`, `sites` (id, codice, nome, giorno operativo) e `rules`. Ogni regola ha `id`, `module`, `status` (`ok`, `partial` o `unavailable`), `unavailableReason`, `threshold`, `freshness`, `count` (`null` quando non disponibile, mai zero inventato) e `items`. Ogni voce ha `id`, `siteId`, `siteCode`, `siteName`, `ruleId`, `module`, `urgency`, `reference`, `title`, `status`, `ageDays`, `ageKind`, `occurredAt`, `expectedOwner`, `target` e `meta`. `partialData` è `true` se almeno una regola non è `ok`; `allClear` lo è solo senza dati parziali, con `total` zero e almeno una regola valutata. Le regole senza modulo concesso in nessun cantiere dell'ambito sono omesse, non contate come zero. Le voci sono ordinate per urgenza, anzianità decrescente, priorità di regola (`itp_hold_blocking`, `punch_blocking_open`, `wir_pending_inspection`, `ncr_open_overdue`, `correspondence_unanswered_overdue`, `attendance_missing_operational_day`, `commitments_missed_no_reason`), codice cantiere e identificativo; `limit` taglia l'elenco complessivo e i conteggi per regola riflettono le voci restituite.

Le sette regole:

- `ncr_open_overdue` (`quality`): NCR non `closed`/`cancelled` con anzianità dalla creazione almeno `ncr_days`; urgenza critica per gravità critica o anzianità almeno doppia della soglia.
- `wir_pending_inspection` (`quality`): WIR `requested` con anzianità dalla richiesta almeno `wir_days`; critica se collegata a un ITP `hold` o da almeno 3 giorni.
- `itp_hold_blocking` (`quality`): punti ITP `hold` non `released` in stato attivo (`ready`, `verified`, `rejected`) oppure `planned` con inizio pianificato passato o assente; di default i piani futuri sono esclusi salvo `include_future_planned=true`. Critica per `rejected`, `verified` o inizio pianificato passato.
- `punch_blocking_open` (`quality`): rimanenze `blocking` non terminali con anzianità dalla richiesta almeno `punch_days`; critica se `open`/`in_progress` da più di 3 giorni o se l'area è inclusa nell'ultima revisione emessa di un fascicolo (pubblicata o sostituita, non una bozza più recente).
- `commitments_missed_no_reason` (`tasks`): impegni `mancato` con giorno promesso nella finestra di `commitments_days` giorni e motivo mancante, `to_determine` o `other` senza nota; se nella finestra non c'è alcun impegno la regola è `unavailable` con `no_commitments_in_window`.
- `attendance_missing_operational_day` (`workforce_presence`): giorno operativo senza righe `work_days` dopo la grazia (`attendance_grace_minutes`) dall'inizio del giorno operativo; se non esiste una sorgente HR promossa né storico `work_days` la regola è `unavailable` con `hr_source_not_configured`. Urgenza alta se sono passate più di 4 ore o se mancano presenze anche nel giorno operativo precedente.
- `correspondence_unanswered_overdue` (`documents`): corrispondenze `open` con risposta richiesta; conta una scadenza superata, oppure senza scadenza l'anzianità dalla trasmissione (in uscita) o dalla creazione (in entrata) di almeno `correspondence_days`; critica oltre il doppio della soglia o quando la scadenza è superata da almeno `correspondence_days`.

## Panoramica e assistente

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/dashboard?site_id=` | membro | Quattro indicatori, earned value, deviazioni per stato, avanzamento per sezione, ore per settimana |
| GET | `/api/dashboard/layout?site_id=` | membro | Layout personale: `widgets` e `custom` |
| PUT | `/api/dashboard/layout` | membro | `{ site_id, widgets }`; salva il layout personale |
| DELETE | `/api/dashboard/layout?site_id=` | membro | Ripristina il layout predefinito |
| GET | `/api/report?site_id=` | membro | Due tabelle e un blocco earned value: avanzamento e deviazioni per macro-area |
| POST | `/api/assistant/chat` | membro di un cantiere con assistente attivo e autorizzato | `{ site_id, messages, view, language }`; risposta in sola lettura con citazioni |

La dashboard calcola i valori dalle tabelle del cantiere: deviazioni per stato, media dell'avanzamento effettivo per sezione (con il pianificato), ore per settimana, importi dei reclami e blocco `earnedValue`. La media per sezione include anche le voci senza tipo di avanzamento, per le quali vale il valore importato.

L'assistente risponde nella lingua richiesta (`it` o `en`) e cita i record con `family`, `id` e `label`. Il tempo massimo del cantiere copre tutte le chiamate al provider e le consultazioni dei dati necessarie alla risposta. Prima del budget e di ogni chiamata al provider il server verifica che la dichiarazione di trattamento sia valida, coperta dall'informativa approvata e uguale all'autorizzazione registrata per il cantiere; in caso contrario fallisce chiuso senza inviare dati e senza ripiego su un altro provider, modello, regione, conservazione o versione. Le domande di valutazione, giudizio, confronto o classifica delle prestazioni individuali dei lavoratori sono rifiutate senza chiamare il provider.

| Risposta | Condizione |
| :-- | :-- |
| `409 ASSISTANT_DISABLED` | L'assistente è disattivato per il cantiere. |
| `409 ASSISTANT_AUTHORIZATION_REQUIRED` | Manca un'autorizzazione del titolare o la dichiarazione non è valida o coperta dall'informativa approvata. |
| `409 ASSISTANT_AUTHORIZATION_STALE` | L'autorizzazione non corrisponde più alla dichiarazione o alla configurazione effettiva. |
| `504 ASSISTANT_TIMEOUT` | È scaduto il tempo massimo di risposta. |
| `503 ASSISTANT_NOT_CONFIGURED` | Il provider non è configurato sul server. |
| `503 ASSISTANT_AUTH` | Il provider ha rifiutato l'autenticazione. |
| `429 ASSISTANT_RATE_LIMITED` | È stato raggiunto un limite di richieste. |
| `502 ASSISTANT_UNAVAILABLE` | Il provider è irraggiungibile, restituisce un errore o una risposta non valida. |

Il layout della Panoramica è personale per utente e cantiere. `widgets` è un elenco da 1 a 11 identificativi distinti del catalogo fisso: quattro indicatori (`kpi_open_deviations`, `kpi_booked_hours`, `kpi_open_claims`, `kpi_settled_claims`) e sette pannelli (`deviations_by_status`, `progress_by_section`, `hours_by_week`, `earned_value`, `priority_work`, `daily_pulse`, `journal_today`). Senza layout salvato la risposta è il predefinito con `custom: false`; un elenco vuoto, con duplicati o con identificativi sconosciuti è rifiutato con `400 LAYOUT_INVALID`.

`/api/report` restituisce i dati del report stampabile: `site` con `code` e `name`, `generated_at` in UTC, `progress`, `deviations` ed `earnedValue`. Ogni riga di `progress` ha `area`, `items`, `actual`, `planned` e `source` (`computed`, `imported` o `mixed`); ogni riga di `deviations` ha `area`, `total`, `open`, `closed` e `by_status` con `{ status, count }`. Le deviazioni sono raggruppate per area PLC (`plc_area`, altrimenti `Senza sezione`) e ordinate per totale decrescente; `closed` somma `closed` e `rejected`, mentre uno stato mancante resta aperto.

`earnedValue` ha `available` (falso quando mancano le ore pianificate, con `reason: "NO_PLANNED_HOURS"`), `bac_hours`, `ev_hours`, `pv_hours`, `ac_hours`, `cpi`, `spi`, `items_total`, `items_without_hours` e `by_section` (con `section`, `ev_hours`, `pv_hours`, `bac_hours` e `cpi`). Il BAC è la somma delle ore pianificate delle voci o dei nodi WBS collegati; `EV = BAC × avanzamento effettivo / 100`, `PV = BAC × avanzamento pianificato / 100`, `AC` è la somma delle ore registrate in app; `CPI = EV / AC` e `SPI = EV / PV`, `null` quando il denominatore è zero o manca.

Il dashboard include `workDays` (solo `operationalDate` e `workTime`, con `null` preservati) e `hoursCoverage`: ore registrate in app nel periodo completo (`appBookedHours`), estremi delle date operative delle registrazioni (`bookedFrom`, `bookedTo`), numero di giornate (`workDays`) e giornate con ore sorgente (`sourceWorkDays`). `sourceWorkTime` è il totale solo se tutte le giornate hanno ore sorgente; altrimenti è `null`. `knownSourceWorkTime` somma solo le giornate note, o è `null` se nessuna è nota. Ogni settimana di `hours` espone `hours` per la visualizzazione e `hoursExact` per i calcoli: il totale della finestra si ottiene sommando `hoursExact` delle settimane mostrate. Questi dati coprono tutte le giornate del cantiere, anche senza registrazioni. Nessuna ora mancante viene sostituita con zero. Il KPI conserva le ultime sei settimane disponibili; il totale del periodo e la differenza fuori finestra sono mostrati separatamente. I calcoli di `earnedValue` restano invariati e usano tutte le prenotazioni app. La presenza di ore sorgente non prova che tutte le ore siano prenotate.

## Stato importazioni

Lo **Stato importazioni** è un riepilogo in sola lettura dell'ultimo bundle completo per ogni ambito di progetto: è lo stesso contenuto della vista **Stato importazioni** (vedi [Stato importazioni](../../moduli/reporting/)). Il server ricava il perimetro dalla sessione e ignora i parametri di query come `site_id`.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| GET | `/api/reporting/overview` | membro con modulo `reporting` in almeno un cantiere | `{ configured, scopes }`; nessun parametro |

`configured` è `false` quando il server non ha la connessione al database di reporting (`REPORTING_DATABASE_URL` mancante o vuota): la risposta è comunque `200`, con `scopes` vuoto, e nessuna query viene eseguita. Con la connessione configurata, `scopes` elenca un elemento per ambito autorizzato: `scopeId`, `projectReference` (`null` se assente), `exportDate` (`YYYY-MM-DD` o `null`), `loadedAt` (ISO 8601 o `null`), `counts` con le sei famiglie `employees`, `work_days`, `time_schedule`, `site_progress_items`, `daily_logs` e `deviations`, `totalRows` e `qualityIssues`.

L’accesso per cantiere usa le associazioni esplicite già configurate per gli import di WBS, personale, avanzamento e scostamenti. L’utente deve avere accesso al reporting in ogni cantiere associato all’ambito, anche quando lo usano più famiglie di import. Se nessun ambito rientra nel perimetro, la risposta è `200` con `scopes` vuoto e il database di reporting non viene interrogato. L’accesso globale richiede un ruolo owner attivo e l’ID dell’utente autenticato nella variabile server `REPORTING_GLOBAL_OWNER_IDS`, con valori separati da virgole. Per impostazione predefinita è disabilitato.

I conteggi sono interi non negativi e `totalRows` è la loro somma. La risposta non contiene righe di dettaglio, payload di origine né identificativi di caricamento. Gli ambiti sono ordinati per riferimento progetto e identificativo, e la lettura avviene in una sola transazione `REPEATABLE READ READ ONLY`, così metadati e conteggi descrivono lo stesso caricamento.

La rotta accetta solo `GET`: gli altri metodi rispondono `404`. Senza sessione valida la risposta è `401`; se il modulo non è consentito in nessun cantiere del membro è `403 MODULE_FORBIDDEN`; se il database di reporting non risponde è `503 REPORTING_UNAVAILABLE`, con messaggio generico e senza dettagli dell'errore. Lo Stato importazioni non ha rotte di export o di scrittura.

## Import degli export di pianificazione

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| POST | `/api/import/preview` | owner/editor | `{ site_id, family, filename, data_base64 }`; non scrive nulla |
| POST | `/api/import/apply` | owner/editor | Come sopra, più `preview_token` |
| GET | `/api/import-mappings?site_id=` | owner/editor | Un elemento per famiglia: `family`, `aliases`, `identity`, `custom`, `columns`, `required`, `fields` |
| PUT | `/api/import-mappings` | owner/editor | `{ site_id, family, aliases, identity }`; salva o sostituisce la mappatura |
| DELETE | `/api/import-mappings/{family}?site_id=` | owner/editor | Rimuove la mappatura salvata e torna ai default |
| GET | `/api/import/template?family=` | utente autenticato | Modello xlsx della famiglia: intestazioni canoniche e una riga di esempio |

`family` vale `employees`, `work_days`, `time_schedule`, `site_progress_items`, `deviations` o `daily_log`. Il file è un xlsx fino a **20 MiB**, inviato in base64. L'anteprima restituisce i conteggi `added`, `updated`, `unchanged`, `removed`, `rejected`, i campioni delle righe rifiutate e un `preview_token` valido **15 minuti**. L'applicazione verifica che file, famiglia, righe e mappatura siano gli stessi dell'anteprima; le righe assenti non vengono cancellate e il conteggio `removed` applicato è sempre zero.

`GET /api/import/template` restituisce un file xlsx (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, scaricato come `SiteAssistant-<family>-modello.xlsx`) con un solo foglio: la prima riga contiene le intestazioni canoniche della famiglia, la seconda una riga di esempio con valori fittizi. Non richiede `site_id` e non legge né scrive dati di cantiere: basta una sessione autenticata, di qualsiasi ruolo. La famiglia mancante o sconosciuta è rifiutata con `400 UNKNOWN_FAMILY`. La risposta è `Cache-Control: private, no-store`.

La mappatura è per cantiere e famiglia e si applica anche alle chiamate API: `aliases` associa ogni campo a un elenco di intestazioni alternative, `identity` elenca in ordine i campi che riconoscono la riga. Gli alias devono essere univoci, non vuoti e di massimo **80 caratteri**; `identity` deve contenere almeno un campo, senza duplicati. Una mappatura non valida è rifiutata con `MAP_INVALID`; un alias e una colonna canonica in disaccordo sullo stesso campo con `AMBIGUOUS_COLUMNS`. Se la mappatura cambia dopo l'anteprima, la conferma è rifiutata con `PREVIEW_MISMATCH` (409).

## Allegati

Gli allegati a **attività, diario, deviazioni, eventi HSE e ispezioni HSE** si caricano anche dall'interfaccia; per il cantiere restano solo via API. La rimozione è solo via API. `entity_type` vale `task`, `diary`, `site`, `deviation`, `hse_event`, `hse_inspection` o `client_message`; un evento HSE deve esistere e non essere eliminato, un'ispezione HSE deve esistere. Per un messaggio al cliente valgono le regole della sezione [Comunicazioni al cliente](#comunicazioni-al-cliente): un solo documento, 10 MiB, tipi ammessi più estesi, scrittura a owner ed editor solo finché il messaggio è in bozza o respinto.

| Metodo | Percorso | Accesso | Note |
| :-- | :-- | :-- | :-- |
| POST | `/api/attachments` | owner/editor | Carica un file (base64) |
| GET | `/api/attachments?site_id=&entity_type=&entity_id=` | membro; per `hse_event` owner/editor/verifier | Metadati degli allegati |
| GET | `/api/attachments/{id}` | membro; per `hse_event` owner/editor/verifier | Scarica i byte |
| DELETE | `/api/attachments/{id}` | owner/editor | Elimina |

Per gli allegati a un evento HSE valgono le regole del registro: servono il modulo HSE e un ruolo tra owner, editor e verificatore per la lettura; caricamento ed eliminazione restano a owner ed editor. Un evento eliminato nasconde i suoi allegati: l'elenco non li restituisce e il download risponde `404 HSE_NOT_FOUND`. Gli allegati a un'ispezione HSE seguono la stessa matrice del registro HSE; anche per loro caricamento ed eliminazione restano a owner ed editor, e un allegato si vede solo se l'ispezione esiste nello stesso cantiere. Ogni download di un allegato HSE — di un evento o di un'ispezione — scrive una voce `read` nel registro di audit, con id e nome del file; se la scrittura fallisce il download riesce comunque. La descrizione facoltativa del modulo di caricamento serve solo all'avviso nell'interfaccia: non viene inviata né salvata.

Sono ammessi file fino a **15 MiB**, di tipo immagine o PDF (`UNSUPPORTED_MEDIA_TYPE`, `ATTACHMENT_TOO_LARGE`). Il caricamento e l'eliminazione sono riservati a owner ed editor; la lettura a tutti i membri, con l'eccezione HSE qui sopra. Prima di registrare l'allegato l'applicazione rilegge i byte salvati e confronta il checksum: se non coincide, il file viene rimosso e la risposta è `502`.

### Provenienza e collegamenti delle evidenze

Per `task`, `diary`, `site` e `deviation`, `POST /api/attachments` richiede `provenance: { "source": "file", "reason": "Verifica di posa"}`. `source` (1–80 caratteri) identifica l’origine dichiarata e `reason` (1–1000) il motivo o la fase. L’interfaccia distingue la selezione file dal selettore fotocamera (`file`, `camera`). Il server registra `uploaded_by` dalla sessione e `created_at` in UTC. I metadati dei file preesistenti restituiscono `provenance: null` quando la provenienza non era registrata. Un nuovo caricamento incompleto restituisce `400 ATTACHMENT_PROVENANCE_REQUIRED`.

Il caricamento può includere `location: { placeId, assetId }` con almeno un UUID attivo dello stesso cantiere. Si può indicare esplicitamente un luogo diverso dalla posizione dell’asset, per esempio per una foto scattata in officina. Con il solo asset il percorso è vuoto. Senza contesto esplicito, un nuovo allegato a un’attività con ubicazione corrente conserva il percorso già registrato dall’attività. Per i file precedenti la lettura mostra l’ubicazione dell’attività valida alla data del caricamento, o la sua prima ubicazione registrata se il caricamento la precede.

| Metodo | Percorso | Risposta |
| :-- | :-- | :-- |
| GET | `/api/places/{id}/evidence`, `/api/assets/{id}/evidence` | Array di allegati visibili, ciascuno con `uploader_name` e l’array `locations` delle associazioni al record, comprese quelle storiche |
| GET | `/api/attachments/{id}/location` | Oggetto con `current`, `history` e `inherited`. `inherited` espone il contesto leggibile dei file preesistenti |
| PUT | `/api/attachments/{id}/location` | Crea una revisione con `placeId`, `assetId` e `expectedLinkId` facoltativo. Passare `null` come revisione attesa per verificare che il collegamento corrente sia assente |
| DELETE | `/api/attachments/{id}/location?linkId={linkId}` | Termina la revisione indicata, restituisce `204` anche se era già terminata |

Le revisioni espongono ID, versione, `source` (`attachment` o `task`), `place_id`, `asset_id`, `recorded_path`, istante e autore di collegamento, eventuale chiusura e riferimenti risolti con nomi e stati correnti. L’archiviazione, l’installazione e la sostituzione lasciano leggibili il percorso registrato e il file nel record originale. L’eliminazione fisica di un file presente nella storia restituisce `409 ATTACHMENT_EVIDENCE_IN_USE`.

La lettura su entrambe le schede e il download applicano l’appartenenza al cantiere e i permessi del modulo titolare, anche per viewer e verificatori. Il collegamento esplicito al solo luogo è riservato a owner e demo user abilitati. Il collegamento a un asset, con luogo facoltativo, richiede un ruolo di scrittura e il permesso `assets_write`, oltre al diritto di scrittura nel modulo titolare. I demo user operano nel proprio sandbox.

Per ripetere `POST` e `PUT` dopo una risposta persa, inviare lo stesso `Idempotency-Key` (UUID) con i medesimi dati. Dopo aver ricontrollato i permessi, il server restituisce la risposta salvata. Il riuso per una richiesta diversa restituisce `409 IDEMPOTENCY_KEY_REUSED`, mentre una revisione attesa superata restituisce `409 ATTACHMENT_LOCATION_CHANGED`. Una nuova richiesta con luogo archiviato o asset non disponibile restituisce `409`. I riferimenti di un altro cantiere restituiscono `422` se visibili all’utente e `404` se inaccessibili.

## Limiti di richiesta e paginazione

Il limite generale per le richieste a `/api/` usa una finestra mobile di un minuto con **600 richieste per utente autenticato** e **60 per indirizzo di rete** per le richieste anonime. Login, password dimenticata, cambio password e rotte di invito usano i propri limiti. Oltre il limite la risposta è `429 RATE_LIMITED` con l'intestazione `Retry-After` in secondi. Per il limite generale, `X-RateLimit-Remaining` indica quante richieste restano nella finestra. I valori si cambiano con le variabili `RATE_LIMIT_USER_PER_MIN` e `RATE_LIMIT_ANON_PER_MIN`.

Tutti i contatori sono in memoria e **per processo Node**, azzerati al riavvio. Il deployment supportato è un solo processo Node per istanza applicativa; non esiste un budget condiviso fra worker o istanze, né un limitatore su database o Redis. Con più processi o istanze occorre limitare al reverse proxy esterno oppure definire un intervento futuro separato, non implementato.

Le liste di **attività**, **diario**, **deviazioni**, **avanzamento di cantiere**, **consuntivazione ore** e **registro di audit** accettano `limit` (default **50**, massimo **200**) e `offset` (default 0). Valori non interi o fuori intervallo sono rifiutati con `400 VALIDATION_ERROR`. La risposta resta un array; il totale, il limite applicato e l'offset arrivano nelle intestazioni `X-Total-Count`, `X-Limit` e `X-Offset`. L'applicazione chiede 200 righe per le viste che caricano l'elenco intero, quindi nessuna vista perde record.

## Errori

Le risposte d'errore includono i campi `{ "error": "messaggio", "code": "CODICE" }`. I codici più comuni: `VALIDATION_ERROR` (400), `INVALID_CREDENTIALS` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `DUPLICATE_SITE_CODE` e `DUPLICATE_DIARY` (409), `INVALID_TRANSITION` e `TIME_BOOKING_DUPLICATE` (409), `SEPARATE_PEOPLE_REQUIRED` (400), `NOTE_REQUIRED`/`REASON_REQUIRED` (400), `WEIGHTS_NOT_100` (400), `TOOL_INVALID` (400), `TOOL_FORBIDDEN` (403), `TOOL_NOT_FOUND` (404), `CERT_INVALID` (400), `CERT_FORBIDDEN` (403), `CERT_NOT_FOUND` (404), `HSE_INVALID` (400), `HSE_FORBIDDEN` (403), `HSE_NOT_FOUND` (404), `PO_NOT_FOUND`/`PO_ITEM_NOT_FOUND` (404), `PO_DUPLICATE_NUMBER`/`PO_DUPLICATE_LINE`/`PO_STATUS_CONFLICT` (409), `AUDIT_INVALID` (400), `FILE_TOO_LARGE` (413), `LINK_EXPIRED` (410), `MAP_INVALID` (400), `AMBIGUOUS_COLUMNS` (400), `PREVIEW_MISMATCH`/`PREVIEW_EXPIRED` (409), `ATTACHMENT_TOO_LARGE` (413), `UNSUPPORTED_MEDIA_TYPE` (415), `RATE_LIMITED` (429), `MAIL_NOT_CONFIGURED`/`MAIL_UNAVAILABLE` (503), `PRIVACY_NOTICE_UNAVAILABLE` (503), `PRIVACY_NOTICE_REACK_REQUIRED` (409), `PRIVACY_CONSENT_REQUIRED` (409), `PRIVACY_NOTICE_CHANGED` (409), `PRIVACY_NOTICE_ACKNOWLEDGEMENT_REQUIRED` (400), `ASSISTANT_NOT_CONFIGURED` (503), `WEBAUTHN_NOT_CONFIGURED` (503), `LAST_CREDENTIAL` (409, ultima passkey senza fallback password utilizzabile), `AUTH_REQUIRED` (401).

:::note
L'API non espone uno schema OpenAPI: le tabelle qui sopra sono il contratto corrente. Per lo schema dati completo vedi `database/README.md` nel repository.
:::
