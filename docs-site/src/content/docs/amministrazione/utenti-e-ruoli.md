---
title: Utenti e ruoli
description: I ruoli per cantiere, come si creano gli account e come si gestiscono le appartenenze.
---

I permessi sono sempre **per cantiere**, mai globali: la stessa persona può avere ruoli diversi su cantieri diversi. Senza un'appartenenza applicativa, il cantiere non esiste per quell'utente. Le appartenenze esistenti e le nuove assegnazioni datate di ruolo sono due livelli distinti: il pannello **Ruoli di cantiere** gestisce il secondo, mentre ogni modulo continua ad applicare le proprie regole di appartenenza e accesso.

## I nove ruoli di cantiere

Ogni assegnazione collega un utente, un cantiere e un ruolo. Le assegnazioni attive sono **cumulative**: i permessi dei rispettivi template si uniscono, senza scegliere un solo ruolo prevalente. I template indicano le azioni predefinite e il loro perimetro: tutto il cantiere (`site`), gli elementi assegnati (`assigned`), la propria organizzazione (`organization`) o il proprio lavoro (`own`).

| Ruolo | Autorità e perimetro predefinito |
| :-- | :-- |
| `owner` — Owner | Autorità amministrativa sulle assegnazioni e sugli override, oltre a lettura, scrittura, verifica, eliminazione e gestione su tutto il cantiere. Include i nominativi e le ore individuali del cantiere. |
| `site_manager` — Site Manager | Autorità **operativa** su tutto il cantiere, con lo stesso template operativo dell'owner e accesso ai nominativi. Non può assegnare, correggere o revocare ruoli né creare override. |
| `supervisor` — Supervisor | Legge tutto il cantiere; scrive e verifica sugli elementi assegnati. I nominativi e le ore individuali sono limitati al perimetro assegnato. |
| `hse` — HSE | Ruolo di responsabilità HSE con lettura, scrittura e verifica su tutto il cantiere, oltre all'accesso ai nominativi del cantiere. |
| `quality` — Quality | Ruolo di responsabilità Quality con lettura, scrittura e verifica su tutto il cantiere, oltre all'accesso ai nominativi del cantiere. |
| `pm` — Project Manager | Ampia autorità operativa sul cantiere. Per impostazione predefinita l'accesso ai dati del personale è **aggregato**: i nominativi e le ore individuali richiedono un'autorizzazione esplicita e limitata al cantiere. |
| `contractor_admin` — Contractor administrator | Legge il cantiere; scrive e accede ai nominativi soltanto nel perimetro della propria organizzazione. |
| `worker` — Worker | Legge gli elementi assegnati e scrive sul proprio lavoro. |
| `viewer` — Viewer | Sola lettura su tutto il cantiere. |

Questi template appartengono al nuovo resolver dei ruoli. Le chiavi `editor`, `verifier` e `demo_user` restano per compatibilità ma non sono tra i nove ruoli standard assegnabili dal pannello.

### Autorità amministrativa e operativa

L'**owner** è l'autorità amministrativa: solo un owner attivo con il permesso `manage` può cambiare le assegnazioni e registrare gli override tramite API e pannello. Il **Site Manager** è l'autorità operativa: il suo template gli consente di operare sul cantiere e di consultare le assegnazioni tramite API se ha `read`, ma non di amministrare ruoli o override. Anche gli altri permessi `manage` presenti nei template non sostituiscono questo controllo riservato all'owner.

### Validità, correzione e revoca

Un'assegnazione ha `valid_from` obbligatorio e `valid_to` facoltativo; senza fine resta valida finché non viene revocata o sostituita da una correzione. I limiti sono inclusi. Una sola data viene normalizzata a mezzanotte UTC: non rappresenta automaticamente la fine dell'intera giornata locale. Le assegnazioni future e quelle scadute non concedono permessi.

La **correzione** conserva l'originale e crea una nuova assegnazione che lo sostituisce. La **revoca** richiede una motivazione nel pannello, conserva la riga nella cronologia ed è **immediata**: dalla richiesta successiva quel ruolo non contribuisce più ai permessi effettivi, anche se il suo intervallo di validità non è terminato.

### Override individuali

Un override riguarda una persona, un cantiere e un permesso, con la propria validità e motivazione. `allow` aggiunge il permesso; `deny` lo toglie. Se più regole sono attive, **il diniego vince** sia sui permessi ereditati dai ruoli sia su un `allow` concorrente. Gli override non si ereditano da altri cantieri e sono distinti dalle caselle **Accessi per modulo** delle appartenenze esistenti.

