---
title: Matrice delle funzioni
description: Quali funzioni sono disponibili, quali si spengono per modulo o per ruolo, quali mancano e da quale release o pull request arrivano.
---

# Matrice delle funzioni

Questa pagina elenca le funzioni dell'applicazione con il modulo che le governa, lo stato, i limiti noti e — dove è verificabile — la release o la pull request che le ha introdotte. Non è una roadmap: le righe **Assente** dicono che cosa non esiste oggi.

Per il significato dei ruoli e della tabella **Accessi per modulo** vedi [Utenti e ruoli](../../concetti/utenti-ruoli/#accessi-per-modulo). Per i valori di versione vedi [Versione dell'installazione](../../riferimento/versione/).

## Come leggere la tabella

- **Modulo** — la chiave con cui l'applicazione decide se una vista è visibile (`app/domain.mjs`, `visibleModules`). Alcune viste condividono il modulo di un'altra: è scritto tra parentesi.
- **Sempre consentita** — la vista resta visibile a ogni membro e non ha una casella nella tabella **Accessi per modulo**.
- **Modulo stretto** — il modulo è spento per impostazione predefinita: nei preset **Minimo** e **Standard** un membro lo vede solo con una spunta esplicita dell'owner, il preset **Completo** lo concede e l'owner del cantiere lo vede sempre.
- **Per ruolo** — la funzione esiste ma le azioni dipendono dal ruolo del membro; il dettaglio è nella colonna **Limiti noti**.
- **Introdotta in** — `v0.2.0` indica che la funzione era già presente nel tag della release stabile; `#NNN` indica la pull request successiva; dove l'introduzione non è verificabile la colonna resta «—».

## Funzioni

| Funzione | Modulo | Stato | Limiti noti | Introdotta in |
|---|---|---|---|---|
| Panoramica | `overview` | Disponibile · sempre consentita | Legge i dati aggregati dei moduli concessi: se un membro è escluso da un modulo, la Panoramica non mostra quei dati | `v0.2.0` |
| Oggi (Regia cantiere) | `today` | Disponibile · sempre consentita | Mostra solo i moduli consentiti; le code per ruolo e i segnali di qualità sono successivi alla release | `v0.2.0` (code di ruolo `#426`) |
| Cantieri | `sites` | Disponibile · sempre consentita | Creazione e tabella **Accessi per modulo** riservate agli owner; eliminazione e modifica di nome, date o ubicazione non esistono | `v0.2.0` |
| Attività | `tasks` | Disponibile · per ruolo | Scrivono owner, editor e verifier, il viewer legge; niente modifica né eliminazione; consultabili offline, le modifiche restano in coda | `v0.2.0` |
| Diario di cantiere | `diary` | Disponibile · per ruolo | Il viewer non scrive; correzioni e storico richiedono la connessione; le voci non si eliminano | `v0.2.0` |
| Avanzamento di cantiere | `progress` | Disponibile (Standard, Completo) | I valori importati restano in sola lettura; dichiarazione e verifica richiedono la connessione; l'autore non verifica mai la propria dichiarazione | `v0.2.0` |
| Consuntivazione ore | `bookings` | Disponibile (Standard, Completo) | Il dettaglio individuale richiede `workforce_names`; senza quel modulo resta il riepilogo per impresa, giorno o periodo | `v0.2.0` |
| Struttura progetto (WBS) | `wbs` | Disponibile (Standard, Completo) | I nodi sintetici restano generati dal sistema; il collegamento con l'avanzamento richiede una corrispondenza univoca di area e sezione | `v0.2.0` |
| Deviazioni | `deviations` | Disponibile (Standard, Completo) | Stati e date arrivano dal sistema di origine e restano in sola lettura; il pannello **Da riconciliare** segnala le date incoerenti | `v0.2.0` (link alle attività `#420`) |
| Impatti economici | `impacts` | Disponibile (Standard, Completo) | Creazione e aggiornamento degli importi solo via API; in interfaccia restano consultazione e chiusura con esito | `v0.2.0` |
| Attrezzature | `tools` | Disponibile (Standard, Completo) | Eliminazione logica: la riga sparisce dalle viste ma resta nel registro di audit | `v0.2.0` |
| Abilitazioni e formazione | `certifications` | Disponibile · per ruolo | Leggono owner, editor e verifier, il viewer non consulta; la categoria «visita medica» è esclusa; eliminazione logica | `v0.2.0` |
| HSE | `hse` | Esclusa in questa versione | Fuori dal perimetro iniziale: nessun preset, concessione o ruolo la attiva; tutti gli endpoint rispondono `403 MODULE_FORBIDDEN`; i dati esistenti restano conservati | `v0.2.0` |
| Logistica | `logistics` | Modulo stretto | Niente eliminazione di ordini, colli, spedizioni e ricezioni; la vista richiede la connessione | `v0.2.0` |
| Stato importazioni | `reporting` | Disponibile (Standard, Completo) | Sola lettura; richiede un database di reporting configurato sul server e non legge i moduli del cantiere | `v0.2.0` |
| Nominativi e ore individuali | `workforce_names` | Modulo stretto | Senza modulo si vedono solo i totali per impresa, giorno o periodo e non si seleziona il dipendente in Abilitazioni e formazione | `v0.2.0` |
| Presenze in cantiere | `workforce_presence` | Modulo stretto | Sola lettura sul giorno operativo corrente; si concede separatamente dalle ore | `v0.2.0` |
| Anagrafica | `registry` | Per ruolo e per modulo | Concessa dai preset **Standard** e **Completo**, non dal **Minimo**, ed escludibile per singolo membro; l'owner la vede sempre; il ruolo `demo_user` non la vede | `v0.2.0` |
| Luoghi | `places` | Disponibile · sempre consentita | Il collegamento alle attività richiede owner o editor; la gerarchia dei luoghi non è coperta dalla configurazione demo | `v0.2.0` |
| Asset | `assets` | Disponibile · sempre consentita | Scrivere richiede `owner` o `editor` e il modulo `assets_write`, attivo per impostazione predefinita ma escludibile per singolo membro | `v0.2.0` |
| Aree | `areas` | Disponibile · sempre consentita | Mostrano conteggi e contrassegno di area bloccata quando una rimanenza bloccante non è in stato terminale | `v0.2.0` |
| Fascicolo di consegna | `handover` | Disponibile · sempre consentita | L'esportazione del dossier riguarda una revisione pubblicata, richiede connessione, archivio allegati e registro di audit e non è una firma digitale | `v0.2.0` (pacchetto `#396`, azione in interfaccia `#402`) |
| Registro documenti | `documents` | Modulo stretto · per ruolo | Scrivono solo owner ed editor; scritture solo online, mai in coda offline; 10 MiB per file con elenco di tipi | `v0.2.0` |
| Corrispondenza | `documents` (vista `correspondence`) | Modulo stretto · per ruolo | La trasmissione è un fatto registrato, non un invio; la vista richiede la connessione | `v0.2.0` |
| Registro NCR | `quality` | Modulo stretto · per ruolo | Scrivono owner ed editor; accettazione, rifiuto e verifica richiedono la capacità `verify`; la verifica vuole nota e allegato | `v0.2.0` |
| Richieste di ispezione (WIR) | `quality` (vista `wirs`) | Modulo stretto · per ruolo | La richiesta non si modifica e dopo l'ispezione gli allegati sono congelati; l'elenco è limitato a 500 righe | `v0.2.0` (legame con ITP e avanzamento `#391`, `#427`) |
| Punti ITP | `quality` (vista `itp`) | Modulo stretto · per ruolo | Un hold non rilasciato blocca le dichiarazioni di avanzamento sulla voce collegata; il rilascio richiede una WIR collegata con esito `passed` o `closed`; vista solo online | `#383` (registro), `#389` (vista) |
| Elenco pendenze (Punch list) | `quality` (vista `punch`) | Modulo stretto · per ruolo | Una rimanenza bloccante non terminale blocca rilascio e uso dell'area collegata; vista solo online | `#392` (registro), `#393` (vista) |
| Lookahead settimanale e PPC | `tasks` (vista `lookahead`) | Disponibile con `tasks` · per ruolo | Propongono e pubblicano owner ed editor, chiudono owner e verificatori; una sola pubblicazione per cantiere e settimana; il PPC non tratta zero come 100%; vista solo online | `#395` (vista), `#398` (azioni), `#428`–`#430` (vincoli e orizzonte) |
| Eccezioni | `quality` (vista `exceptions`) | Modulo stretto | Sette regole cross-modulo, ognuna legge il proprio modulo: senza fonte dati la regola resta **Dato non disponibile** e non produce un falso zero; vista solo online | `#397` (aggregatore), `#399` (vista), `#418` (certificazioni scadute), `#421` (catalogo e copertura) |
| Comunicazione cliente | nessun modulo stretto | Disponibile · per ruolo | Solo online; compongono e inviano in revisione owner ed editor, solo l'owner approva o respinge; l'invio avviene una volta sola; modelli di testo e documento allegato alla bozza restano via API | `v0.2.0` |
| Assistente dati | per cantiere, nessun modulo stretto | Disattivato per impostazione predefinita | Richiede un provider configurato, la dichiarazione di trattamento e un'informativa approvata; sola lettura; invia domande e risultati al provider; non esiste un interruttore per singolo utente | `v0.2.0` |
| Inviti e governance degli accessi | permesso `invitations.manage` | Per ruolo | Nessun account riceve il permesso automaticamente; l'emissione di un invito richiede una richiesta approvata; il link è monouso e vale 72 ore | inviti `v0.2.0`; registro delle richieste e approvazione obbligatoria `#408`–`#411`, `#419` |

## Assenti in questa versione

| Funzione | Stato | Note |
|---|---|---|
| Notifiche, calendario e mappe | Assente | Nessuna delle tre viste esiste |
| Archivio fotografico per luogo | Assente | Il pilot lo annota come attrito, non lo simula |
| Connettori verso il sistema di pianificazione o altri sistemi | Assente | L'applicazione importa e non scrive nel sistema di origine |
| Firme nell'interfaccia | Assente | L'evidenza di completamento è una nota testuale |
| Report PDF del cantiere generati dal server | Assente | Il riepilogo PDF del pacchetto di esportazione del fascicolo è parte del dossier |
| Eliminazione dei cantieri e modifica di nome, date o ubicazione | Assente | Esiste solo la creazione |
| Modifica o eliminazione di attività ed eliminazione delle voci di diario | Assente | Le voci di diario si correggono, non si eliminano |
| Gestione dei membri del cantiere nell'interfaccia | Solo API | Ruoli e appartenenze si gestiscono via API, riservati agli owner |
| Mappatura membro–dipendente | Solo API | L'interfaccia non espone né la mappatura né il filtro |
| Funzionamento offline delle viste dei moduli core | Assente | Deviazioni, Avanzamento, Consuntivazione ore, Impatti economici, Attrezzature, Abilitazioni e formazione, HSE, Logistica, Corrispondenza, Punti ITP, Elenco pendenze, Lookahead settimanale ed Eccezioni richiedono la connessione |

## Fonti

- `app/domain.mjs` — `visibleModules`, l'insieme dei moduli stretti, gli alias tra viste e modulo e l'elenco delle viste sempre consentite.
- `app/app.mjs` — `moduleVisible` e la risoluzione dei moduli per ruolo, compresi `owner` e `demo_user`.
- Pagine del manuale: [Utenti e ruoli](../../concetti/utenti-ruoli/#accessi-per-modulo) e [Stato del prodotto e limiti](../../riferimento/stato-prodotto/).
- Cronologia del repository: tag `v0.2.0` per le funzioni già presenti nella release e numeri di pull request per quelle successive.
