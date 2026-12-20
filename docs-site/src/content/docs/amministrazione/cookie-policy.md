---
title: Cookie policy tecnica
description: Cookie della configurazione esaminata di SiteAssistant, con nome, durata, finalità, attributi e distinzione dalla memoria locale del browser.
---

> **Ambito.** Questa pagina descrive il codice applicativo esaminato e la configurazione demo, non certifica la configurazione di ogni installazione né costituisce una valutazione legale. Il titolare deve verificare reverse proxy, hosting e servizi aggiunti, che possono introdurre altri cookie, e valutare i propri obblighi informativi e di consenso.

## Cookie utilizzati

Nel codice esaminato l'unico cookie applicativo è `sa_session`.

| Nome | Finalità | Durata | Attributi e contenuto |
| --- | --- | --- | --- |
| `sa_session` | Autenticazione: trasporta un token casuale opaco che collega il browser a una sessione valida sul server | `Max-Age=604800` secondi (**7 giorni**) al rilascio; al logout il server invia lo stesso nome con valore vuoto e `Max-Age=0` | `Path=/api`; `HttpOnly`; `SameSite=Lax`; `Secure` in produzione o sulla richiesta riconosciuta come HTTPS. Il browser conserva il bearer; il database conserva il relativo hash SHA-256 |

Non risultano altre voci con superficie `cookie` nel manifest di storage dell'applicazione. Nel perimetro verificato non vengono impostati cookie di analytics, advertising, profilazione o tracciamento di terze parti. Questa verifica tecnica non riguarda cookie eventualmente aggiunti dall'infrastruttura o da personalizzazioni fuori dal checkout.

## Durata del cookie e durata della sessione

I sette giorni del cookie coincidono con il limite assoluto della sessione, ma **non garantiscono sette giorni di accesso**:

- il server rifiuta una sessione dopo **12 ore senza attività autenticata**, anche se il cookie non è ancora scaduto;
- logout, revoca, disattivazione o limitazione dell'account possono terminare prima la validità server-side;
- la cancellazione del cookie nel browser non equivale necessariamente alla revoca della sessione sul server; uscire quando si è online invia la revoca e il cookie di cancellazione;
- `Path=/api` limita l'invio del cookie alle rotte API corrispondenti; `HttpOnly` impedisce la lettura tramite JavaScript del browser; `SameSite=Lax` e `Secure` hanno il comportamento indicato in tabella, con `Secure` non presente in una normale esecuzione locale HTTP non di produzione.

## Memoria del browser che non è un cookie

La PWA usa anche `localStorage`, `sessionStorage`, IndexedDB e Cache Storage per preferenze, copia offline, coda e cache; un allegato caricato offline può restare in IndexedDB fino alla sincronizzazione, allo scarto o alla scadenza della quarantena. I bearer di invito e reset spostati dal fragment alla memoria della scheda non sono cookie. Questi meccanismi e i rispettivi limiti sono descritti in [Privacy e responsabilità](../privacy-responsabilita/) e nella [checklist di adozione](../privacy-checklist/): non vanno contati come ulteriori cookie.

## Valutazione del titolare

`sa_session` è necessario alla funzione tecnica di autenticazione. La classificazione legale del cookie e la necessità di un banner, di altre informative o di controlli per strumenti non necessari restano una valutazione del titolare per l'installazione concreta. Se vengono introdotti analytics, advertising o altri strumenti, questa tabella e la relativa configurazione devono essere aggiornate prima dell'uso.

La pagina `/cookie-policy` generata dall'applicazione usa il medesimo manifest di storage per la propria rappresentazione configurabile; questa pagina del manuale non la sostituisce come informativa dell'istanza.

## Fonti tecniche

Verifica nel checkout del **2026-12-20**:

- `server/auth.mjs:9–11` — TTL assoluto e per inattività della sessione;
- `server/auth.mjs:17,378–395,411–438` — token casuale, hash e verifica della sessione;
- `server/auth.mjs:397–408` — `Path=/api`, `HttpOnly`, `SameSite=Lax`, `Max-Age=604800` e condizione di `Secure`;
- `server/http.mjs:685,770,793,838,1272,1285` — rilascio del cookie e cancellazione al logout;
- `app/storage-manifest.mjs:58–78` — unica voce `cookie`, finalità, percorso API e durata dichiarata;
- `app/storage-manifest.mjs:79` e successive voci del manifest — meccanismi di memoria locale distinti dai cookie.
