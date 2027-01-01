---
title: Utenti e ruoli
description: I ruoli per cantiere, come si creano gli account e come si gestiscono le appartenenze.
---

I permessi di cantiere dipendono dall'appartenenza. La stessa persona può essere `owner` su un cantiere e `viewer` su un altro. Senza appartenenza, il cantiere non esiste per quell'utente.

## I ruoli

| Capacità | owner | editor | verifier | viewer |
| :-- | :-: | :-: | :-: | :-: |
| Vedere cantieri, attività e diario | Sì | Sì | Sì | Sì |
| Creare e far avanzare attività | Sì | Sì | Sì | No |
| Registrare un contributo per oggi o per i sette giorni precedenti | Sì | Sì | Sì | No |
| Registrare un contributo per una data più vecchia | Con motivazione | No | No | No |
| Correggere una voce di diario | Qualsiasi voce | Solo proprie entro sette giorni | Solo proprie entro sette giorni | Solo proprie entro sette giorni |
| Consultare lo storico delle versioni del diario | Sì | Sì | Sì | Sì |
| Verificare o riaprire | Sì* | No | Sì* | No |
| Gestire i membri del cantiere | Sì | No | No | No |
| Creare nuovi cantieri | Sì | No | No | No |
| Importare un export di pianificazione dall'interfaccia | Sì | Sì | No | No |
| Importare snapshot tramite endpoint dedicati — solo API | Sì | No | No | No |
| Assegnare un tipo di avanzamento a una voce | Sì | No | No | No |
| Registrare il completamento degli step | Sì | Sì | No | No |
| Dichiarare l'avanzamento di una voce | Sì | Sì | Solo nel perimetro «proprie attività» | No |
| Verificare o respingere una dichiarazione di avanzamento | Sì | Sì | No | No |
| Creare o eliminare tipi di avanzamento — solo API | Sì | No | No | No |
| Registrare ore su presenze e avanzamento | Sì | Con accesso a Consuntivazione ore e Nominativi e ore individuali | No | No |
| Gestire il registro delle attrezzature | Sì | Sì | No | No |
| Approvare e applicare collegamenti alle imprese | Sì | Sì | No | No |
| Attivare i collegamenti o annullare un batch | Sì | No | No | No |
| Consultare il registro HSE | Sì | Sì | Sì | No |
| Inserire, modificare o eliminare eventi HSE | Sì | Sì | No | No |
| Censire le attrezzature HSE o registrare un'ispezione | Sì | Sì | No | No |
| Caricare allegati su attività, diario ed eventi HSE | Sì | Sì | No | No |
| Creare documenti, revisioni, emissione e ritiro nel registro documenti | Con il modulo `documents` | Con il modulo `documents` | No | No |
| Scrivere nel registro NCR (qualità) | Con il modulo `quality` | Con il modulo `quality` | No | No |
| Accettare o respingere una risposta e verificare la risoluzione di un NCR | Sì | Sì | Con la capacità `verify` | No |
| Creare, chiudere o annullare una WIR (qualità) | Con il modulo `quality` | Con il modulo `quality` | No | No |
| Ispezionare una WIR e registrarne l’esito | Sì | Sì | Con la capacità `verify` | No |
| Aprire gli allegati di un evento HSE | Sì | Sì | Sì | No |
| Eliminare un allegato — solo API | Sì | Sì | No | No |
| Creare impatti economici — solo API | Sì | Sì | Sì | No |
| Far avanzare o chiudere un impatto economico | Sì | No | Sì | No |

> **HSE non in questa versione.** Le righe del registro HSE, le attrezzature e le ispezioni descrivono una funzionalità **esclusa dal perimetro iniziale** di questa versione: nessun ruolo può usarla e nessun preset o concessione la attiva. Vedi [HSE](../../moduli/hse/). Le abilitazioni e la formazione restano incluse, con la categoria medica esclusa; la gestione certificativa con valenza legale resta fuori dal perimetro.

