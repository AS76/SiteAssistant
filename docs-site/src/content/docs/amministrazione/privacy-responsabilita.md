---
title: Privacy e responsabilità di installazione
description: Distribuzione autonoma, responsabilità sui dati e limiti reali delle funzioni privacy di SiteAssistant.
---

> **Ambito di questa guida.** SiteAssistant è software libero distribuito per installazioni autonome. Questa pagina non è un'informativa privacy dell'organizzazione che lo utilizza, una certificazione di conformità, né consulenza legale. **La demo pubblica deve essere utilizzata soltanto con dati sintetici e non riservati.**

## Un'applicazione utilizzabile in Paesi diversi

SiteAssistant può essere scaricato, installato e adattato secondo la sua licenza [AGPL-3.0-only](https://github.com/AS76/SiteAssistant/blob/main/LICENSE). Il progetto non fornisce, come modello di distribuzione ordinario, un servizio SaaS centralizzato nel quale tutte le aziende devono caricare i propri dati.

Ogni organizzazione che lo adotta deve individuare le norme applicabili al **trattamento concreto** dei dati, valutare configurazione, infrastruttura e fornitori, stabilire finalità e autorizzazioni e predisporre le misure necessarie **prima** di usare dati personali reali. Il software e la licenza non attribuiscono automaticamente una base giuridica al trattamento.

La lingua dell'interfaccia (**IT/EN**), il luogo del server e il campo tecnico `jurisdiction` **non stabiliscono da soli** la legge applicabile. Nella versione esaminata il campo `jurisdiction` ammette soltanto `IT` e `UK` per alcune funzioni applicative: non costituisce una certificazione legale, né un sistema generale di regole per tutti i Paesi. In altri ordinamenti l'organizzazione deve verificare quali funzionalità richiedano adattamento.

## Chi decide e chi tratta i dati

| Situazione | Responsabilità da valutare |
| --- | --- |
| Azienda che installa SiteAssistant e decide perché e come utilizzare i dati | Normalmente agisce da **titolare del trattamento** per quelle finalità, salvo differenti rapporti con altre organizzazioni. |
| Committente, impresa principale e subappaltatori che partecipano allo stesso progetto | Possono essere titolari distinti, contitolari o avere altri ruoli; la matrice tecnica degli accessi non determina il ruolo giuridico. |
| Provider cloud, amministratore esterno o supporto che tratta dati per conto dell'organizzazione | Può essere **responsabile del trattamento**; servono, ove applicabili, istruzioni e accordi conformi alla legge. |
| Autore che pubblica soltanto il codice e non accede ai dati delle installazioni indipendenti | Non è automaticamente responsabile del trattamento dei dati presenti su quelle installazioni. |
| Soggetto che gestisce la demo pubblica o presta separatamente un servizio con dati e accessi propri | Deve valutare le responsabilità relative **a quel servizio**, indipendentemente dalla distribuzione del codice. |

Questi ruoli si valutano in base alle attività effettive, non semplicemente al nome di un contratto, al ruolo `owner` nell'applicazione o alla licenza open source.

## Quali dati possono essere presenti

<!-- claim:queued-blobs — the statement is the "Copie e metadati" bullet below -->
- **Persone e lavoro:** account, nomi, imprese, qualifiche, presenze, ore, assegnazioni, cronologie e identificativi di chi ha effettuato operazioni.
- **Inviti:** email del destinatario, identità dell'invitante, lingua, eventuali cantiere e ruolo, esiti di invio e registrazioni di audit. Il database conserva l'hash del token. Il link scade dopo 72 ore, mentre i record e l'audit seguono la politica di conservazione dell'installazione.
- **Dati di cantiere:** attività, diario, WBS, avanzamento, deviazioni, HSE, impatti economici e report. I campi liberi possono contenere dati personali anche quando non sono previsti come tali.
- **Dati potenzialmente sanitari:** la categoria strutturata delle visite mediche è esclusa dal modulo Idoneità, ma testi liberi, esiti, note o fotografie possono comunque rivelare condizioni di salute, e nessuna funzione esamina i contenuti per rilevarle. Anche un'informazione sintetica di idoneità può richiedere tutele particolari.
- **Copie e metadati:** allegati, esportazioni, backup, dati memorizzati nel browser e operazioni accodate offline. Le sessioni conservano anche indirizzo IP, user-agent e metadati di autenticazione; i registri di audit possono contenere attore, data, valori precedenti e successivi dei record modificati o eliminati e accessi agli allegati HSE. Le copie offline della PWA includono elenchi e metadati degli allegati, **non** i relativi file binari. Fa eccezione un allegato caricato offline e non ancora sincronizzato: il file resta nel database locale del browser (IndexedDB), senza cifratura locale, anche durante la quarantena. La quarantena non rimuove l'operazione accodata né il suo allegato: restano sulla periferica fino alla sincronizzazione, allo scarto esplicito o alla scadenza della quarantena (30 giorni).

Limitare i campi inseriti, gli allegati e le persone autorizzate. Evitare diagnosi, referti e dettagli sanitari nelle note operative salvo che il loro trattamento sia realmente necessario e lecito.

Il registro degli accessi alla demo e le altre voci documentate dal progetto sono nell'[inventario dei trattamenti](../inventario-trattamenti/).

## Dove vanno i dati in un'installazione autonoma

Il database applicativo è **SQLite per impostazione predefinita**, con PostgreSQL come alternativa. Non è previsto un servizio centrale obbligatorio dell'autore né un invio automatico di telemetria o analytics nelle funzioni esaminate. **Questo non significa che ogni funzione sia completamente locale.**

<!-- claim:geocoding-no-fallback — the statement is the "Ricerca indirizzi" row below -->
| Componente | Comportamento attuale da considerare |
| --- | --- |
| Database | Dati nell'installazione configurata dall'organizzazione: SQLite o PostgreSQL. |
| Allegati | Richiedono storage oggetti compatibile S3 configurato; nella versione esaminata non c'è un'alternativa automatica su disco. |
| Invio email | Inviti e recupero password usano il servizio email configurato. Per gli inviti il servizio riceve l'indirizzo del destinatario e il link monouso; nessuna email contiene una password. |
| Assistente AI | Funzione opzionale: senza chiave del provider non risponde. Se abilitata, invia domande e risultati delle interrogazioni al servizio LLM. La chiave si legge da `ASSISTANT_API_KEY`; la variabile storica `DEEPSEEK_API_KEY` è letta solo come ripiego quando la prima manca. Con `ASSISTANT_API_KEY` la `ASSISTANT_BASE_URL` è obbligatoria e la richiesta fallisce senza inviare nulla se manca; l'endpoint predefinito **DeepSeek** resta solo per le installazioni con `DEEPSEEK_API_KEY`. Un endpoint compatibile può essere configurato, anche auto-ospitato. L'attivazione per cantiere richiede una dichiarazione di trattamento lato server in `ASSISTANT_DISCLOSURE_JSON` (provider, modello, regione verificata, categorie di dati, conservazione, uso e versione dell'informativa) e che l'informativa approvata riporti la stessa versione e una riga `services` che copra insieme provider e regione. Prima di attivare, il titolare vede questi dati e deve confermarli esplicitamente; il server calcola un'impronta della dichiarazione e della configurazione effettiva (origine dell'endpoint, modello e routing, mai la chiave) e blocca attivazione e chat se l'autorizzazione manca, non corrisponde o non è valida. Un cantiere già attivo senza autorizzazione resta bloccato finché il titolare non autorizza di nuovo. Le modifiche a provider, modello, regione, categorie, conservazione, uso, versione dell'informativa o configurazione effettiva invalidano l'autorizzazione fino a una nuova presa visione; non c'è ripiego automatico su un altro provider, modello, regione, conservazione o versione. La dichiarazione è un'attestazione dell'operatore letta dal software, non una verifica indipendente del contratto con il fornitore, dell'accordo sul trattamento (DPA), della regione effettiva o dell'informativa. L'assistente si disattiva per l'intera istanza con `ASSISTANT_INSTANCE_DISABLED=1` e, per singolo cantiere, dall'interruttore del cantiere, spento per impostazione predefinita; non esiste un interruttore per singolo utente. `ASSISTANT_PROVIDER_JSON` è un oggetto JSON opzionale per il routing del provider compatibile: viene validato con una whitelist, non può sovrascrivere i parametri della richiesta e, se malformato, l'assistente fallisce chiuso. Non è usato dai provider diretti che non lo supportano. |
| Ricerca indirizzi | È disattivata per impostazione predefinita (`GEOCODE_PROVIDER=off`): nessuna richiesta in uscita e risultati vuoti; le funzioni di cantieri, attività e diario funzionano senza ricerca. Nessun servizio viene contattato se l'operatore non sceglie esplicitamente un fornitore; la sola chiave `GOOGLE_MAPS_API_KEY` non attiva nulla. Con `GEOCODE_PROVIDER=nominatim` interroga **Nominatim** (dati OpenStreetMap) inviando il testo dell'indirizzo e lo User-Agent del server (non l'IP del browser); con `GEOCODE_PROVIDER=google` e `GOOGLE_MAPS_API_KEY` usa **Google Maps** inviando la richiesta dell'indirizzo e la chiave (non l'IP del browser); `google` senza chiave fallisce chiuso come `off`. Un errore o un risultato vuoto non viene inoltrato a un altro servizio: non c'è ripiego automatico tra Nominatim e Google Maps. Un valore non riconosciuto fallisce chiuso come `off`. `GEOCODE_PROVIDER=off` disattiva tutte le ricerche esterne di indirizzi (zero richieste in uscita). |
| Reporting | Può usare un database separato opzionale. |
| Uso offline | Con operazioni in coda, l’uscita esegue un blocco locale: rimuove copia e cache, mette in quarantena le operazioni e tenta il logout server se online. Le operazioni restano recuperabili solo dopo l’accesso con l’identità originale; la schermata di blocco mostra il tempo restante della quarantena (massimo 30 giorni) e un comando per scartarle, e alla scadenza la riapertura dei dati offline elimina coda, copia e cache di quello spazio. Il replay non usa mai un’identità memorizzata: verifica l’account corrente dal server prima di ogni invio, quindi la precache o la sincronizzazione non possono sovrascrivere l’identità. Offline non è possibile revocare il cookie HttpOnly: la sessione server resta valida fino al ritorno della connessione. Non è implementata una cifratura locale. |

Il soggetto che effettua l'installazione deve censire i fornitori effettivi, localizzazioni, contratti, accessi e trasferimenti. La configurazione della demo pubblica non è una configurazione obbligatoria per le altre installazioni.

### Variabili di configurazione che riguardano la privacy

Le variabili non impostate o vuote valgono come assenti. L'elenco completo dei valori di esempio è in `.env.example` nel repository.

| Variabile | Valore quando non è impostata | Effetto |
| --- | --- | --- |
| `INVITATIONS_OPEN` | chiuso | `1` o `true` consente di creare nuovi inviti |
| `ACCESS_REQUESTS_OPEN` | chiuso | `1` o `true` riapre il modulo pubblico di richiesta di accesso; richiede un'informativa approvata e pubblicata |
| `ASSISTANT_INSTANCE_DISABLED` | spento | `1` o `true` disattiva l'assistente per l'intera istanza |
| `GEOCODE_PROVIDER` | `off` | `off` (predefinito) disattiva la ricerca indirizzi; `nominatim` attiva esplicitamente Nominatim; `google` richiede esplicitamente `GOOGLE_MAPS_API_KEY` e senza chiave fallisce chiuso come `off`; la sola chiave non attiva nulla; un valore non riconosciuto fallisce chiuso come `off` |
| `GOOGLE_MAPS_API_KEY` · `NOMINATIM_URL` | non impostata · istanza pubblica di Nominatim | credenziali o endpoint del fornitore scelto esplicitamente; la chiave da sola non attiva la ricerca; nessun ripiego fra i fornitori |
| `PRIVACY_CONFIG_JSON` · `PRIVACY_CONFIG_FILE` | non impostata | configurazione dell'informativa; va tenuta fuori dal repository |
| `ASSISTANT_DISCLOSURE_JSON` | non impostata | dichiarazione del trattamento AI come oggetto JSON chiuso; vuota, non valida o non coperta dall'informativa approvata blocca attivazione e chat; va tenuta fuori dal repository |

## Stato dell'informativa

Il testo delle pagine informative non è scritto nel codice: dipende da una configurazione che l'organizzazione fornisce all'installazione. La configurazione inline è passata con la variabile d'ambiente `PRIVACY_CONFIG_JSON` (preferita per le installazioni ospitate); un path di file resta supportato con `PRIVACY_CONFIG_FILE` per esecuzioni locali. La configurazione deve restare fuori dal repository.

La configurazione dichiara uno stato, e lo stato decide che cosa il sito può mostrare.

<!-- claim:notice-503-neutral -->
- **Esempio** (`example`): configurazione assente o incompleta. Le pagine informative non vengono pubblicate: la risposta è `503`, la pagina mostra un messaggio neutro che rimanda a un secondo momento e l'URL è escluso dai motori di ricerca. I nomi dei campi mancanti restano nella validazione interna e non vengono mostrati ai visitatori. Anche in questo stato il piè di pagina dell'applicazione collega le pagine informative (che rispondono `503`) e la pagina delle condizioni: l'endpoint `GET /api/notice-status` restituisce `{"privacy": false, "cookie": false, "contact": null}`.
- **In revisione legale** (`pending-legal-review`): la configurazione è completa, ma nessuno l'ha ancora approvata. L'informativa è leggibile, con un avviso permanente che la dichiara non definitiva, ed è esclusa dai motori di ricerca.
- **Approvata** (`approved`): richiede chi ha approvato, quando e il riferimento della revisione. Solo in questo stato l'informativa è presentata come definitiva, con versione e data di aggiornamento.

Una configurazione che si dichiara approvata senza quei tre riferimenti viene trattata come in revisione: il sistema non può attribuirsi un'approvazione che nessuno ha dato. Lo stato non si modifica dall'interfaccia né con un parametro della richiesta.

L'accesso è **su invito personale** e il modulo pubblico è chiuso per impostazione predefinita: `POST /api/auth/request` risponde `403` con il codice `ACCESS_REQUESTS_CLOSED` prima di creare righe o inviare email, e `GET`/`POST /api/auth/request/decide` risponde `403` con lo stesso codice; login, inviti, attivazione e recupero password non dipendono da questa chiusura. La chiusura non dipende dallo stato dell'informativa: vale negli stati `pending-legal-review`, `approved` ed `example`. La variabile ambiente `ACCESS_REQUESTS_OPEN` con il valore `1` o `true` riattiva esplicitamente il flusso legacy: solo in quel caso, e solo se l'informativa è pubblicabile, `POST /api/auth/request` accetta le richieste; l'approvazione invia al richiedente **un link monouso per impostare la password** (30 minuti), mai una password in chiaro.

L'email di invito e la pagina di attivazione possono mostrare un collegamento a un'informativa pubblicata, prima che la persona scelga la password e quindi prima del primo dato inserito. **Il collegamento compare solo se `PRIVACY_NOTICE_URL` punta a un testo effettivamente pubblicato**: non esiste un indirizzo predefinito, perché l'informativa dentro l'applicazione risponde `503` finché non è pubblicabile e nessun'altra pagina dell'installazione è un'informativa. Finché la variabile manca, o non è un indirizzo `http`/`https` valido, l'email dice di chiedere l'informativa all'amministratore e la pagina non mostra alcun collegamento: meglio nessun link che un link a una pagina che non è l'informativa.

Quando l'informativa è pubblicata, la pagina di attivazione mostra anche una casella **facoltativa** con cui la persona dichiara di averne preso visione. La presa visione **non è un consenso e non è l'accettazione delle condizioni d'uso**: l'attivazione riesce anche senza spuntarla, e non viene registrato nulla se non esiste un'informativa pubblicata. Quando la casella è spuntata, l'installazione annota un evento `privacy_notice_acknowledged` nel registro degli eventi di autenticazione e una riga di presa visione (canale `activation`, versione dell'informativa mostrata), senza copiare il testo dell'informativa né aggiungere dati personali.

## Versioni dell'informativa e nuova presa visione

<!-- claim:notice-reack -->
La configurazione dell'informativa può dichiarare `notice.changeClass` (`editorial`, `non_substantial`, `substantial`, `new_consent`) e un `notice.changeSummary` facoltativo e limitato. La classe è una politica proposta dall'operatore o dal titolare e letta dal software, non un'approvazione legale né una dichiarazione di conformità. Se la classe manca o non è riconosciuta, il software la tratta come `substantial` e fallisce chiuso, senza ignorarla. Le modifiche `editorial` e `non_substantial` non bloccano l'uso normale. Una modifica `substantial` richiede la presa visione della versione corrente prima di accedere ai dati dei cantieri: dopo l'autenticazione il server risponde `409 PRIVACY_NOTICE_REACK_REQUIRED` alle API dei dati, in lettura e scrittura, inclusi import, export, amministrazione e assistente, finché la persona non conferma la versione esatta con una casella esplicita; il controllo è lato server e non è aggirabile offline. `new_consent` è distinta: il software risponde `409 PRIVACY_CONSENT_REQUIRED` e non registra una presa visione generica né la unisce a una casella unica con l'informativa; il consenso separato richiede un flusso dedicato. Restano disponibili login, logout, sessione, pagine e stato dell'informativa, cambio e recupero password, salute e file statici. Le versioni e le prese visioni sono conservate in tabelle append-only (`privacy_notice_versions`, `privacy_notice_acknowledgements`) con versione, classe, data/ora, utente e canale; le righe non vengono riscritte né eliminate. La presa visione non cambia ruoli, cantieri o dati. `GET /api/privacy/notice` e `POST /api/privacy/notice/ack` sono documentate nel riferimento API.

## Inviti e cancellazione del singolo account

La creazione di nuovi inviti è **sospesa per impostazione predefinita**: `POST /api/admin/invitations` risponde `403` con il codice `INVITATIONS_CLOSED`. È possibile riaprirla attivando la variabile ambiente `INVITATIONS_OPEN` con il valore `1` o `true`. Revoca, elenco, retry e attivazione degli inviti esistenti non sono bloccati.

Il modulo pubblico per aprire un account è **chiuso per impostazione predefinita**: `POST /api/auth/request` risponde `403` con il codice `ACCESS_REQUESTS_CLOSED` e nessuna decisione su richieste in sospeso può essere presa. L'accesso avviene su invito personale. È possibile riaprire il flusso legacy attivando la variabile ambiente `ACCESS_REQUESTS_OPEN` con il valore `1` o `true`; in quel caso resta valida la regola sull'informativa descritta sopra e l'approvazione invia un link monouso per impostare la password, mai una password in chiaro.

Per un'interessata o un interessato, la cancellazione dell'account è un'operazione manuale e su richiesta: `scripts/erasure-request.mjs` accetta un indirizzo email o un user id. Senza `--apply` il comando calcola i conteggi e i blocchi di integrità (conteggi account e lavoro, conteggi allegati, eventuale rimozione degli oggetti allegati) senza scrivere nulla; `--dry-run` è implicito. Con `--apply` esegue la cancellazione in una singola transazione: `--apply` non si combina con `--dry-run`, e `--force-with-work` richiede `--apply`. Gli eventi di autenticazione restano append-only: il comando di cancellazione non li elimina. Possono essere rimossi solo dalla manutenzione privilegiata di conservazione, oltre il periodo configurato (minimo 30 giorni).

Con `--mode tombstone` l'account non viene cancellato ma pseudonimizzato: l'email diventa `erased-<uuid>@erased.invalid`, il nome un indicatore fisso, la password viene neutralizzata, l'account viene disabilitato e sessioni, credenziali, permessi, membership, assegnazioni di ruolo e ogni altra riga di solo accesso vengono rimossi in una sola transazione; i record di lavoro, gli allegati e gli eventi di audit conservano l'UUID pseudonimo come attribuzione e nessun oggetto S3 o backup viene eliminato. Il comando rifiuta l'ultimo owner abilitato di un cantiere (`LAST_OWNER` con i codici cantiere) e gli account demo (`DEMO_ACCOUNT`); ripetere l'operazione su un account già pseudonimizzato non scrive nulla e non registra eventi duplicati. Restano determinanti la politica legale di conservazione e le decisioni del titolare.

Per le richieste degli interessati è disponibile anche un rapporto di sola lettura: `scripts/subject-report.mjs` seleziona la persona per email o id utente, per id di persona anagrafica (`--person`) o per numero di dipendente (`--employee-no`, con ambito cantiere opzionale `--site`; un numero presente in più cantieri senza ambito viene rifiutato con un errore opaco). Il comando apre il database locale in sola lettura e restituisce soltanto conteggi per tabella, con le indicazioni di classe e finalità della mappa dati e le categorie di diritto (export, rectification, erasure, restriction); non stampa email, nomi, nomi file, hash, token o testi liberi, e la nota fissa ricorda che non è una consulenza legale né una verifica dell'identità.

## Capacità del prodotto e obblighi dell'organizzazione

I ruoli per cantiere e i permessi per modulo sono strumenti utili, ma **non sostituiscono** la verifica delle autorizzazioni per finalità e categoria di dato. Il ruolo `owner` può accedere a **tutti i moduli del proprio cantiere**, indipendentemente dagli interruttori di accesso ai moduli; questi ultimi non restringono l'owner. Nella versione esaminata non esistono permessi a livello di singolo campo né un sistema completo di workflow per le richieste privacy degli interessati.

Le cancellazioni visibili in alcune schermate non implicano necessariamente la rimozione dei dati da cronologie, audit, esportazioni, backup o dispositivi. **Non è attualmente disponibile una gestione completa e automatica della retention, della cancellazione dei dati personali o dell'esportazione riferita a una persona.** Un'organizzazione che necessiti di tali capacità deve predisporre procedure e interventi tecnici verificati o restringere i dati trattati finché non sono disponibili.

La pulizia della conservazione è una procedura manuale e su richiesta, non un processo pianificato: copre sessioni scadute (30 giorni), richieste di iscrizione già decise (30 giorni), inviti scaduti e non utilizzati e non revocati (30 giorni), richieste di iscrizione ancora in attesa (7 giorni) e account demo inattivi (30 giorni). Gli account demo inattivi vengono disabilitati, con revoca delle sessioni attive nella stessa operazione; un account è escluso e conteggiato a parte quando disabilitarlo lascerebbe un cantiere senza alcun proprietario abilitato, compreso il caso in cui tutti i proprietari di quel cantiere risultino inattivi. Trascorsi altri 60 giorni dalla disabilitazione gli account diventano candidati alla cancellazione definitiva, ma la procedura li conta soltanto: nessun account viene eliminato. Gli eventi di autenticazione sono comunque **inclusi** nella pulizia: il job `retention-cleanup` effettua una finestra di 90 giorni su `auth_events` (con minimo 30 giorni a livello di trigger DB, non modificabile), interrotta quando un'indagine aperta protegge l'evento. I periodi si modificano con `RETENTION_EXPIRED_SESSIONS_DAYS`, `RETENTION_SIGNUP_REQUESTS_DAYS`, `RETENTION_EXPIRED_INVITATIONS_DAYS`, `RETENTION_PENDING_SIGNUP_REQUESTS_DAYS`, `RETENTION_DEMO_ACCOUNT_INACTIVE_DAYS` e `RETENTION_DEMO_ACCOUNT_DELETION_GRACE_DAYS`; gli eventi di autenticazione usano `RETENTION_AUTH_EVENTS_DAYS` (default 90, vincolo di minimo 30 gg a livello di schema). Senza l'opzione di conferma la procedura è soltanto un'anteprima e non modifica nulla.

La [checklist di adozione](../privacy-checklist/) aiuta a distinguere i controlli disponibili dalle decisioni e dalle lacune da risolvere.

## Riferimenti per giurisdizione

- [Italia e Unione europea](../privacy-italia-ue/): GDPR UE e quadro italiano.
- [Regno Unito](../privacy-uk/): UK GDPR e normativa britannica.
- **Altri Paesi:** applicare la legge effettivamente pertinente, con verifica locale e senza dedurre conformità dalla presenza della lingua inglese.

## Fonti generali

- [GDPR UE — testo ufficiale](https://eur-lex.europa.eu/eli/reg/2016/679/oj?locale=it)
- [EDPB — titolare e responsabile del trattamento](https://www.edpb.europa.eu/sme/learn-the-basics/data-controller-or-data-processor_en)
- [ICO — controller e processor nel UK GDPR](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/controllers-and-processors/controllers-and-processors/what-are-controllers-and-processors/)

*Documento di orientamento; revisione delle fonti esterne: 20 novembre 2026. Le affermazioni tecniche sono verificate dal test `tests/docs-privacy-claims.test.mjs` del repository, non da un riferimento a un commit. Le capacità descritte dovranno essere verificate di nuovo dopo ogni modifica rilevante del software.*
