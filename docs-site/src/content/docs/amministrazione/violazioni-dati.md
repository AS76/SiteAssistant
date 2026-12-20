---
title: Procedura per le violazioni dei dati personali
description: Procedura operativa per rilevare, contenere, valutare e registrare una violazione dei dati personali in un'installazione autonoma di SiteAssistant, con notifica al Garante o all'ICO dove applicabile.
---

> **Stato e limiti.** Questa è una procedura documentale per l'organizzazione che gestisce l'installazione, non una funzione automatica del prodotto, una certificazione di conformità né un parere legale. Il titolare deve approvarla con i propri referenti privacy, legali e di sicurezza, indicare contatti e autorità competenti e verificarla con esercitazioni prima dell'uso di dati reali. La completezza di questa pagina non dimostra la conformità GDPR o UK GDPR dell'installazione.

## 1. Attivazione e responsabilità

Chi riceve una segnalazione la trasmette subito al referente tecnico dell'incidente e al titolare, senza inoltrare contenuti personali più del necessario e senza usare issue o canali pubblici per dati reali. Il titolare assegna un identificativo interno, un responsabile e un registro cronologico; coinvolge il DPO o il consulente privacy quando previsto e i fornitori interessati.

| Ruolo | Compito operativo |
| --- | --- |
| Segnalante | Conservare la segnalazione originale e riferire quando e come è stata scoperta, senza condurre verifiche invasive autonome. |
| Referente tecnico | Coordinare contenimento, acquisizione delle evidenze, ripristino e verifiche con gli amministratori e i fornitori. |
| Titolare del trattamento | Decidere valutazione di rischio, notifiche e comunicazioni, con i consulenti competenti; approvare la chiusura. |
| Eventuale responsabile del trattamento | Informare il titolare senza ingiustificato ritardo di una violazione rilevata nei dati trattati per suo conto e assistere secondo gli accordi applicabili. |

## 2. Rilevamento e prima registrazione

Registrare immediatamente, con fuso orario esplicito:

- identificativo dell'incidente, data/ora della segnalazione e della prima consapevolezza del titolare;
- fonte dell'allarme, persona o servizio che lo ha rilevato e contatto per gli aggiornamenti;
- installazioni, ambienti, cantieri, servizi, account e fornitori potenzialmente coinvolti;
- evento osservato e prime evidenze disponibili, senza copiare nel registro dati personali o segreti non necessari;
- misure urgenti già adottate e decisioni ancora da prendere.

Gli eventi di autenticazione (`auth_events`) e l'audit applicativo (`audit_events`) sono due registri distinti utili alla ricostruzione; non costituiscono da soli un sistema completo di rilevamento e non sostituiscono log dell'infrastruttura, storage oggetti, email, backup e dispositivi. Non modificare né eliminare eventi per «ripulire» l'incidente. La protezione delle evidenze e l'eventuale sospensione della normale conservazione seguono le indagini e i legal hold già documentati nell'[inventario dei trattamenti](../inventario-trattamenti/) e nelle [responsabilità di installazione](../privacy-responsabilita/).

## 3. Contenimento e conservazione delle evidenze

Eseguire le azioni proporzionate al caso, assegnando responsabile ed esito per ciascuna:

1. isolare il servizio, il dispositivo o il percorso di accesso compromesso e impedire ulteriori comunicazioni non autorizzate;
2. revocare sessioni, inviti, credenziali, chiavi o concessioni coinvolti mediante i controlli dell'installazione e dei fornitori; per la limitazione o disattivazione degli account usare la procedura amministrativa già descritta in [Privacy e responsabilità](../privacy-responsabilita/#inviti-e-cancellazione-del-singolo-account);
3. preservare originali, timestamp, log, audit, copie forensi e configurazioni rilevanti con accesso limitato e tracciamento delle acquisizioni;
4. bloccare sincronizzazioni o distribuzioni che estenderebbero la compromissione, valutando anche allegati, object storage, dispositivi offline, esportazioni e backup;
5. evitare cancellazioni o distruzioni di evidenze: la successiva eliminazione segue soltanto la procedura autorizzata di conservazione e gli eventuali hold.