Per un `pm`, l'override `allow` su `workforce_names` è l'autorizzazione esplicita che abilita i nominativi e le ore individuali nel perimetro del cantiere; senza quell'autorizzazione il template mantiene il livello aggregato. Un eventuale `deny` sullo stesso permesso prevale sempre.

### I tre tipi di verifica

Il tipo di verifica è una regola del processo, non una conseguenza automatica del nome del ruolo:

- **Verifica di sé (`self`)**: la stessa persona controlla la propria dichiarazione, solo dove il processo lo consente. Non è una verifica indipendente.
- **Verifica da persona diversa**: chi verifica è un account diverso da chi ha eseguito o presentato il lavoro. È la separazione minima delle persone, ma non dimostra ulteriori indipendenze organizzative. È la regola usata dalle verifiche delle attività esistenti.
- **Verifica formalmente indipendente**: oltre a essere una persona diversa, chi verifica deve soddisfare i requisiti di indipendenza previsti dalla regola o dalla procedura applicabile. L'assegnazione di `hse`, `quality`, `site_manager` o un altro ruolo non dimostra da sola questa indipendenza formale; servono il requisito e l'evidenza propri del processo.

## Capacità dei ruoli applicativi esistenti

La tabella seguente descrive i flussi che continuano a usare l'appartenenza applicativa con `owner`, `editor`, `verifier` e `viewer`; non è la matrice dei nove template precedenti.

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
| Creare o eliminare tipi di avanzamento — solo API | Sì | No | No | No |
| Prenotare ore su presenze e avanzamento | Sì | Con accesso a Prenotazioni ore e Nominativi e ore individuali | No | No |
| Gestire il registro delle attrezzature | Sì | Sì | No | No |
| Approvare e applicare collegamenti alle imprese | Sì | Sì | No | No |
| Attivare i collegamenti o annullare un batch | Sì | No | No | No |
| Consultare il registro HSE | Sì | Sì | Sì | No |
| Inserire, modificare o eliminare eventi HSE | Sì | Sì | No | No |
| Censire le attrezzature HSE o registrare un'ispezione | Sì | Sì | No | No |
| Caricare allegati su attività, diario ed eventi HSE | Sì | Sì | No | No |
| Aprire gli allegati di un evento HSE | Sì | Sì | Sì | No |
| Eliminare un allegato — solo API | Sì | Sì | No | No |
| Creare impatti economici — solo API | Sì | Sì | Sì | No |
| Far avanzare o chiudere un impatto economico | Sì | No | Sì | No |

\* Solo se designato verificatore dell'attività, e mai sul proprio lavoro. L'owner può verificare anche attività di cui non è il verificatore designato, ma non può verificare ciò che ha eseguito lui stesso. Un'attività assegnata con un nome libero, senza account collegato, può essere verificata solo da un owner.

