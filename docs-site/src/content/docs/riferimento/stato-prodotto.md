---
title: Stato del prodotto
description: Cosa è disponibile oggi, cosa manca e quali limiti vanno conosciuti prima dell'uso.
---

Questa pagina descrive la versione attualmente pubblicata. È deliberatamente esplicita su ciò che non esiste, per evitare aspettative sbagliate in cantiere.

## Disponibile nell'interfaccia

- Accesso con email e password, sessioni che durano al massimo 7 giorni assoluti e richiedono un nuovo accesso dopo 12 ore senza attività autenticata, con controllo sul server.
- Accesso su invito personale e reset password.
- Ruoli per cantiere: `owner`, `editor`, `verifier`, `viewer`.
- Preset accessi modulo per cantiere: **Minimo**, **Standard** o **Completo**, scelti dall'amministratore del cantiere in **Impostazioni**. Il preset definisce solo gli accessi predefiniti dei membri senza decisione esplicita nella tabella [Accessi per modulo](../../concetti/utenti-ruoli/#accessi-per-modulo). Un cantiere nuovo parte da **Minimo**; i cantieri esistenti senza preset sono stati portati a **Standard** dalla migrazione 113.
- Creazione di cantieri riservata agli owner; codice univoco.
- Attività con esecutore e verificatore separati, priorità, scadenza, area, impresa e tipo ordinaria o correttiva; la vista **Attività leggere** chiude e riapre le ordinarie con un solo comando.
- Transizioni di stato con note, motivazioni e cronologia. Dal dettaglio dell’attività puoi verificare, respingere o riprendere il lavoro quando il comando è disponibile.
- Verifica separata: chi esegue non può chiudere il proprio lavoro.
- Diario per giorno operativo e turno, con piano, consuntivo, impedimenti e prossimo passo. Puoi registrare turni passati, correggere le voci e leggerne lo storico online secondo i [permessi del Diario](../../moduli/diario/).
- Foto e PDF allegati ad attività, voci di diario e deviazioni, anche trascinati dal desktop, fino a 15 MiB per file; gli eventi HSE accettano foto e PDF dalla finestra di modifica.
- Vista **Struttura progetto (WBS)** operativa: albero e tabella piatta, modifica dei nodi, collegamento delle attività e riconciliazione con l'export di origine; i nodi sintetici restano generati dal sistema.
- Viste **Panoramica**, **Deviazioni**, **Comunicazione cliente**, **Avanzamento**, **Consuntivazione ore**, **Presenze in cantiere**, **Luoghi**, **Asset**, **Aree**, **Anagrafica**, **Fascicolo di consegna** e **Impatti economici**. Panoramica, Luoghi, Asset, Aree e Fascicolo di consegna sono sempre presenti nella navigazione; Presenze in cantiere e Anagrafica compaiono solo con il modulo concesso.
- Vista **Comunicazione cliente**: elenco dei messaggi verso il cliente, con composizione, revisione, approvazione, invio una volta sola ed esito per ogni destinatario. Segue le regole del server: owner ed editor compongono e inviano in revisione, solo l'owner approva o respinge con motivazione, un messaggio approvato è congelato. Richiede la connessione: offline non si compone e non si invia. Vedi [Comunicazione cliente](../../moduli/comunicazione-cliente/).
- Vista **Documenti**: registro dei documenti del cantiere con revisioni immutabili, emissione e ritiro. Il modulo `documents` è spento nei preset **Minimo** e **Standard**, concesso dal **Completo**, e si concede dalla tabella **Accessi per modulo**; leggono tutti i membri con il modulo, scrivono owner ed editor. Richiede la connessione. Vedi [Registro documenti](../../moduli/documenti/).
- Vista **Corrispondenza**: registro delle comunicazioni formali del cantiere — RFI, istruzioni, comunicazioni, lettere e trasmittali, in entrata o in uscita — con trasmissioni registrate, istantanee immutabili e scadenze segnalate. La trasmissione è un fatto registrato, non un invio: l'applicazione non spedisce posta. Vive nel modulo `documents`, spento nei preset **Minimo** e **Standard** e concesso dal **Completo**: leggono tutti i membri con il modulo, scrivono solo owner ed editor. Richiede la connessione. Vedi [Corrispondenza](../../moduli/corrispondenze/).
- Vista **Attrezzature**: registro per appaltatore, stato e posizione, con inserimento, modifica ed eliminazione dall'interfaccia.
- Vista **Abilitazioni e formazione**: abilitazioni, corsi di formazione e altri attestati del personale, con scadenza, giorni residui e stato calcolato; leggono owner, editor e verificatori, scrivono owner ed editor. Un pannello di sola lettura segnala le certificazioni in scadenza; il preavviso scadenze è configurabile dall'amministratore del cantiere in **Impostazioni** (5 giorni per impostazione predefinita, 0 disattiva gli avvisi) e contatori, colonna **Stato** e pannello seguono tutti lo stesso preavviso. La categoria strutturata **visita medica** è esclusa da questa versione: il menu delle categorie offre abilitazione, formazione e altro, le righe mediche pregresse restano conservate nel database ma non vengono mostrate e nulla viene eliminato automaticamente.
- Vista **HSE**: registro separato di near miss, infortuni e osservazioni, con data, tipo, gravità, luogo, un conteggio di persone coinvolte e misure; nessun dato sanitario. Leggono owner, editor e verificatori, scrivono owner ed editor; gli eventi salvati accettano allegati e ogni apertura di un allegato HSE resta nel registro di audit. **Esclusa dal perimetro iniziale in questa versione**: nessun ruolo può attivarla e tutti gli endpoint dell'area rispondono `403 MODULE_FORBIDDEN`; i dati esistenti restano conservati. Vedi [HSE](../../moduli/hse/).
- Vista **Logistica**: ordini di acquisto del cantiere con fornitore, data, righe, quantità, stati e collegamento alla struttura progetto, con inserimento, modifica e cambi di stato; le schede **Pacchi** e **Spedizioni** mostrano i colli imballati e le spedizioni con le ricezioni. Il modulo `logistics` è spento nei preset **Minimo** e **Standard**, concesso dal **Completo**, e si concede dalla tabella **Accessi per modulo**; leggono tutti i membri con il modulo, scrivono owner ed editor. I cantieri dimostrativi contengono due ordini per cantiere.
- Vista **Reporting**: riepilogo in sola lettura dell'ultimo bundle completo per ambito di progetto, con conteggi per famiglia, data di export dichiarata, data e ora di caricamento e segnalazioni di qualità; solo conteggi, senza righe di dettaglio. Il modulo `reporting` è attivo nei preset **Standard** e **Completo**, non in **Minimo**, e si toglie o si concede dalla tabella **Accessi per modulo**; leggono tutti i ruoli, nessuno scrive. Richiede la connessione a un database di reporting configurata sul server.
- Avanzamento con tipi a step ponderati: i pesi devono sommare 100; il completamento si registra dall'applicazione. Ogni voce ha **ore pianificate** proprie o del nodo WBS collegato.
- **Dichiarazione di avanzamento** nel dettaglio della voce: chi esegue dichiara una percentuale, una seconda persona verifica o respinge, e nessuna scrittura tocca il valore importato. Owner ed editor dichiarano su qualsiasi voce, il verificatore solo nel perimetro «proprie attività»; l'autore non verifica mai la propria dichiarazione. La funzione richiede la connessione. Nell'elenco ogni riga porta un badge di stato (non dichiarata, dichiarata, verificata, respinta, ferma da almeno 14 giorni) con una riga di riepilogo sopra la tabella. Vedi [Avanzamento](../../moduli/avanzamento/#dichiarazione-di-avanzamento).
- **Lavoro prodotto** nella Panoramica e nel report: pianificato a oggi, prodotto, ore registrate, efficienza e rispetto dei tempi, calcolati dalle ore pianificate e dalle ore registrate.
- Panoramica con quattro indicatori, ciambella delle deviazioni, avanzamento per sezione, ore per settimana e pannello **Lavoro prodotto**.
- Import degli export di pianificazione dall'interfaccia, con anteprima e conferma, per sei famiglie di dati e con mappatura delle colonne per cantiere.
- Assistente dati in sola lettura, con citazioni dei record. L'amministratore del cantiere può attivarlo per singolo cantiere e impostarne il tempo massimo di risposta. Vedi [Assistente nelle Impostazioni](../../guida/impostazioni/#assistente).
- Impostazioni di valuta, decimali e separatori per gli importi. Gli owner possono impostare anche il fuso e l'inizio del giorno operativo del cantiere.
- Tabelle ordinabili, filtri per colonna opzionali e card su telefono.
- Navigazione mobile con barra in basso.
- Navigazione desktop organizzata in cinque hub: **Regia cantiere**, **Esecuzione**, **Qualità e sicurezza**, **Logistica** e **Documenti & Governo**; **Cantieri** e **Stato importazioni** si raggiungono dal selettore cantiere, dalla Panoramica o dalle Impostazioni, non dagli hub.
- Attività e diario consultabili offline. Le modifiche alle attività e i nuovi contributi del diario restano in coda fino alla sincronizzazione. Correzioni e storico del diario richiedono la connessione.
- Panoramica, bacheca, elenco con filtri, esportazione CSV, stampa del diario.
- Interfaccia italiano/inglese e layout responsive.

- **Registro NCR (qualità)**: la vista **Non conformità (NCR)** copre elenco con filtri per stato e gravità, creazione e modifica della bozza, risposte immutabili, accettazione o rifiuto, verifica con nota e allegato obbligatorio, chiusura e annullamento, allegati. Il modulo `quality` è spento per impostazione predefinita: i preset **Minimo** e **Standard** non lo concedono, il **Completo** sì; la colonna è nella tabella **Accessi per modulo**. Scrivono owner ed editor, la verifica spetta inoltre a chi vanta la capacità `verify`. Vedi [Registro NCR](../../moduli/qualita/).
- **Richieste di ispezione (WIR)**: la voce **Richieste di ispezione (WIR)** copre elenco con filtri per stato e luogo (massimo 500), creazione con luogo obbligatorio, dettaglio con eventi e allegati, ispezione con esito e nota, collegamento a un NCR in caso di esito negativo, chiusura e annullamento. La richiesta non si modifica; dopo l'ispezione gli allegati sono congelati. Stesso modulo `quality`, spento nei preset **Minimo** e **Standard** e concesso dal **Completo**; creano, chiudono e annullano owner, editor e site manager, l'ispezione spetta a chi vanta la capacità `verify`. Vedi [Registri qualità](../../moduli/qualita/#registro-wir).
- **Punti ITP (qualità)**: la voce **Punti ITP** nell'hub **Qualità e sicurezza** tiene hold e witness con stati `planned`, `ready`, `verified`, `released` e `rejected`, criteri di accettazione, luogo, revisione di documento, attività collegata e WIR collegate. Verifica, rilascio, rifiuto e rinuncia richiedono la capacità `verify` e spettano a una persona diversa dal creatore; un hold non rilasciato blocca le dichiarazioni di avanzamento sulla voce collegata e il rilascio richiede una WIR collegata con ultimo esito `passed` o `closed`. Un witness non blocca mai. Stesso modulo `quality`, spento nei preset **Minimo** e **Standard** e concesso dal **Completo**; la vista richiede la connessione. Vedi [Punti ITP](../../moduli/punti-itp/).
- **Elenco pendenze (Punch list)**: la voce **Elenco pendenze** nell'hub **Qualità e sicurezza** tiene i lavori residui su un luogo o un asset con gravità `blocking`, `major` o `minor` e stati `open`, `in_progress`, `resolved`, `verified`, `closed` e `rejected`. Una rimanenza bloccante in stato non terminale blocca rilascio e uso dell'area collegata; la vista Aree ne mostra i conteggi e il contrassegno di area bloccata. Stesso modulo `quality`, spento nei preset **Minimo** e **Standard** e concesso dal **Completo**; la vista richiede la connessione. Vedi [Elenco pendenze](../../moduli/rimanenze/).
- **Lookahead settimanale e PPC**: la voce **Lookahead settimanale** nell'hub **Regia cantiere** presenta la settimana lunedì-lunedì calcolata sul giorno operativo, propone impegni (`proposto`), li fa prendere a un membro non viewer (`preso`), chiude gli esiti (`mantenuto`, `mancato`, `annullato`) con cause strutturate e pubblica una sola volta per cantiere e settimana uno snapshot. Il PPC si calcola dallo snapshot e dagli esiti correnti della coorte congelata, distingue «Nessun piano pubblicato», «Non applicabile · 0/0», «Provvisorio» e «Consolidato», e non tratta zero come 100%. Legge chi ha il modulo `tasks`; propongono owner ed editor, pubblicano owner ed editor, chiudono owner e verificatori; la vista richiede la connessione. Vedi [Lookahead settimanale e PPC](../../moduli/lookahead/).
- **Eccezioni**: la voce **Eccezioni** nell'hub **Regia cantiere** è un aggregatore in sola lettura delle sette regole cross-modulo — NCR aperte oltre soglia, WIR in attesa di ispezione, hold ITP non rilasciati, rimanenze bloccanti aperte, impegni mancati senza motivo, presenze mancanti sul giorno operativo e corrispondenza senza riscontro — con ambito sul cantiere attivo o su tutti i cantieri accessibili, filtri per regola e urgenza, soglie predefinite e aggiornamento manuale. Una regola senza fonte dati resta **Dato non disponibile** con il motivo e non produce un falso zero; una copertura parziale impedisce il banner di calma. Ogni regola legge il proprio modulo; la vista richiede la connessione. Vedi [Eccezioni](../../moduli/eccezioni/).
- **Esportazione del fascicolo di consegna**: dal dettaglio del fascicolo **Scarica dossier** produce un ZIP della revisione selezionata o della revisione pubblicata corrente, con `manifest.json`, `dossier.json`, `summary.pdf`, attestazioni e allegati visibili; l'anteprima mostra nome file, **SHA-256 del manifest** e istante di generazione. Una revisione in bozza o un fascicolo senza revisione pubblicata rispondono `409 HANDOVER_REVISION_NOT_PUBLISHED`; l'esportazione richiede connessione, archivio allegati e registro di audit disponibili, e non è una firma digitale. Vedi [Fascicolo di consegna](../../moduli/fascicolo-consegna/#scaricare-il-dossier).

## Disponibile solo via API (non nell'interfaccia)

- Gestione dei membri del cantiere.
- Import degli snapshot tramite endpoint dedicati (oltre all'import di pianificazione dall'interfaccia): WBS, presenze, avanzamento e deviazioni.
- Creazione ed eliminazione dei tipi di avanzamento e dei loro pesi.
- **Impatti economici**: consultazione e chiusura con esito sono disponibili anche dall'interfaccia; creazione e aggiornamento degli importi restano via API.
- **Allegati al cantiere** e **eliminazione degli allegati**: il caricamento al cantiere e la rimozione restano via API.
- **Collegamento dei dipendenti al registro**: le righe di *Nominativi e ore individuali* si collegano alle persone del registro via API, con anteprima, decisioni, applicazione e annullamento; l'interfaccia non espone ancora i comandi. Serve owner ed editor con entrambi i moduli.
- **Comunicazioni al cliente**: la schermata **Comunicazione cliente** copre composizione, revisione, approvazione e invio; restano via API i modelli di testo e il documento allegato alla bozza, che la schermata non mostra ancora. Un messaggio nasce bozza, solo l'owner approva o respinge, un messaggio approvato è congelato e l'invio avviene una volta sola con un esito per destinatario; una consegna rifiutata si ritenta solo su chiamata esplicita di una persona, con **Riprova**, che raggiunge solo gli indirizzi rifiutati, mentre un esito sconosciuto non si reinvia perché potrebbe essere già arrivato.
- **Mappatura membro–dipendente**: il collegamento tra un account del cantiere e un dipendente dell'organico è una riga dichiarata dall'owner, senza confronto per nome o indirizzo; la squadra si legge dall'attribuzione dell'organico. La prima funzione che la usa è il filtro `own=1` dell'elenco di avanzamento via API; l'interfaccia non espone né la mappatura né il filtro.

## Non disponibile

- Eliminazione dei cantieri e modifica di nome, date o ubicazione.
- Modifica o eliminazione di attività ed eliminazione delle voci di diario.
- Modifica o eliminazione dei dati importati: avanzamento, deviazioni e presenze restano in sola lettura, salvo le ore pianificate delle voci di avanzamento.
- Eliminazione di ordini di acquisto, colli, spedizioni e ricezioni.
- Criteri di accettazione, descrizioni lunghe e checklist sulle attività.
- Firme nell'interfaccia.
- Notifiche, calendario e mappe.
- Funzionamento offline delle viste dei moduli core (Deviazioni, Avanzamento, Consuntivazione ore, Impatti economici, Attrezzature, Abilitazioni e formazione, HSE, Logistica, Corrispondenza, Punti ITP, Elenco pendenze, Lookahead settimanale, Eccezioni): richiedono la connessione.
- Connettori verso ERP, Primavera P6 o altri sistemi.
- Report PDF del cantiere generati dal server: il riepilogo PDF del pacchetto di esportazione del fascicolo di consegna è parte del dossier.

## Limiti da conoscere

- L'evidenza di completamento è una **nota testuale**, non un allegato.
- Esecutore e verificatore sono inseriti come **nomi liberi**, non collegati agli account.
- Le date dei cantieri sono descrittive: non impediscono inserimenti fuori intervallo.
- Ogni voce di diario conserva il fuso orario e l'ora di taglio del cantiere registrati alla sua creazione.
- La stampa usa il browser: l'aspetto dipende dal browser e dai margini scelti.
- La lingua traduce l'interfaccia, non i contenuti inseriti.
- Gli allegati interni nell'interfaccia e via API sono limitati a **15 MiB** e ai soli formati immagine e PDF; il documento di un messaggio al cliente e il file di una revisione del registro documenti hanno un limite di **10 MiB** e un elenco di tipi più ampio, e per il registro il caricamento avviene dall'interfaccia o via API.
- L'import di pianificazione non cancella le righe assenti dal file e non si annulla dall'interfaccia.
- La mappatura delle colonne è per cantiere e famiglia: non si eredita tra cantieri e non aggiunge campi al modello.
- La valuta nelle impostazioni cambia simbolo e formato, non converte gli importi.
- L'anteprima di import vale 15 minuti: oltre, va ripetuta. Cambiare file o mappatura la invalida subito.
- L’assistente dati è disattivato per impostazione predefinita. Per rispondere usa i dati del cantiere selezionato e richiede una connessione e un provider configurato sul server. Al modello arrivano solo i campi strutturati dei record: i nomi delle persone e i testi liberi del diario restano sul server, e nel pannello un’informativa ricorda cosa viene inviato e cosa non scrivere.
- Il collegamento tra avanzamento e WBS avviene solo con una corrispondenza univoca di area PLC e sezione: senza corrispondenza la voce resta scollegata.
- Gli stati delle deviazioni arrivano dal sistema di origine; uno stato non riconosciuto resta vuoto invece di essere interpretato.
- L'eliminazione di attrezzature, certificazioni ed eventi HSE è **logica**: la riga sparisce dalle viste, dai contatori e dai dettagli, ma resta nel registro di audit con autore e data, leggibile dal pannello **Ultime modifiche** delle tre viste e via API da owner e verificatori. Le certificazioni restano riservate a owner, editor e verificatori: il ruolo `viewer` non le consulta. Le persone coinvolte negli eventi HSE sono **solo un numero**: il registro non contiene nomi né dati sanitari e non è collegato alla scheda del dipendente.

:::caution[Dati]
La versione attuale è una configurazione demo con dati di prova. Non inserire informazioni riservate, credenziali o dati contrattuali.
:::

## Come viene aggiornata questa documentazione

Le pagine vivono nel repository, in `docs-site/`, e vengono pubblicate automaticamente a ogni modifica su `main`. Se una funzione cambia, cambia la pagina che la descrive. Le pagine tradotte in inglese sono mantenute allineate alla versione italiana.
