---
title: Informativa privacy della demo (artt. 13 e 14 GDPR)
description: Informativa sul trattamento dei dati personali delle persone che interagiscono con la configurazione demo di SiteAssistant, e avviso per gli utenti invitati direttamente.
---

> **Stato del documento.** Questa pagina è una bozza in attesa di revisione legale (Lex), verifica tecnica (Max) e approvazione del titolare prima della pubblicazione di questa informativa. La demo va usata solo con dati sintetici e non riservati.

> **Dichiarazioni del gestore (sezioni 4 e 5).** Le sezioni 4 e 5 non contengono dichiarazioni del gestore su fornitori, regioni o garanzie contrattuali: eventuali informazioni su questi aspetti sono responsabilità del gestore dell'istanza e vanno verificate e pubblicate dal titolare prima dell'uso con dati reali. Questo repository pubblico non le verifica né le conferma.

- **Titolare del trattamento:** il gestore della configurazione demo (persona fisica); il nome è indicato nella versione pubblicata di questa informativa, fuori da questo repository pubblico.
- **Contatto per la privacy e per i diritti:** l'indirizzo email indicato nella versione pubblicata di questa informativa, fuori da questo repository pubblico.
- **Responsabile della protezione dei dati (DPO):** non nominato.
- **Ultimo aggiornamento:** 2026-12-05.

## 1. Che cos'è questa demo

SiteAssistant è un'applicazione web open source (AGPL-3.0) per la gestione di cantieri industriali e di intralogistica. Il repository include una **configurazione demo** con dataset sintetici, pensata per valutare il prodotto; i dati operativi presenti nella configurazione demo (cantieri, persone, aziende, documenti) sono **sintetici e fittizi**.

La configurazione demo **non raccoglie né mostra dati reali di progetto**: non inserire informazioni reali, documenti riservati, dati sanitari, termini contrattuali o credenziali di terzi. Non trattiamo dati rientranti nell'art. 9 GDPR (categorie particolari di dati). La demo **non è destinata a minori**.

Questa informativa riguarda invece i **dati personali reali delle persone che interagiscono con un'istanza basata sulla configurazione demo** (chi richiede l'accesso, chi viene invitato, chi si registra), descritti di seguito.

## 1bis. Configurazione demo e installazioni autonome

Questa informativa accompagna la configurazione demo inclusa nel repository; quando la configurazione viene eseguita come istanza, il titolare è il gestore dell'istanza (identificato nella versione pubblicata di questa informativa). Per le **installazioni autonome (self-hosted)** di SiteAssistant la responsabilità privacy è dell'organizzazione che installa e configura il software: vedi [Privacy e responsabilità](../privacy-responsabilita/).

## 2. Finalità e basi giuridiche

| Finalità | Base giuridica |
| --- | --- |
| Invitare una persona a provare la demo (email di invito, gestione dell'invito) prima di un'eventuale accettazione | Art. 6, par. 1, lett. f) GDPR — legittimo interesse a far valutare il servizio a contatti specifici, con bilanciamento documentato (LIA interno): solo email ed esito, informativa inclusa nell'invito, nessun marketing, opposizione semplice scrivendo a privacy@asassi.cloud, eliminazione degli inviti non utilizzati |
| Erogare la demo a chi ha accettato le condizioni d'uso (account, autenticazione, sessioni, cantieri dimostrativi, email transazionali) | Art. 6, par. 1, lett. b) GDPR — necessari all'esecuzione delle condizioni d'uso accettate |
| Sicurezza, audit, prevenzione abusi (log, rate limiting) | Art. 6, par. 1, lett. f) GDPR — interesse legittimo alla sicurezza e integrità del servizio: log solo per sicurezza e diagnostica, accesso limitato |
| Registrare la presa visione di questa informativa (minima e versionata: identificativo, data/ora, versione, canale) | Art. 6, par. 1, lett. f) GDPR — legittimo interesse a documentare la conformità (accountability, art. 5, par. 2): dati minimi, nessuna profilazione; non è consenso e non è condizione d'uso |
| Assistente AI | **Disattivato per impostazione predefinita**: richiede configurazione esplicita e i controlli di autorizzazione basati su dichiarazione di trattamento e informativa approvata; finché resta disattivato nessun dato viene inviato a un provider AI |