Il contenimento tecnico non è di per sé prova che il rischio per le persone sia stato eliminato.

## 4. Valutazione della violazione e del rischio

Il referente tecnico ricostruisce i fatti; il titolare, con il supporto privacy/legale necessario, valuta e documenta il rischio per diritti e libertà delle persone. Verificare almeno:

- se vi è stata distruzione, perdita, modifica, divulgazione non autorizzata o accesso non autorizzato, accidentale o illecito, a dati personali;
- riservatezza, integrità e disponibilità compromesse e possibilità reale di ripristino;
- categorie e volume di dati, persone interessate e numero approssimativo, eventuali dati particolari, minori o categorie vulnerabili;
- causa, durata, destinatari effettivi o potenziali, accessi effettuati e ulteriore diffusione;
- identificabilità, reversibilità, credibilità di un uso abusivo e misure già esistenti o applicate;
- conseguenze probabili e gravità per le persone, non soltanto impatto tecnico o economico sull'organizzazione;
- incertezze residue, verifiche pendenti e termine per la loro risoluzione.

Non dedurre «nessun rischio» dalla sola assenza di un allarme o dalla cancellazione di un file. Non inserire nel registro riepilogativo estratti dei contenuti violati: usare riferimenti controllati alle evidenze.

## 5. Notifica all'autorità entro 72 ore, dove applicabile

Per un trattamento soggetto al GDPR, quando la valutazione conferma una violazione notificabile, il titolare la notifica all'autorità di controllo competente **senza ingiustificato ritardo e, ove possibile, entro 72 ore dal momento in cui ne è venuto a conoscenza**, a meno che sia improbabile che presenti un rischio per i diritti e le libertà delle persone fisiche. Se le informazioni non sono tutte disponibili, valutare una notifica iniziale seguita da integrazioni senza attendere oltre il termine. Una notifica oltre 72 ore deve indicare i motivi del ritardo.

- **Italia / UE:** usare il canale del **Garante per la protezione dei dati personali** oppure quello dell'autorità dello Stato membro competente secondo il trattamento concreto. Non scegliere l'autorità in base alla sola lingua dell'interfaccia o al campo tecnico `jurisdiction`.
- **Regno Unito:** dove il regime britannico lo richiede, notificare all'**Information Commissioner's Office (ICO)** entro lo stesso quadro temporale applicabile; verificare il canale pubblicato dall'ICO al momento dell'incidente.
- Se operano più regimi o più organizzazioni, individuare con il consulente competente titolari, responsabili, autorità e obblighi distinti; una notifica non sostituisce automaticamente le altre.

Preparare, per quanto disponibile: natura della violazione, categorie e numero approssimativo di persone e record, nome e contatto del DPO o altro punto di contatto, conseguenze probabili e misure adottate o proposte per porre rimedio e mitigare gli effetti.

Il titolare valuta inoltre se la violazione presenta un **rischio elevato** per diritti e libertà e richiede quindi la comunicazione alle persone interessate senza ingiustificato ritardo, con contenuti chiari e linguaggio semplice. Destinatari, tempi, contenuti ed eventuali eccezioni della comunicazione richiedono una decisione del titolare con assistenza competente; questa pagina non stabilisce nuove eccezioni legali.

## 6. Criteri documentati per la non notifica

La mancata notifica all'autorità è ammissibile soltanto dopo una valutazione del caso concreto che renda documentatamente improbabile il rischio per diritti e libertà; per il regime UK va verificato il criterio equivalente applicabile. Non è una scelta automatica del software.

La decisione di non notificare deve riportare:

- fatti accertati e incertezze alla base della conclusione;
- categorie di dati e persone, possibili destinatari e conseguenze considerate;
- misure tecniche e organizzative effettivamente efficaci e già verificate, non soltanto previste;
- motivo per cui il rischio è valutato improbabile, nome e ruolo di chi decide, data e consulente coinvolto;
- condizioni che impongono una rivalutazione, come nuove evidenze, ulteriore diffusione o cambiamento delle conseguenze.

**La non notifica non elimina l'obbligo di registrazione interna né la valutazione di una comunicazione alle persone.** La pagina offre una traccia operativa; l'applicazione dei criteri e delle eccezioni al caso specifico resta una valutazione legale esterna.

## 7. Registro interno delle violazioni

Mantenere un registro riservato dell'installazione per **tutte** le violazioni, incluse quelle non notificate. Il repository non crea questa anagrafica: il titolare sceglie strumento, accessi, conservazione e protezione del registro.

| Gruppo | Campi minimi |
| --- | --- |
| Cronologia | Identificativo; rilevamento; consapevolezza del titolare; aggiornamenti; chiusura; fuso orario. |
| Fatti | Sistemi e trattamenti; causa; natura; dati e persone; quantità approssimative; destinatari; conseguenze; evidenze conservate. |
| Risposta | Contenimento; ripristino; referenti; fornitori; verifiche e aggiornamenti. |
| Decisioni | Valutazione del rischio; notifica o motivazione della non notifica; comunicazione alle persone o relativa motivazione; responsabile e data di ogni decisione. |
| Notifiche | Autorità e canale; data/ora; contenuti iniziali e integrazioni; motivi di un eventuale ritardo; esiti e richieste ricevute. |

Conservare la documentazione secondo una politica approvata e gli eventuali hold; non trasformare il registro in una copia non necessaria dei dati violati.

## 8. Ripristino, chiusura e riesame

Prima della chiusura, verificare ripristino controllato, integrità dei dati, rotazione delle credenziali, rimozione degli accessi inadeguati, monitoraggio delle recidive e riconciliazione con backup e fornitori. Registrare azioni correttive con titolare dell'azione, scadenza ed evidenza di completamento; aggiornare registro dei trattamenti, valutazione dei rischi, informative e procedure se cambia il trattamento effettivo.

Le operazioni di conservazione e cancellazione restano quelle esistenti: `scripts/retention-cleanup.mjs`, la manutenzione privilegiata `scripts/retention-auth-events.mjs` e `scripts/erasure-request.mjs`, tutte da usare secondo le procedure e i dry-run già documentati. Un incidente non autorizza nuove cancellazioni né esonera dal verificarne gli effetti su copie, dispositivi e fornitori.

## Fonti e verifica

- **Comportamenti tecnici citati:** `server/auth-events.mjs` (registrazione degli eventi di autenticazione), `server/data-map.mjs`, voci `auth_events`, `audit_events`, `attachments`, `users`, `sessions` e `correspondence` (classificazione e trattamenti), `server/admin.mjs` e `server/invitations.mjs` (controlli amministrativi); `scripts/retention-cleanup.mjs`, `scripts/retention-auth-events.mjs` e `scripts/erasure-request.mjs` (procedure esistenti), verificati nel checkout il **2026-12-20**. Le scelte di contenimento su infrastruttura, fornitori e dispositivi devono essere adattate all'installazione e non sono funzioni automatiche dichiarate dal repository.
- **Riferimenti giuridici generali:** [GDPR, art. 4 n. 12 e artt. 33–34 — EUR-Lex](https://eur-lex.europa.eu/eli/reg/2016/679/oj?locale=it), [Garante per la protezione dei dati personali](https://www.garanteprivacy.it/) e [ICO — Personal data breaches](https://ico.org.uk/for-organisations/report-a-breach/personal-data-breach/personal-data-breaches/). Applicabilità, competenza territoriale, rischio ed eccezioni richiedono valutazione del titolare e del consulente competente; questa descrizione documentale non li certifica.
