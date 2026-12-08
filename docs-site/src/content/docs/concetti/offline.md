---
title: Funzionamento offline e limiti
description: Cosa funziona senza connessione e quali sono i limiti dell'applicazione offline.
---

SiteAssistant è una Progressive Web App: il service worker mette in cache la shell dell'applicazione e le risposte GET delle API di **cantieri, attività, diario, WBS e allegati** del cantiere attivo. I file binari degli allegati e gli endpoint di autenticazione restano deliberatamente fuori dalla cache dei dati.

## Cosa funziona offline

- **Attività e diario restano disponibili offline**, in lettura e in scrittura: le modifiche vanno in una coda sul dispositivo (IndexedDB) e vengono inviate al ritorno della rete, con chiavi di idempotenza che evitano doppioni. In coda si possono accodare: creazione di un'attività, cambio di stato, contributo di diario e allegato (foto o PDF fino a **15 MiB**, il file resta sul dispositivo finché non sincronizza).
- L'intestazione mostra **Offline · dati salvati su questo dispositivo. Le modifiche saranno inviate al ritorno della rete.**, il conteggio **in attesa di sync** e il pulsante **Sincronizza**. Gli esiti sono **Sincronizzazione fallita: verifica i dati e lo stato sul server.** ed **Esito non confermato: verifica sul server prima di ripetere.**, con il comando **Rimuovi dalla coda** per scartare un'operazione.
- La vista **Oggi** usa i dati salvati sul dispositivo; se mancano mostra **Non disponibile offline: nessun dato salvato per questo cantiere.** Anche la struttura WBS letta resta disponibile dalla cache.

## Cosa richiede la connessione

- Le viste **Luoghi**, **Asset**, **Anagrafica**, **Fascicolo di consegna** e **Aree** sono solo online, ciascuna con il proprio messaggio — per esempio **I luoghi sono disponibili con una connessione.** Per le **Aree** lo stato è calcolato dal server a ogni richiesta: offline non è verificabile e non viene mostrato alcuno stato memorizzato.
- Anche le **dichiarazioni di avanzamento** (**Le dichiarazioni di avanzamento richiedono la connessione: offline non si dichiara e non si verifica.**), la compilazione delle ispezioni HSE e la **comunicazione al cliente** richiedono la rete.
- La tabella **Accessi per modulo** non è modificabile offline: le caselle sono disabilitate finché l'applicazione non è connessa.

## Limiti

- Se il service worker non è attivo in quella pagina: **Funzioni offline non disponibili in questa pagina: il service worker non è attivo. L’app funziona online.**
- Se l'archivio locale non è disponibile: **Archivio offline non disponibile: controlla lo spazio e i permessi del browser.**
- Uscire dall'account con operazioni in coda chiede di sincronizzarle prima (**Ci sono operazioni offline non sincronizzate. Sincronizzale prima di uscire, oppure annulla.**); cambiando identità le operazioni restano protette (**Dispositivo bloccato.**).
- Alcune operazioni fallite restano da rivedere prima del nuovo invio: la posizione di un'attività creata offline e la provenance di un allegato caricato offline.
