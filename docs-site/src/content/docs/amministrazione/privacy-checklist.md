---
title: Checklist privacy per la messa in esercizio
description: Metodo verificabile per installare SiteAssistant con dati reali, distinguendo controlli attuali, configurazioni e lacune.
---

> **Non è un attestato.** Questa checklist è una traccia di verifica per l'organizzazione che gestisce l'installazione. Non certifica la conformità alla legge. Il progetto non promette né gestisce un ambiente pubblico per impostazione predefinita: una demo ospitata, se attiva presso un operatore, è gestita dall'operatore che la offre e accetta solo dati sintetici; non caricare dati personali o contrattuali reali.

## Come documentare la decisione

Per ciascun controllo registrare **referente, esito, evidenza, data, azione correttiva e approvazione**. Stati suggeriti: *verificato*, *da adeguare*, *non applicabile con motivazione*, *non verificato*. L'assenza di un pulsante nell'applicazione non elimina un obbligo giuridico.

## Prima di utilizzare dati reali

| Ambito | Verifica da effettuare | Evidenza da conservare |
| --- | --- | --- |
| Finalità, titolari e responsabili | Chi stabilisce le finalità? Quali ruoli hanno impresa, committente, subappaltatori e fornitori? | Mappa delle responsabilità e contratti pertinenti. |
| Normative | Quali Paesi e trattamenti sono coinvolti? Possono applicarsi più regole? | Valutazione e fonti normative datate. |
| Inventario | Quali dati sono nei moduli, nei testi liberi, nelle immagini e nei PDF? Quali persone sono identificabili? | Inventario per categoria, fonte e destinatario. |
| Base giuridica e trasparenza | Qual è la base per ciascuna finalità? Esiste l'informativa appropriata? Per eventuali dati sanitari è stata verificata una condizione aggiuntiva? | Registro finalità/basi e informative. |
| Necessità e minimizzazione | È indispensabile registrare nomi, dettagli clinici o fotografie? Si può usare uno stato operativo meno dettagliato? | Regole d'inserimento e minimizzazione per modulo. |
| Ruoli e accessi | La matrice per cantiere/modulo corrisponde alle autorizzazioni effettive? Sono stati verificati profili esterni e proprietari del sito? | Test della matrice autorizzativa, anche sulle esportazioni e sugli allegati. |
| Hosting e servizi | Chi gestisce DB, storage oggetti, email, indirizzi, AI, reporting e backup? Sono obbligatori o opzionali per i moduli in uso? | Diagramma dei flussi e inventario fornitori. |
| Assistente AI | La dichiarazione `ASSISTANT_DISCLOSURE_JSON` descrive provider, modello, regione, categorie, conservazione, uso e versione? Una riga `services` dell'informativa approvata copre provider e regione? Il titolare ha letto e autorizzato prima dell'attivazione? | Dichiarazione, impronta autorizzata, verbale di presa visione e verifica indipendente di contratto/DPA. |
| Trasferimenti | Quali fornitori o amministratori possono vedere dati dall'estero? | Region, contratti, garanzie e decisione documentata. |
| Conservazione | Quali periodi e cancellazioni si applicano a record, sessioni, audit, allegati, export, cache e backup? | Piano retention con esecuzione e verifica, non solo configurazione. |
| Diritti delle persone | Come identificare, raccogliere, rettificare, limitare o cancellare informazioni che riguardano una persona? | Procedura di richiesta e test su dati di prova. |
| Incidenti e continuità | Come vengono rilevati, comunicati, ripristinati e verificati gli incidenti? È approvata la [procedura per le violazioni dei dati personali](../violazioni-dati/)? | Piano incidenti, registro delle violazioni, log, backup e restore test. |
| DPIA | Il tipo di dati e trattamento richiede valutazione d'impatto? | Screening DPIA e valutazione completa se richiesta. |
| Messa in esercizio | Quali test dimostrano che il sistema reale è configurato come deliberato? | Verbale go/no-go con limitazioni note. |

## Limiti della versione esaminata che non vanno ignorati

**Conservazione.** La manutenzione degli import prevede regole documentate per alcuni payload, ma l'esecuzione della pulizia dipende dalla schedulazione dell'operatore: lo script disponibile **non è automaticamente schedulato**. Non esiste un meccanismo generale di conservazione e cancellazione per tutte le entità applicative, sessioni, audit e copie di backup. Le scadenze della singola installazione devono essere definite e verificabili.

