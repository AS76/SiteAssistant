---
title: "Percorso operativo: dal turno alla consegna"
description: Un percorso passo dopo passo che collega accesso, attività, avanzamento, qualità, deviazioni, pianificazione settimanale, eccezioni ed esportazioni.
---

# Percorso operativo: dal turno alla consegna

SiteAssistant accompagna una giornata di cantiere dalla prima schermata fino alle esportazioni. Questo percorso è complementare al [Percorso: dalla pianificazione ai consuntivi](../percorso-pianificazione/), che parte dall'import del piano: qui si parte da un account già attivo e si attraversano qualità e verifica. Ogni passo indica la vista esatta dell'applicazione e la pagina del manuale che la descrive.

Il percorso è lo stesso per ogni cantiere; cambiano solo i dati e i moduli concessi. Se una vista manca, quel modulo non è concesso al tuo account: vedi [Accessi per modulo](../../concetti/utenti-ruoli/#accessi-per-modulo).

## 1. Entra con l'invito

Vista: pagina di attivazione e modulo **Accedi**. Apri il link monouso dell'email di invito entro **72 ore**, scegli la password e attiva l'account; poi entra con email e password oppure con una passkey. Dettagli: [Primo accesso: quattro passi](../accesso/#primo-accesso-quattro-passi) e [Se ti hanno invitato](../accesso/#se-ti-hanno-invitato).

## 2. Apri Oggi e la Panoramica

Viste: **Oggi** (prima schermata, hub **Regia cantiere**) e **Panoramica**. Oggi mostra le code del tuo ruolo — da verificare, mie attività, cantiere, qualità — e soltanto i moduli che ti sono concessi; la Panoramica mostra indicatori, deviazioni e avanzamento per sezione. Dettagli: [Panoramica](../../moduli/panoramica/#flusso-operativo) e [Leggere la Panoramica](../funzioni-comuni/#leggere-la-panoramica).

## 3. Prendi in carico le attività

Vista: **Attività**, hub **Esecuzione**. Crea l'attività con esecutore e verificatore diversi, falla avanzare di stato e portala alla verifica: chi esegue non chiude il proprio lavoro. Dettagli: [Creare un'attività](../../moduli/attivita/#creare-unattività), [Far avanzare un'attività](../../moduli/attivita/#far-avanzare-unattività) e [La verifica](../../moduli/attivita/#la-verifica).

## 4. Dichiara e verifica l'avanzamento

Vista: **Avanzamento**, hub **Esecuzione**. Nel dettaglio della voce dichiara la percentuale, poi una seconda persona verifica o respinge: nessuna scrittura tocca il valore importato e l'autore non verifica mai la propria dichiarazione. Se un hold ITP non è rilasciato, la dichiarazione sulla voce collegata resta bloccata. Dettagli: [Dichiarazione di avanzamento](../../moduli/avanzamento/#dichiarazione-di-avanzamento) e [Blocco dell'avanzamento](../../moduli/punti-itp/#blocco-dellavanzamento).

## 5. Richiedi e ispeziona una WIR, presidia i punti ITP

Viste: **Richieste di ispezione (WIR)** e **Punti ITP**, hub **Qualità e sicurezza**. La richiesta non si modifica e dopo l'ispezione gli allegati sono congelati; il rilascio di un hold richiede una WIR collegata con ultimo esito `passed` o `closed`. Dettagli: [Registro WIR](../../moduli/qualita/#registro-wir) e [Collegamento alle WIR](../../moduli/punti-itp/#collegamento-alle-wir).

## 6. Gestisci non conformità e rimanenze

Viste: **Non conformità (NCR)** e **Elenco pendenze (Punch list)**, hub **Qualità e sicurezza**. Una NCR nasce bozza, riceve una risposta, viene accettata o respinta da chi ha la capacità `verify` e poi verificata e chiusa; una rimanenza bloccante in stato non terminale blocca rilascio e uso dell'area collegata. Dettagli: [Accettazione, verifica e chiusura](../../moduli/qualita/#accettazione-verifica-e-chiusura) e [Blocco di rilascio e uso dell'area](../../moduli/rimanenze/#blocco-di-rilascio-e-uso-dellarea).

## 7. Riconcilia le deviazioni

Vista: **Deviazioni**, hub **Esecuzione**. Stati e date arrivano dal sistema di origine e non si riscrivono: il pannello **Da riconciliare** segnala le chiusure senza data e le chiusure prima dell'approvazione. Dettagli: [Da riconciliare](../../moduli/deviazioni/#da-riconciliare).

## 8. Pianifica la settimana e leggi il PPC

Vista: **Lookahead settimanale**, hub **Regia cantiere**. Si propone un impegno, un membro non viewer lo prende, si chiude l'esito con una causa strutturata e si pubblica una sola volta per cantiere e settimana; il PPC si calcola dallo snapshot pubblicato e non tratta zero come 100%. Dettagli: [Pubblicare la settimana](../../moduli/lookahead/#pubblicare-la-settimana) e [Il PPC](../../moduli/lookahead/#il-ppc).

## 9. Controlla le eccezioni

Vista: **Eccezioni**, hub **Regia cantiere**. Sette regole cross-modulo, ognuna legge il proprio modulo: se la fonte dati manca, la regola resta **Dato non disponibile** e non produce un falso zero. Dettagli: [Le sette regole](../../moduli/eccezioni/#le-sette-regole) e [Dati non disponibili, mai un falso zero](../../moduli/eccezioni/#dati-non-disponibili-mai-un-falso-zero).

## 10. Esporta e consegna

Viste: **Report del cantiere** (raggiungibile da Panoramica e Avanzamento) e **Fascicolo di consegna**, hub **Qualità e sicurezza**. Esporta in CSV le due tabelle del report e stampa il PDF con il browser; dal fascicolo scarica il dossier della revisione pubblicata, che non è una firma digitale. Dettagli: [Esportazioni e stampa](../funzioni-comuni/#esportazioni-e-stampa), [Esportare le due tabelle in CSV](../../moduli/avanzamento/#esportare-le-due-tabelle-in-csv) e [Scaricare il dossier](../../moduli/fascicolo-consegna/#scaricare-il-dossier).

## Dove finisce il percorso

Per sapere che cosa è disponibile, disattivabile o assente vedi la [Matrice delle funzioni](../../riferimento/matrice-funzioni/); per i limiti noti della versione vedi [Stato del prodotto e limiti](../../riferimento/stato-prodotto/).
