---
title: Corrispondenza
description: 'Registro delle comunicazioni formali del cantiere: RFI, istruzioni, comunicazioni, lettere e trasmittali, con trasmissioni registrate.'
---

La vista **Corrispondenza** è il registro delle comunicazioni formali del cantiere: richieste di informazioni (RFI), istruzioni, comunicazioni, lettere e trasmittali, in entrata o in uscita. Ogni voce è un record del cantiere con numero, oggetto, controparte e stato.

La trasmissione è un **fatto registrato**: si annota il canale, l'istante della registrazione e, se serve, il momento effettivo dichiarato da chi registra. Non è una dichiarazione che qualcosa sia arrivato alla controparte e l'applicazione non invia alcuna posta: la voce **Registra trasmissione** dice esattamente questo, mai «invia».

Il registro vive dentro il modulo **Documenti**: la voce compare in navigazione solo a chi ha quel modulo concesso, e la concessione segue la tabella [Accessi per modulo](../../concetti/utenti-ruoli/#accessi-per-modulo). Il modulo è spento nei preset **Minimo** e **Standard** e richiede una spunta esplicita, mentre il preset **Completo** lo concede. Leggono tutti i membri con il modulo; scrivono solo owner ed editor del cantiere, gli altri ruoli trovano il dettaglio in sola lettura. La vista richiede la connessione: offline mostra una nota e non compone moduli.

## L'elenco e il dettaglio

1. Apri **Corrispondenza** dalla navigazione, nel gruppo **Cantiere**.
2. L'elenco mostra le corrispondenze più recenti con numero, tipo, oggetto, direzione, controparte, stato e scadenza; i filtri restringono per tipo e per stato. Oltre le 500 voci ammesse dalla pagina, l'elenco lo dice invece di presentare un registro parziale come completo.
3. Clicca una voce per aprire il dettaglio: dati di testa, destinatari, documenti elencati per un trasmittale, cronologia degli eventi, istantanee di trasmissione e allegati.

Le corrispondenze che richiedono risposta e sono ancora aperte mostrano un contrassegno **Scaduta** oltre la data di scadenza o **In scadenza** entro la finestra del cantiere (7 giorni per impostazione predefinita, configurabile via API fino a 365).

## Registrare una corrispondenza

Con **Nuova corrispondenza** si registra una voce: tipo, numero, oggetto, direzione, controparte, scadenza facoltativa, se richiede risposta, testo facoltativo e una revisione di documento facoltativa già emessa. I destinatari si registrano con nome, indirizzo e ruolo (**A** o **Copia conoscenza**); per un trasmittale serve almeno un destinatario diretto.

Il numero deve essere unico nel cantiere per tipo: un duplicato è rifiutato, non rinumerato. La creazione è essa stessa il primo evento registrato della cronologia.

Finché la voce non è stata trasmessa né chiusa, la testa resta modificabile: oggetto, controparte, scadenza, richiesta di risposta e testo si correggono dal dettaglio con **Modifica**. Su un trasmittale l'elenco dei documenti trasmessi si riscrive per intero prima della trasmissione.

## Registrare la trasmissione e gli eventi successivi

- **Registra trasmissione**: chiede il canale (posta elettronica, PEC, portale, consegna a mano, posta, altro), un momento effettivo facoltativo con fuso esplicito e una nota facoltativa. La trasmissione può avvenire una volta sola e scrive un'**istantanea immutabile** del contenuto, dei destinatari, dei documenti elencati e degli allegati, con la sua impronta. Sulla testa il contenuto si congela: dopo la prima trasmissione non si modifica più, e un'integrazione è una nuova corrispondenza collegata a quella precedente.
- **Registra risposta**: offerto solo se la voce richiede risposta ed è ancora aperta.
- **Chiudi corrispondenza**: chiude una voce aperta o con risposta registrata.
- **Annulla corrispondenza**: richiede un motivo di almeno 3 caratteri, che resta nella cronologia.

Ogni scrittura porta con sé la versione letta: se la voce è cambiata nel frattempo il dettaglio si ricarica con un messaggio, senza sovrascrivere. La cronologia è in sola aggiunta e ogni azione lascia una riga nel registro di audit.

## Allegati e documenti

Una corrispondenza porta allegati fino a 10 MiB — PDF, immagini, testo, CSV/TSV, documenti Office e OpenDocument, RTF, con tipo dichiarato ed estensione che devono coincidere — caricati e cancellati da owner ed editor finché la voce è aperta: dopo la trasmissione o la chiusura gli allegati esistenti restano scaricabili ma non si toccano. Il download viaggia con la sessione, come per i documenti.

Un trasmittale elenca revisioni di documento **già emesse** nel cantiere: numero e etichetta della revisione restano fissati nell'elenco, e l'istantanea di trasmissione nomina esattamente i documenti inviati. Un RFI può invece riferirsi a una sola revisione facoltativa.

Vedi [API REST](../../riferimento/api/#registro-corrispondenze) per gli endpoint e [Stato del prodotto](../../riferimento/stato-prodotto/) per i limiti noti.