**Inviti e permessi.** SiteAssistant registra l'email del destinatario, l'identità dell'invitante, la lingua, l'eventuale cantiere e ruolo, gli esiti di invio e gli eventi di audit per inviti e permessi. Il servizio email riceve l'indirizzo e il link monouso, valido **72 ore** (`server/token-links.mjs:4`, verifica 2026-12-20): i 30 giorni della pulizia retention non sono la validità del link. Il database conserva l'hash. Scadenza, revoca e uso invalidano il link. I record e l'audit restano disponibili dopo questi eventi. Definire i tempi di conservazione includendo provider email, log e backup. Questa funzione non programma cancellazioni automatiche.

**Recupero password e limiti anti-abuso.** Il servizio email riceve indirizzo e link bearer di reset nel fragment; il grant salvato contiene solo l'hash e la mail parte dopo il commit, senza garanzia di consegna o retry automatico. Gli eventi `password_reset.delivery_failed` e `password_reset.delivery_unknown` contengono solo un codice di esito, non indirizzo, token o URL; inserirli nella valutazione di conservazione degli auth event. I rate limit sono locali a un singolo processo Node e non condivisi: il deployment supportato è un processo per istanza, mentre più processi o istanze richiedono limiti al reverse proxy esterno o un intervento futuro separato non implementato.

**Cancellazione e richieste privacy.** Alcuni record possono essere rimossi definitivamente; altri vengono nascosti con conservazione nello storico e altri non hanno una funzione di cancellazione/modifica. Non esiste una funzione completa di esportazione per interessato o di cancellazione trasversale a tutte le fonti. Fino a quando tali funzioni non saranno disponibili e testate, occorrono procedure amministrative approvate, valutazione caso per caso delle eccezioni applicabili e, quando necessario, adattamenti tecnici. Non promettere cancellazioni automatiche che l'app non esegue.

<!-- claim:storage-quarantine -->
**Limitazione dell'account.** La limitazione (`restrict`/`unrestrict` da CLI, colonne `users.restricted_at` e `users.restriction_reason`) è un controllo tecnico reversibile sul singolo account utente: blocca accesso, sessioni, reimpostazione password e autorità su cantieri e moduli, preservando dati, password, passkey, membership e permessi; richiede un motivo, rifiuta gli account demo e protegge l'ultimo amministratore del cantiere abilitato e non limitato. Non è una cancellazione né una pseudonimizzazione, non cancella dati da dispositivi o backup e non copre persone anagrafiche, dipendenti/lavoratori o contatti privi di account: per questi occorrono procedure e valutazioni separate, non una dichiarazione di conformità.

**Dispositivi offline.** Uscire elimina la copia offline e la cache dati del service worker. Se ci sono modifiche in coda, l'uscita **non** le cancella: le mette in quarantena sul dispositivo, che resta bloccato per quell'utente. La quarantena dura al massimo 30 giorni: il tempo restante è mostrato nella schermata di blocco, con un comando per scartarle subito. Gli spazi in quarantena da versioni precedenti ricevono un ultimo periodo di conservazione di 30 giorni alla prima riapertura. Le modifiche in quarantena si recuperano o si scartano solo dopo un nuovo accesso con lo stesso account. Alla scadenza, la riapertura dell'app elimina dal dispositivo la coda, la copia e la cache dei dati di quello spazio; la scadenza vale solo quando l'app riapre i dati offline sul dispositivo e non cancella un dispositivo scollegato dal server. La revoca della sessione sul server viene inviata al ritorno della connessione. Sincronizza le modifiche in coda prima di uscire per evitare la quarantena.

**Dati sanitari e testi liberi.** La categoria strutturata delle visite mediche è esclusa dal modulo Abilitazioni e formazione; testi liberi, esiti, note e allegati di qualunque modulo possono comunque contenere informazioni identificabili o sulla salute, e nessuna funzione esamina il contenuto dei file o dei testi per rilevarle. Non caricare referti, diagnosi o documenti medici. Limitare l'uso di tali dati finché non sono definite basi, necessità, accessi, conservazione e procedure verificabili.

