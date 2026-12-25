---
title: Condizioni d'uso della demo
description: "Condizioni per l'utilizzo della configurazione demo di SiteAssistant su installazione autonoma: finalità, uso consentito, limiti, responsabilità, sospensione e legge applicabile. Documento separato dall'informativa privacy."
---

> **Stato del documento.** Bozza in attesa di revisione legale (Lex) e approvazione del titolare prima della pubblicazione. È separata dall'[informativa privacy](../privacy-demo-informativa/) e non contiene basi giuridiche inventate: i punti legali sono in attesa di Lex e del titolare.

- **Ultimo aggiornamento:** 2026-12-20.

## 1. Scopo della demo

La configurazione demo di SiteAssistant serve esclusivamente a **valutare il prodotto** su un'installazione autonoma prima di un'eventuale adozione. Non è un servizio di produzione e non è offerta per l'uso operativo reale di cantieri. Il progetto non gestisce e non ospita un servizio demo pubblico.

## 2. Uso consentito

- Usare la demo solo con **dati sintetici e fittizi** forniti dal sistema o creati a scopo di prova.
- Non inserire **dati reali di progetto**, documenti riservati, dati personali di terzi, dati sanitari, termini contrattuali o credenziali di terzi.
- Non utilizzare la demo per scopi illeciti, abusivi o per compromettere la sicurezza del servizio o di terzi.

## 3. Limiti del servizio

- SiteAssistant è un **working demo, non un prodotto production-ready**: le funzionalità possono cambiare o essere rimosse senza preavviso.
- Il funzionamento offline è limitato ad **attività e diario di cantiere**; gli altri moduli richiedono la connessione.
- Il registro HSE e gli altri moduli non sostituiscono le procedure obbligatorie, le certificazioni o il giudizio professionale dell'organizzazione.

## 4. Responsabilità

- L'utente è responsabile di ciò che inserisce nella demo e del rispetto delle presenti condizioni.
- Nessun dato inserito a scopo di prova è garantito conservato: la demo può essere azzerata o ricostruita senza preavviso.

## 5. Informativa, condizioni e consenso

- Le presenti condizioni sono **descrittive**: non esiste una casella di accettazione e nessuna accettazione viene registrata; l'attivazione di un account non costituisce accettazione delle condizioni.
- La **presa visione dell'informativa privacy** è un'azione **distinta dal consenso**: l'informativa non richiede consenso e la sua presa visione non è una condizione d'uso.
- Nella configurazione demo l'**assistente AI è disattivato per impostazione predefinita**: nessun dato viene inviato a provider AI. Dove un amministratore del cantiere lo attiva sulla propria installazione si applicano i controlli di autorizzazione descritti nell'[informativa privacy](../privacy-demo-informativa/).

## 6. Accesso e sospensione

- L'accesso è **su invito personale**: non esiste un modulo pubblico per richiedere un account (vedi [informativa privacy](../privacy-demo-informativa/)). Il link monouso è valido **72 ore**, salvo precedente uso o revoca (`server/token-links.mjs:4`; `server/invitations.mjs:242–254`, verifica 2026-12-20).
- Il titolare può **sospendere o revocare l'accesso in qualsiasi momento**, senza preavviso, in caso di violazione delle presenti condizioni o per motivi di sicurezza.
- Gli account demo inattivi da 30 giorni possono essere disattivati dalla procedura di conservazione eseguita manualmente; non esiste una disattivazione automatica schedulata (`server/retention.mjs:13,43` e `scripts/retention-cleanup.mjs`, verifica 2026-12-20).

## 7. Legge applicabile

- **Legge italiana**, confermata dal titolare.
- Restano in ogni caso applicabili le **norme inderogabili** eventualmente applicabili (ad esempio in materia di responsabilità e tutela del consumatore), a prescindere dalla legge scelta.

## 8. Modifiche

Le presenti condizioni possono essere modificate; le modifiche saranno pubblicate su questa pagina con la data di aggiornamento e comunicate agli utenti registrati.