L'**assistente AI è disattivato per impostazione predefinita**: per utilizzarlo occorre una configurazione esplicita dell'istanza e devono essere soddisfatti i controlli di autorizzazione già presenti nel software, basati su una dichiarazione di trattamento valida e su un'informativa approvata che la copra. Questo documento non propone né approva alcun provider AI; prima di qualsiasi attivazione il titolare deve verificare e comunicare fornitore, regione e garanzie applicabili (artt. 45-49 GDPR).

**Nessuna finalità di marketing, profilazione o vendita di dati.** Non viene raccolto alcun consenso generalizzato: la presa visione di questa informativa **non è consenso** e non è richiesta come condizione per usare la demo.

## 3. Quali dati personali trattiamo

- **Dati di account:** indirizzo email (obbligatorio), nome visualizzato (all'attivazione coincide con l'indirizzo email; non è richiesto in fase di registrazione e non è modificabile dall'utente nell'interfaccia attuale), credenziali di accesso (conservate solo come hash), data di creazione account, flag account demo.
- **Dati di invito:** email del destinatario, identità di chi invita, lingua preferita, eventuale cantiere e ruolo, scadenza, esito dell'invio, hash del token di invito. Il link è valido **72 ore**, distinte dal periodo di conservazione del record (`server/token-links.mjs:4`, verifica 2026-12-20).
- **Dati di navigazione e di sicurezza:** indirizzo IP, user-agent, timestamp di accesso, esito dei tentativi di login, registri di audit delle operazioni (attore, data, valori modificati).
- **Assistente AI:** disattivato per impostazione predefinita; finché non viene configurato e autorizzato esplicitamente, nessun dato viene inviato a un provider AI (vedi § 5).
- **Dati tecnici locali:** sul tuo dispositivo la PWA conserva in cache gli ultimi dati visualizzati e le eventuali modifiche in coda offline, che restano sul dispositivo e vengono sincronizzate al ritorno della connessione.

## 4. A chi comunichiamo i dati (destinatari)

- A seconda della configurazione dell'istanza e delle scelte dell'operatore, possono essere coinvolte categorie generiche di servizi esterni, tra cui un servizio di hosting e database e un servizio di posta elettronica per inviti e notifiche.
- Il gestore della casella di posta del titolare amministra gli inviti e le richieste dei diritti.
- Questo repository non nomina né implica un provider o una regione di hosting: il titolare e l'operatore devono verificare e dichiarare i servizi effettivamente configurati prima di usare la demo con dati reali.
- L'assistente AI è disattivato per impostazione predefinita: finché non viene configurato e autorizzato esplicitamente, nessun provider AI riceve dati.

Non vendiamo né cediamo dati a terzi per finalità proprie. Non effettuiamo profilazione.

## 5. Trasferimenti verso Paesi terzi

Questo repository non contiene elementi che stabiliscano fornitori, regioni, DPA, subresponsabili o trasferimenti per un'installazione ospitata. Prima di usare la demo con dati reali, il titolare e l'operatore dell'istanza devono verificare e dichiarare i servizi effettivamente configurati. Il fatto che l'assistente AI sia disattivato per impostazione predefinita non implica alcuna dichiarazione su un provider effettivamente utilizzato da un'installazione ospitata.

<!-- claim:demo-retention-manual -->
## 6. Quanto a lungo conserviamo i dati

I dati personali sono conservati **per il tempo necessario alle finalità descritte nella sezione 2**. Gli account demo inattivi da 30 giorni possono essere disattivati dalla procedura di conservazione, quando il gestore la esegue manualmente; il software non fornisce alcuno scheduler e non è pianificata alcuna cancellazione automatica. La pseudonimizzazione in modalità tombstone è distinta dalla cancellazione completa e non cancella backup né dati conservati sui dispositivi.

## 7. I tuoi diritti

Puoi esercitare i diritti di **accesso** (art. 15), **rettifica** (art. 16), **cancellazione** (art. 17), **limitazione** (art. 18), **opposizione** (art. 21) e, ove applicabile, **portabilità** (art. 20), e revocare in ogni momento l'eventuale consenso prestato. Per esercitarli scrivi a **privacy@asassi.cloud**: risponderemo entro **un mese** (prorogabile di due mesi per richieste complesse, con preavviso). Hai anche il diritto di **proporre reclamo al Garante per la protezione dei dati personali** (www.garanteprivacy.it). Vedi la [procedura per i diritti](../privacy-demo-diritti/).