**Accessi.** Il sistema dispone di quattro ruoli fissi e autorizzazioni per modulo, ma il ruolo `owner` del cantiere **non è limitato dagli interruttori dei moduli** e vede tutti i moduli del proprio cantiere. Non ci sono permessi per singolo campo. Verificare in particolare quali persone debbano avere il ruolo `owner`; le autorizzazioni tecniche non equivalgono automaticamente a quelle legali e contrattuali.

**Informativa versionata e prese visione.** L'operatore o il titolare dichiara in configurazione `notice.changeClass` (`editorial`, `non_substantial`, `substantial`, `new_consent`) e un eventuale `notice.changeSummary` limitato; la classe è una politica dell'operatore, non un'approvazione legale. Una classe mancante o non riconosciuta viene trattata come `substantial` e fallisce chiusa. `editorial` e `non_substantial` non bloccano l'uso; `substantial` blocca le API dei dati con `409 PRIVACY_NOTICE_REACK_REQUIRED` finché la persona autenticata non conferma la versione corrente con una casella esplicita; `new_consent` resta separato e non viene registrato come presa visione generica: richiede un consenso specifico e revocabile tramite `POST /api/privacy/consent`, con metadati `notice.consent` (versione e finalità dichiarate dall'operatore o dal titolare) che falliscono chiusi se mancano o non sono validi. Le API dei dati restano bloccate con `409 PRIVACY_CONSENT_REQUIRED` finché non esiste un consenso attivo per la versione e la finalità correnti; la revoca ripristina il blocco. I metadati del consenso sono una politica dell'operatore, non un'approvazione legale né una dichiarazione di conformità. Login, logout, sessione, informativa, cambio e recupero password, salute e file statici restano raggiungibili. Versioni, prese visioni e decisioni di consenso sono in tabelle append-only e non modificano ruoli, cantieri o dati. La configurazione non sostituisce la valutazione legale del titolare.

<!-- claim:per-site-ai -->
**AI e servizi esterni.** L'assistente AI non è necessario all'installazione base. Quando è attivato, invia domande e dati dei record restituiti dai tool al provider del modello; la chiave si legge da `ASSISTANT_API_KEY` (la variabile storica `DEEPSEEK_API_KEY` è letta solo come ripiego) e, in quel caso, `ASSISTANT_BASE_URL` è obbligatoria: senza quell'endpoint la richiesta fallisce senza inviare nulla. L'endpoint predefinito **DeepSeek** resta solo per le installazioni con `DEEPSEEK_API_KEY`. Può essere impostato un endpoint compatibile diverso. L'attivazione per cantiere richiede una dichiarazione di trattamento lato server in `ASSISTANT_DISCLOSURE_JSON` (provider, modello, regione verificata, categorie di dati, conservazione, uso e versione dell'informativa): il titolare vede questi dati prima di attivare, deve confermare esplicitamente e il pulsante di attivazione resta disabilitato se il server dichiara la configurazione non idonea; un cantiere già attivo senza autorizzazione o con autorizzazione non più valida mostra lo stato mancante o scaduto e resta bloccato finché il titolare non autorizza di nuovo. Il controllo è sul server, prima del budget e di ogni chiamata al provider: se la dichiarazione manca o non è coperta dall'informativa approvata, se l'autorizzazione manca o non corrisponde, o se la chat non è autorizzata, la risposta è `409` con `ASSISTANT_AUTHORIZATION_REQUIRED` o `ASSISTANT_AUTHORIZATION_STALE` e nessun dato parte. Qualsiasi modifica a provider, modello, regione, categorie, conservazione, uso, versione dell'informativa o configurazione effettiva (origine endpoint, modello, routing) invalida l'autorizzazione fino a una nuova presa visione; non c'è ripiego automatico su un altro provider, modello, regione, conservazione o versione. La dichiarazione è un'attestazione dell'operatore letta dal software, non una verifica indipendente del contratto con il fornitore, dell'accordo sul trattamento (DPA), della regione effettiva o dell'informativa. L'assistente rifiuta inoltre le richieste di valutazione, giudizio, confronto o classifica delle prestazioni individuali dei lavoratori prima di chiamare il provider. Si disattiva per l'intera istanza con `ASSISTANT_INSTANCE_DISABLED=1`, oppure rimuovendo la chiave dalla configurazione del server e riavviando il servizio. Ogni cantiere ha un proprio interruttore dell'assistente, disattivato per impostazione predefinita, che l'amministratore del cantiere può cambiare; non esiste un interruttore per singolo utente. Valutare il fornitore, le categorie di dati, lo scopo, i trasferimenti e la conservazione **prima** di abilitarlo con dati personali. SMTP e storage oggetti possono coinvolgere terzi; la ricerca indirizzi è disattivata per impostazione predefinita (`GEOCODE_PROVIDER=off`): nessuna richiesta esterna parte se l'operatore non sceglie esplicitamente un fornitore, e la sola `GOOGLE_MAPS_API_KEY` non attiva nulla. Con `GEOCODE_PROVIDER=nominatim` invia il testo dell'indirizzo e lo User-Agent del server a **Nominatim** (dati OpenStreetMap); con `GEOCODE_PROVIDER=google` e `GOOGLE_MAPS_API_KEY` invia indirizzo e chiave a **Google Maps** (non l'IP del browser); `google` senza chiave fallisce chiuso come `off`; non c'è un ripiego automatico da un servizio all'altro. Le funzioni di cantieri, attività e diario funzionano senza ricerca; `GEOCODE_PROVIDER=off` non effettua richieste esterne.

