---
title: Esercizio dei diritti — demo SiteAssistant
description: Procedura per accesso, rettifica, cancellazione, limitazione, opposizione e portabilità dei dati personali nella configurazione demo, e modalità di informazione degli utenti già registrati.
---

> **Stato del documento.** Bozza in attesa di revisione legale (Lex), verifica tecnica (Max) e approvazione del titolare prima della pubblicazione. La raccolta di nuove registrazioni resta bloccata fino alla pubblicazione dell'informativa completa e al superamento delle verifiche.

## 1. Canale unico

Tutte le richieste relative ai diritti (artt. 15–21 GDPR) vanno inviate a **privacy@asassi.cloud**, casella letta dal titolare per privacy, cookie e diritti, accessibile solo a persone autorizzate dal titolare.

## 2. Ricezione e protocollazione

1. Ogni richiesta viene protocollata con data di ricezione, canale, tipo di diritto richiesto e dati identificativi minimi necessari.
2. Si verifica l'identità del richiedente con il minimo di informazioni aggiuntive necessarie (ad esempio la corrispondenza dall'indirizzo email associato all'account). Non si chiedono mai password o credenziali.
3. La richiesta viene girata al titolare, che decide. **Nessun agente automatico prende decisioni sulle richieste privacy**: la responsabilità è del titolare.

## 3. Tempi di risposta

- Risposta entro **un mese** dalla ricezione.
- Per richieste complesse o numerose il termine può essere prorogato di **due mesi**, con comunicazione all'interessato entro il primo mese e motivazione.
- Richiesta ed esito sono tracciati; in caso di rifiuto motivato (richieste manifestamente infondate o reiterate) vengono comunicati il motivo e il diritto di reclamo.

## 4. Diritti gestiti

| Diritto | Art. | Come viene esaudito |
| --- | --- | --- |
| Accesso | 15 | Estratto dei dati personali dell'account e delle attività associate, in forma leggibile |
| Rettifica | 16 | Correzione dei dati errati (es. email, nome visualizzato) |
| Cancellazione | 17 | Cancellazione dell'account demo e dei dati associati secondo i criteri di conservazione; la cancellazione è eseguita dal titolare anche senza automazione; copie residue nei backup eliminate alla scadenza del backup |
| Limitazione | 18 | Blocco temporaneo del trattamento in caso di contestazione di esattezza o liceità |
| Opposizione | 21 | Cessazione del trattamento basato su interesse legittimo |
| Portabilità | 20 | Export dei dati forniti dall'interessato in formato strutturato, ove tecnicamente applicabile |

## 5. Utenti già registrati: presa visione, non consenso

- Per gli account già esistenti il software registra la presa visione quando la classe dichiarata dal gestore è `substantial` (oppure manca o non è riconosciuta): l'accesso ai dati resta bloccato finché la persona non conferma esplicitamente la versione corrente dell'informativa. Le modifiche `editorial` e `non_substantial` non bloccano l'uso; `new_consent` richiede un consenso separato, specifico e revocabile e non viene registrato come presa visione. La classe e i metadati `notice.consent` (versione e finalità dichiarate dall'operatore o dal titolare) sono una politica dell'operatore, non un'approvazione legale né una dichiarazione di conformità. Le prese visioni sono conservate in tabelle append-only e registrate in forma **minimale e versionata** (data, versione del testo, canale), con finalità di trasparenza ai sensi dell'art. 12 GDPR e base giuridica **art. 6, par. 1, lett. f) GDPR** (interesse legittimo alla trasparenza e accountability, con bilanciamento documentato): **non è consenso**. Le concessioni e le revoche del consenso separato sono conservate in una tabella append-only distinta (`privacy_consent_events`) con versione, finalità, decisione, metodo, data/ora e utente; dalla schermata bloccante o dalle Impostazioni la persona può revocare il consenso, e la revoca ripristina il blocco dei dati.
- La distinzione tra presa visione e consenso deve essere netta nell'interfaccia e nei testi: la casella dell'informativa non vale come consenso per un trattamento separato.

## 6. Reclamo al Garante

In ogni comunicazione sui diritti viene indicato il diritto di **proporre reclamo al Garante per la protezione dei dati personali** (www.garanteprivacy.it).

Vedi anche l'[informativa privacy della demo](../privacy-demo-informativa/).