Le operazioni sul diario richiedono l'accesso al modulo **Diario**. Un autore mantiene il diritto di correggere una propria voce nella finestra di sette giorni anche se il suo ruolo diventa `viewer`. La motivazione dell'owner è obbligatoria per correggere voci altrui, senza autore associato o più vecchie di sette giorni. Vedi [Diario di cantiere](../../moduli/diario/#correggere-una-voce-e-consultarne-lo-storico).

## Come nasce un account

Un account può nascere in tre modi:

1. **Richiesta autonoma.** Dal modulo di accesso, chiunque può premere **Richiedi accesso** e inserire la propria email; un owner la approva e l'utente riceve una password temporanea (vedi [Accesso e account](../../guida/accesso/)).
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
- per l'appartenenza applicativa legacy i ruoli ammessi sono `owner`, `editor`, `verifier`, `viewer`; questo comando non crea un'assegnazione nel nuovo modello a nove ruoli.

Le capacità marcate **solo API** si usano chiamando gli endpoint descritti in [API REST](../../riferimento/api/).

L'import dall'interfaccia è descritto in [Importare un export di pianificazione](../import-pianificazione/). I passaggi di stato degli impatti economici e la chiusura con esito sono disponibili anche nel dettaglio dell'impatto.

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

## Gestire membri e assegnazioni

Le **appartenenze applicative legacy** si elencano e si modificano via API (`GET`/`POST /api/sites/{id}/members`) e sono riservate agli **owner**. Un owner non può rimuovere o declassare se stesso in questo flusso.

Le **assegnazioni datate dei nove ruoli** si gestiscono invece nella vista **Cantieri**: sotto **Accessi per modulo**, un owner trova il pannello **Ruoli di cantiere** per il cantiere selezionato. Il pannello mostra le assegnazioni attive e offre **Assegna ruolo**, **Correggi**, **Revoca** e **Override modulo**. Ogni operazione richiede una motivazione e la connessione. Gli stessi contratti sono disponibili tramite gli endpoint `roles` e `overrides` descritti in [API REST](../../riferimento/api/#cantieri); la cronologia completa e i template si leggono con `GET /api/sites/{id}/roles`.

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

- **Accessi predefiniti.** La maggior parte dei moduli è attiva per impostazione predefinita. **Logistica**, **Nominativi e ore individuali** e **Presenze in cantiere** richiedono una spunta esplicita per ogni membro che non è owner.
- **Sempre consentiti.** **Panoramica** e **Cantieri** restano accessibili a ogni membro. Le caselle degli owner sono bloccate, così nessun owner può chiudersi fuori da un modulo. Anche **Oggi**, la prima schermata su telefono, non ha una casella: mostra solo i moduli consentiti.
- **Logistica (`logistics`).** È la voce **Logistica** del gruppo **Gestione** e ha la sua colonna nella tabella. Resta spento per impostazione predefinita: un membro lo vede solo quando un owner mette la spunta, dalla tabella o con `PUT /api/member-access`, mentre un owner del cantiere lo vede sempre. Serve alla vista della logistica, con gli ordini e i pacchi, e agli endpoint di ordini, colli e spedizioni. Vedi [Logistica](../../moduli/logistica/) e [API REST](../../riferimento/api/#ordini-di-acquisto).
- **Nominativi e ore individuali (`workforce_names`).** La colonna abilita la consultazione di dipendenti e giornate individuali. Con **Prenotazioni ore** attivo, abilita il dettaglio delle prenotazioni. Con la casella deselezionata, **Prenotazioni ore** mostra il riepilogo delle ore importate per impresa, giorno o periodo. La colonna abilita anche la selezione del dipendente in **Idoneità**. Vedi [Prenotazioni ore](../../moduli/prenotazioni-ore/) e [Idoneità](../../moduli/idoneita/).
- **Presenze in cantiere (`workforce_presence`).** La colonna abilita una vista in sola lettura con nominativi, impresa, turno e orari previsti per il giorno operativo corrente. Si concede separatamente dagli accessi alle ore. Vedi [Presenze in cantiere](../../moduli/prenotazioni-ore/#presenze-in-cantiere).
- **Stato importazioni (`reporting`).** È la voce **Stato importazioni** del gruppo **Gestione** e ha la sua colonna nella tabella. È attivo per impostazione predefinita: un owner lo toglie come gli altri moduli. Serve alla vista che riepiloga l'ultimo bundle completo per ambito, con i conteggi per famiglia; è in sola lettura e richiede la connessione a un database di reporting configurata sul server. Vedi [Stato importazioni](../../moduli/reporting/) e [API REST](../../riferimento/api/#stato-importazioni).
- **Cosa cambia per il membro.** La voce del modulo sparisce dalla navigazione e un collegamento diretto mostra **Modulo non disponibile**. Le richieste via API rispondono `403 MODULE_FORBIDDEN`, sia in lettura sia in scrittura.
- **Dati aggregati.** La Panoramica legge deviazioni, avanzamento, ore, struttura progetto e impatti; il report legge deviazioni, avanzamento, ore e struttura progetto. Se escludi uno di questi moduli a un membro, la sua Panoramica non riesce a mostrare i dati aggregati. Il reporting legge un database separato e non i moduli del cantiere: escludere un modulo non cambia i suoi conteggi.
- **Solo online.** La tabella non è modificabile offline: le caselle sono disabilitate finché l'applicazione non è connessa.

Gli accessi per modulo si sommano ai permessi del ruolo e non li allargano mai: un `viewer` a cui resta attivo un modulo continua a non poter scrivere.

## Identità e sicurezza

Le password sono salvate con `scrypt`; le sessioni sono descritte in [Accesso e account](../../guida/accesso/). Non esiste recupero autonomo della password oltre al flusso "Password dimenticata" descritto nella stessa pagina.

L'accesso con **passkey** è facoltativo e ogni utente gestisce le proprie dalla finestra **Sicurezza** delle Impostazioni: aggiunta, rinomina ed eliminazione valgono solo per l'account di chi le chiede. Sul server le passkey richiedono `WEBAUTHN_RP_ID` e `WEBAUTHN_ORIGIN`: senza quelle variabili le rotte rispondono `503 WEBAUTHN_NOT_CONFIGURED` e l'applicazione mostra che le passkey non sono configurate, lasciando la password come unico accesso. L'ultima passkey di un account non si elimina.