**Esportazioni.** Sono disponibili CSV di alcune viste, stampe dal browser e l'esportazione CSV del registro evidenze (`GET /api/sites/{site_id}/evidence-export`), limitata al proprio perimetro di dati e moduli. Nessuna di queste funzioni costituisce un export completo di tutto il cantiere o un'esportazione riferita a una persona.

## M6 — Ruoli e contatti del titolare

Il maintainer che pubblica soltanto il codice non è titolare, responsabile del trattamento né DPO dei dati delle installazioni indipendenti. Prima di pubblicare un'informativa dell'istanza, verificare:

- [ ] identità e recapito del titolare;
- [ ] eventuale DPO realmente nominato;
- [ ] autorità di controllo;
- [ ] basi giuridiche;
- [ ] canali per i diritti e lingue;
- [ ] separazione tra contatto privacy del titolare e contatto tecnico/prodotto/sicurezza;
- [ ] eventuale DPA quando un fornitore tratta dati personali per conto del titolare, anche soltanto conservandoli (database gestito, object storage, backup);
- [ ] assenza di celle `controller_to_confirm` nel testo pubblicato.

I modelli da compilare sono nel repository, fuori dal manuale pubblicato: [modello italiano](https://github.com/AS76/SiteAssistant/blob/main/docs-site/templates/titolare-privacy.md) e [modello inglese](https://github.com/AS76/SiteAssistant/blob/main/docs-site/templates/titolare-privacy.en.md).

## Preflight di configurazione

**Prima di usare dati reali** esegui `npm run privacy:check -- --strict` nel repository dell'installazione e risolvi ogni `fail` e `warn`. Il controllo legge la configurazione e l'informativa approvata; non verifica fornitori, contratti, backup né log del proxy. Un esito positivo non è un'attestazione legale. Vedi il [preflight privacy](https://github.com/AS76/SiteAssistant/blob/main/docs/privacy-preflight.md).

## Decisione di rilascio

Un'installazione può essere valutata solo in base al **perimetro di dati e funzioni effettivamente utilizzati**. Se una funzione necessaria alla gestione di dati personali non esiste, le alternative sono: limitare i dati o il modulo, introdurre una procedura tecnica verificata, oppure rinviare l'uso reale finché il requisito non è coperto.

Non classificare una lacuna come “conforme perché è responsabilità dell'utente”: le responsabilità dell'organizzazione non trasformano automaticamente in idonea la capacità tecnica del sistema.

## Leggi anche

- [Principi e responsabilità](../privacy-responsabilita/)
- [Riferimenti Italia/UE](../privacy-italia-ue/)
- [Riferimenti UK](../privacy-uk/)
- [Procedura per le violazioni dei dati personali](../violazioni-dati/)
- [Cookie policy tecnica](../cookie-policy/)
- [Guida all'assistente dati](../../guida/assistente-ai/)

*Metodologia di progetto, versione del 20 novembre 2026. Le affermazioni tecniche di questa pagina sono verificate dal test `tests/docs-privacy-claims.test.mjs` del repository, non da un riferimento a un commit: un identificativo di commit invecchia a ogni modifica di codice. Consultare un professionista privacy/legale per l'applicazione a specifici trattamenti e ordinamenti.*