## 8. Natura del conferimento

L'email è **necessaria** per ricevere l'invito: senza di essa non possiamo creare l'account demo. Il nome visualizzato coincide inizialmente con l'indirizzo email; non è richiesto in fase di registrazione e non è modificabile dall'utente nell'interfaccia attuale. Non fornire dati di terzi senza averne titolo.

## 9. Decisioni automatizzate e cookie

L'**assistente AI è disattivato per impostazione predefinita** e richiede configurazione esplicita e i controlli di autorizzazione previsti prima dell'uso. Nel codice dell'assistente la valutazione automatizzata delle prestazioni individuali è esclusa e le richieste in tal senso vengono rifiutate; la valutazione giuridica dell'art. 22 GDPR resta in capo al titolare. La demo utilizza esclusivamente il **cookie tecnico necessario al funzionamento della sessione** `sa_session`: durata, finalità e attributi sono nella [Cookie policy tecnica](../cookie-policy/); `Secure` è applicato in produzione, non in ogni esecuzione locale. Nessun cookie di profilazione o analytics nel codice verificato.

## 10. Utenti invitati direttamente (art. 14 GDPR)

Se sei stato **invitato** a provare la demo, il tuo indirizzo email non è stato fornito da te ma da chi ha creato l'invito: in questo caso ti informiamo ai sensi dell'**art. 14 GDPR** al primo contatto e comunque entro un mese. L'email di invito contiene il link a questa informativa, prima che tu inserisca qualsiasi dato. La base giuridica del trattamento della tua email prima di un'eventuale accettazione è il legittimo interesse (art. 6, par. 1, lett. f) GDPR), come descritto nella sezione 2; dall'accettazione, i trattamenti del servizio demo rientrano nell'art. 6, par. 1, lett. b) GDPR. Puoi opporti in qualsiasi momento scrivendo a privacy@asassi.cloud. Le finalità sono quelle descritte nella sezione 2. Per le categorie di dati, i destinatari e la conservazione vedi le sezioni 3, 4 e 6. L'origine dei dati è l'invitante. Puoi esercitare i tuoi diritti scrivendo a privacy@asassi.cloud e proporre reclamo al Garante (www.garanteprivacy.it).

## 11. Utenti già registrati e dati pregressi

<!-- claim:notice-ack -->
Anche per gli account già esistenti il software registra la presa visione di una nuova versione dell'informativa: l'installazione conserva in tabelle append-only la versione, la classe dichiarata dal gestore, la data e ora, l'utente e il canale (attivazione, invito, nuova presa visione o migrazione da evidenze esistenti), senza inventare versioni o registrazioni prive di riscontro. Quando la classe dichiarata dal gestore è `substantial` (o manca o non è riconosciuta), la persona autenticata vede un avviso bloccante e deve confermare esplicitamente la versione corrente prima di accedere ai dati dei cantieri; `editorial` e `non_substantial` non bloccano l'uso, mentre `new_consent` richiede un consenso separato, specifico e revocabile, non viene registrata come presa visione generica e non usa la casella dell'informativa: la configurazione del titolare dichiara versione e finalità del consenso, l'interfaccia mostra versione, finalità e riepilogo, il consenso è registrato in una tabella append-only distinta (versione, finalità, decisione, metodo, data/ora, utente) e la revoca ripristina il blocco dell'accesso ai dati. La classificazione e i metadati del consenso sono una politica dell'operatore o del titolare, non un'approvazione legale né una dichiarazione di conformità. La presa visione include versione e canale dell'informativa mostrata ed è essa stessa un trattamento registrato in forma **minimale e versionata** (data, versione del testo, canale), con finalità di trasparenza ai sensi degli artt. 12-14 GDPR e base giuridica il legittimo interesse a documentare la conformità (**art. 6, par. 1, lett. f) GDPR**, art. 5, par. 2): **non è consenso** e non è una condizione per l'uso della demo oltre l'avviso previsto dal software. I dati pregressi restano soggetti alle stesse finalità e basi descritte sopra.

## 12. Modifiche a questa informativa

Le modifiche saranno pubblicate su questa pagina con la data di aggiornamento; le modifiche sostanziali (finalità, basi, conservazione, destinatari) saranno comunicate agli utenti registrati con l'avviso di nuova presa visione nell'applicazione.