\* Solo se designato verificatore dell'attività, e mai sul proprio lavoro. L'owner può verificare anche attività di cui non è il verificatore designato, ma non può verificare ciò che ha eseguito lui stesso. Un'attività assegnata con un nome libero, senza account collegato, può essere verificata solo da un owner.

Il verificatore dichiara l'avanzamento solo per le voci nel perimetro «proprie attività», derivato alla lettura dal collegamento membro–dipendente e dalla squadra assegnata: senza collegamento o senza squadra il perimetro è vuoto. L'autore di una dichiarazione non può mai verificarla, owner compreso. Vedi [API REST](../../riferimento/api/).

Le operazioni sul diario richiedono l'accesso al modulo **Diario**. Un autore mantiene il diritto di correggere una propria voce nella finestra di sette giorni anche se il suo ruolo diventa `viewer`. La motivazione dell'owner è obbligatoria per correggere voci altrui, senza autore associato o più vecchie di sette giorni. Vedi [Diario di cantiere](../../moduli/diario/#correggere-una-voce-e-consultarne-lo-storico).

### Assegnazioni ruoli in modalità shadow

Il pannello dei ruoli può mostrare assegnazioni registrate in **modalità shadow** (etichettate «Registrata (shadow)»): sono di sola lettura e **non modificano l'accesso operativo**, che resta governato dai membri del cantiere, finché il motore di autorizzazione non è attivo.

## Come nasce un account

Un account può nascere in tre modi:

1. **Invito personale.** L'accesso avviene su invito di chi amministra l'applicazione: non esiste un modulo pubblico per richiedere un account. Chi riceve l'invito attiva l'account dal link monouso e sceglie la propria password (vedi [Accesso e account](../../guida/accesso/)).
2. **Invito via email.** Chi ha il permesso `invitations.manage` invia un link monouso. Per impostazione predefinita l'account nasce senza cantieri. L'owner del cantiere può assegnare un ruolo successivamente oppure includerlo nell'invito se ha anche il permesso di invito.
3. **Creazione dall'amministratore.** Chi gestisce il server può creare account e assegnarli subito a un cantiere con la CLI `create-user`:

```sh
npm run create-user -- \
  --email mario.rossi@example.com \
  --name "Mario Rossi" \
  --password-stdin \
  --site CANTIERE01 \
  --role editor
```

Regole principali:

- la password si legge da TTY o da `--password-stdin`, **mai** come argomento;
- minimo **12 caratteri**;
- l'email viene normalizzata in minuscolo;
- `--site` e `--role` vanno indicati insieme; il codice cantiere deve esistere;
- i ruoli ammessi sono `owner`, `editor`, `verifier`, `viewer`.

Le capacità marcate **solo API** si usano chiamando gli endpoint descritti in [API REST](../../riferimento/api/).

L'import dall'interfaccia è descritto in [Importare un export di pianificazione](../../amministrazione/import-pianificazione/). I passaggi di stato degli impatti economici e la chiusura con esito sono disponibili anche nel dettaglio dell'impatto.

## Inviare e revocare un invito

Nessun account riceve automaticamente `invitations.manage`. Il permesso abilita la gestione degli inviti. I ruoli e l'accesso ai cantieri dipendono dalle appartenenze. Chi gestisce il server assegna e revoca il permesso da CLI.

```sh
npm run admin -- grant invitations.manage operatore@example.invalid
npm run admin -- revoke invitations.manage operatore@example.invalid
```

Invia l'invito con `POST /api/admin/invitations` e scegli `locale: "it"` oppure `"en"`. Il link scade dopo **72 ore**. Con `POST /api/admin/invitations/{id}/revoke` puoi invalidarlo prima dell'attivazione. Vedi [API REST](../../riferimento/api/#autenticazione-e-account).

```sh
npm run invitations -- list
npm run invitations -- retry <id|email>
npm run invitations -- reissue <id|email>
npm run invitations -- revoke <id|email>
```

`list` mostra gli inviti non scaduti e ancora utilizzabili, con lo stato dell'accettazione (`acceptance_state`), il Message-ID e l'ora dell'accettazione. `retry` riprova un invio fallito con un link nuovo per lo stesso invito. `reissue` revoca l'invito in attesa e ne crea un altro con 72 ore di validità. Usalo anche se l'invio si è interrotto e lo stato resta `pending`, o se `acceptance_state` è `unknown`: in quel caso il servizio email potrebbe aver accettato il messaggio, che quindi non viene rinviato automaticamente. `revoke` invalida il link. Per inviare da CLI, configura l'email e l'URL pubblico HTTPS (`PUBLIC_URL`).

L'accettazione non è la consegna: `accepted` significa che il servizio email ha preso in carico il messaggio. Un rimbalzo successivo richiede un flusso separato e non viene classificato come consegnato.

`PUBLIC_URL` deve essere una sola origine HTTPS — schema, host e porta facoltativa — senza percorso, parametri né frammento: un valore diverso impedisce l'avvio del server. Se la variabile manca, il server parte con un indirizzo storico e, in produzione, scrive l'errore nei log: i link degli inviti punterebbero all'indirizzo sbagliato. Se una persona apre un link di invito da un indirizzo diverso da quello configurato, la pagina di attivazione dice che il link è stato creato su un altro indirizzo e chiede un nuovo invito.

## Gestire i membri

L'elenco e la modifica dei **ruoli** si fanno via API (`GET`/`POST /api/sites/{id}/members`) e sono riservati agli **owner**. In questa versione l'interfaccia **non** ha una schermata dedicata ai ruoli. Un owner non può rimuovere o declassare se stesso.

Gli **accessi per modulo**, invece, si gestiscono dall'interfaccia: vedi la sezione seguente.

## Collegare le attività esistenti alle persone

A cosa serve: dare un account alle attività create quando il modulo accettava soltanto un nome scritto a mano.

Gli identificativi delle persone esistono dal passaggio all'autenticazione e i permessi li usavano già, ma il modulo di creazione non li compilava: le attività più vecchie portano solo i nomi. Il comando seguente li collega, senza toccare i nomi, la cronologia né chi ha inviato l'attività:

```sh
node server/recognise-responsibles.mjs --site <site_id>
node server/recognise-responsibles.mjs --site <site_id> --apply
```

`--site` vuole l'identificativo del cantiere, non il codice.

- **Prima la prova.** Senza `--apply` il comando non scrive nulla: stampa i conteggi `matched`, `unmatched` e `ambiguous` e l'elenco dei casi ambigui. I conteggi riguardano i singoli campi, esecutore e verificatore, quindi un'attività può contribuire due volte.
- **Solo corrispondenze esatte.** Un nome viene collegato quando, dopo aver ridotto spazi e maiuscole, corrisponde a un solo membro attivo con un ruolo adatto: per l'esecutore `owner`, `editor` o `verifier`, per il verificatore `owner` o `verifier`.
- **Ambigui e mancanti restano.** Due membri con lo stesso nome, o nessun membro con quel nome, lasciano l'attività com'è: `--apply` non indovina.
- **Ripetibile.** I campi già collegati vengono saltati, quindi rieseguire il comando non cambia nulla.
- **Database esistente.** Il comando apre il database già presente — `DATA_DIR` per SQLite, `DATABASE_URL` con `DB_DRIVER=pg` — e non esegue migrazioni.

## Accessi per modulo

A cosa serve: limitare ciò che un membro vede senza cambiargli il ruolo.

Nella vista **Cantieri**, sotto le schede dei cantieri, un owner trova la tabella **Accessi per modulo** per il cantiere selezionato: una riga per membro e una colonna per modulo. Togli la spunta per escludere quel membro dal modulo. La modifica viene salvata subito e vale solo per quel cantiere.

- **Accessi predefiniti.** Dipendono dal preset del cantiere per i membri senza spunta esplicita: **Minimo** attiva solo Panoramica, Cantieri, Attività e Diario; **Standard** attiva ogni modulo tranne quelli a spunta obbligatoria; **Completo** li attiva tutti. **Logistica**, **Nominativi e ore individuali**, **Presenze in cantiere**, **Registro documenti** e **Registri qualità (NCR e WIR)** richiedono una spunta esplicita per ogni membro che non è owner fuori dal preset Completo.
- **Sempre consentiti.** **Panoramica** e **Cantieri** restano accessibili a ogni membro. Le caselle degli owner sono bloccate, così nessun owner può chiudersi fuori da un modulo. Anche **Oggi**, la prima schermata su telefono, non ha una casella: mostra solo i moduli consentiti.
- **Logistica (`logistics`).** È la voce **Logistica** del gruppo **Gestione** e ha la sua colonna nella tabella. Resta spento nei preset Minimo e Standard: in quei preset un membro lo vede solo quando un owner mette la spunta, dalla tabella o con `PUT /api/member-access`; il preset Completo lo concede, mentre un owner del cantiere lo vede sempre. Serve alla vista della logistica, con gli ordini e i pacchi, e agli endpoint di ordini, colli e spedizioni. Vedi [Logistica](../../moduli/logistica/) e [API REST](../../riferimento/api/#ordini-di-acquisto).
- **Nominativi e ore individuali (`workforce_names`).** La colonna abilita la consultazione di dipendenti e giornate individuali. Con **Consuntivazione ore** attivo, abilita il dettaglio delle registrazioni. Con la casella deselezionata, **Consuntivazione ore** mostra il riepilogo delle ore importate per impresa, giorno o periodo. La colonna abilita anche la selezione del dipendente in **Abilitazioni e formazione**. Vedi [Consuntivazione ore](../../moduli/prenotazioni-ore/) e [Abilitazioni e formazione](../../moduli/idoneita/).
- **Registro documenti (`documents`).** È la voce **Documenti** della navigazione e ha la sua colonna nella tabella. Resta spenta nei preset Minimo e Standard: in quei preset un membro la vede solo quando un owner mette la spunta, mentre un owner del cantiere la vede sempre; il preset Completo la concede. Serve alla vista del registro documenti, con le sue revisioni e i suoi file, e agli endpoint dei documenti. Scrivono solo owner ed editor. Vedi [Registro documenti](../../moduli/documenti/) e [API REST](../../riferimento/api/#registro-documenti).
- **Registri qualità: NCR e WIR (`quality`).** È il modulo della voce **Non conformità (NCR)** e della voce **Richieste di ispezione (WIR)**, con la sua colonna nella tabella. Resta spento per impostazione predefinita: i preset **Minimo** e **Standard** non lo concedono, il **Completo** sì; l'owner lo concede dalla tabella o con `PUT /api/member-access`. Serve alla vista del registro delle non conformità e a quella delle richieste di ispezione, con elenco, dettaglio, eventi, ispezione, chiusura e allegati, e agli endpoint corrispondenti. Scrivono solo owner ed editor; l'accettazione, il rifiuto e la verifica di un NCR e l'ispezione di una WIR richiedono inoltre il permesso di verifica, che owner ed editor hanno sempre e gli altri ruoli portano con la capacità `verify`. Vedi [Registri qualità](../../moduli/qualita/) e [API REST](../../riferimento/api/#registro-wir).
- **Presenze in cantiere (`workforce_presence`).** La colonna abilita una vista in sola lettura con nominativi, impresa, turno e orari previsti per il giorno operativo corrente. Si concede separatamente dagli accessi alle ore. Vedi [Presenze in cantiere](../../moduli/presenze/).
- **Stato importazioni (`reporting`).** È la voce **Stato importazioni** del gruppo **Gestione** e ha la sua colonna nella tabella. È attivo nei preset **Standard** e **Completo**, non in **Minimo**: un owner lo toglie o lo concede come gli altri moduli. Serve alla vista che riepiloga l'ultimo bundle completo per ambito, con i conteggi per famiglia; è in sola lettura e richiede la connessione a un database di reporting configurata sul server. Vedi [Stato importazioni](../../moduli/reporting/) e [API REST](../../riferimento/api/#stato-importazioni).
- **Cosa cambia per il membro.** La voce del modulo sparisce dalla navigazione e un collegamento diretto mostra **Modulo non disponibile**. Le richieste via API rispondono `403 MODULE_FORBIDDEN`, sia in lettura sia in scrittura.
- **Preset di accesso.** In **Impostazioni** l'owner può scegliere un preset predefinito per il cantiere: **Minimo** (solo Panoramica, Cantieri, Attività e Diario), **Standard** (tutti i moduli tranne quelli a spunta obbligatoria, come prima dell'introduzione dei preset) o **Completo** (tutti i moduli). Il preset definisce solo gli accessi predefiniti dei membri senza spunta esplicita: le scelte già registrate nella tabella restano invariate; un cantiere nuovo parte da **Minimo**, mentre i cantieri esistenti senza un preset sono stati portati a **Standard** dalla migrazione 113. Vedi [Impostazioni](../../guida/impostazioni/#impostazioni-cantiere) e [API REST](../../riferimento/api/#cantieri).
- **Dati aggregati.** La Panoramica legge deviazioni, avanzamento, ore, struttura progetto e impatti; il report legge deviazioni, avanzamento, ore e struttura progetto. Se escludi uno di questi moduli a un membro, la sua Panoramica non riesce a mostrare i dati aggregati. Il reporting legge un database separato e non i moduli del cantiere: escludere un modulo non cambia i suoi conteggi.
- **Solo online.** La tabella non è modificabile offline: le caselle sono disabilitate finché l'applicazione non è connessa.

Gli accessi per modulo si sommano ai permessi del ruolo e non li allargano mai: un `viewer` a cui resta attivo un modulo continua a non poter scrivere.

La tabella mostra nome ed email di ogni membro: per questo la vede solo l'**Amministratore del cantiere** e le API rispondono `403 FORBIDDEN` agli altri ruoli. Ogni membro riceve invece dalla propria sessione i propri accessi effettivi, così la navigazione nasconde i moduli che non gli spettano. Togliere un membro dal cantiere cancella anche le sue spunte esplicite: se lo reinserisci, riparte dal preset del cantiere e non ritrova i vecchi accessi.

## Identità e sicurezza

Le password sono salvate con `scrypt`; le sessioni sono descritte in [Accesso e account](../../guida/accesso/). Non esiste recupero autonomo della password oltre al flusso "Password dimenticata" descritto nella stessa pagina.

L'accesso con **passkey** è facoltativo e ogni utente gestisce le proprie dalla finestra **Sicurezza** delle Impostazioni: aggiunta, rinomina ed eliminazione valgono solo per l'account di chi le chiede. Sul server le passkey richiedono `WEBAUTHN_RP_ID` e `WEBAUTHN_ORIGIN`: senza quelle variabili le rotte rispondono `503 WEBAUTHN_NOT_CONFIGURED` e l'applicazione mostra che le passkey non sono configurate, lasciando la password come unico accesso. Ogni passkey, anche l'ultima, si può eliminare dopo una conferma recente della password, che resta disponibile per accedere e registrare un'altra passkey. L'eliminazione revoca le sessioni aperte con quella passkey; se non resta un fallback password utilizzabile per uno stato corrotto o legacy non supportato, il rifiuto difensivo è `409 LAST_CREDENTIAL`.
