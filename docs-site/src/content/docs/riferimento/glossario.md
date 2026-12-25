---
title: Glossario
description: Terminologia italiana e inglese usata in SiteAssistant.
---

| Italiano | English | Significato |
| :-- | :-- | :-- |
| Cantiere | Site | Unità organizzativa che raccoglie attività e diario |
| Attività | Task | Unità di lavoro con esecutore e verificatore distinti |
| Tipo di attività | Task type | Classificazione dell'attività: ordinaria (predefinita) o correttiva |
| Abilitazioni e formazione | Certifications & training | Certificazione di un dipendente: abilitazione, formazione o altro attestato |
| Preavviso scadenze (giorni) | Expiry reminder window (days) | Giorni prima della scadenza entro cui una certificazione è «In scadenza»; 0 disattiva gli avvisi |
| HSE | HSE | Registro di near miss, infortuni e osservazioni di cantiere, senza dati sanitari |
| Corrispondenza | Correspondence | Voce del registro delle comunicazioni formali del cantiere: RFI, istruzione, comunicazione, lettera o trasmittale |
| NCR | NCR | Rapporto di non conformità del registro di qualità: registra una non conformità rispetto al requisito, con risposta, verifica della risoluzione e chiusura come fatti distinti |
| Trasmittale | Transmittal | Corrispondenza che elenca le revisioni di documento trasmesse; l'istantanea di trasmissione nomina esattamente i documenti inviati |
| Esecutore | Executor | Chi esegue materialmente l'attività |
| Verificatore | Verifier | Chi controlla e chiude il lavoro |
| Sottomissione | Submission | Passaggio a `to_verify` con nota di esecuzione |
| Verifica | Verification | Approvazione che porta l'attività a `closed` |
| Blocco | Block | Stato `blocked` con motivazione |
| Riapertura | Reopen | Ritorno a `in_progress` di un'attività chiusa |
| Diario | Site diary / Logbook | Piano, consuntivo, impedimenti e prossimo passo per turno |
| Turno | Shift | Frazione operativa: `day` o `night` |
| Giorno operativo | Operational day | Giorno che inizia all'ora di taglio (default 06:00), non a mezzanotte |
| Ora di taglio | Cutoff time | Orario locale che separa due giorni operativi |
| Struttura progetto | Project structure (WBS) | Gerarchia dei lavori importata dal Time Schedule, con nodi e modifiche locali tenuti separati dalla fonte |
| Padre sintetico | Synthetic parent | Voce WBS ricostruita perché mancava nel Time Schedule |
| Dipendente | Employee | Record del personale di cantiere (proiezione in sola lettura) |
| Presenza | Work day | Giornata lavorativa di un dipendente, con orari e turno |
| Avanzamento di cantiere | Site progress | Voce di avanzamento importata, collegata alla WBS quando la corrispondenza è univoca |
| Tipo di avanzamento | Progress type | Insieme di step con pesi che definisce come si misura una voce |
| Peso dello step | Step weight | Percentuale di una voce assegnata a uno step; la somma deve essere 100 |
| Storico avanzamento | Progress history | Registrazioni in sola aggiunta da cui si calcolano le curve |
| Ore pianificate | Planned hours | Ore previste per una voce di avanzamento; se assenti si usano quelle del nodo WBS collegato |
| Lavoro prodotto | Work produced | Pannello con ore pianificate, prodotte e registrate; in gergo tecnico EV, PV, AC, CPI e SPI |
| Mappatura colonne | Column mapping | Alias e campi di identità configurati per cantiere e famiglia di import |
| Identità di riga | Row identity | Campi che riconoscono una riga tra un import e il successivo |
| Import di pianificazione | Planning import | Caricamento di un export xlsx con anteprima e conferma, senza cancellazioni |
| Bundle completo | Complete bundle | Caricamento di dati chiuso per intero per un ambito di progetto; il reporting ne mostra l'ultimo per ogni ambito |
| Stato importazioni | Import status | Vista in sola lettura con i conteggi dell'ultimo bundle completo per ambito |
| Assistente dati | Data assistant | Pannello di domande sui dati del cantiere, in sola lettura |
| Impostazioni | Settings | Valuta e separatori di importi e numeri, salvati nel browser |
| Deviazione | Deviation | Scostamento importato, con stato, priorità e date |
| Consuntivazione ore | Time entries | Vista in cui le ore di una presenza sono attribuite a una voce di avanzamento |
| Ore registrate | Logged hours | Ore inserite nell'applicazione, attribuite a una presenza e a una voce di avanzamento |
| Ore da export ERP | ERP booked hours | Ore già attribuite nell'export di pianificazione: fotografia dell'export, non disponibilità attuale |
| Impatto economico | Cost impact | Richiesta interna collegata a una o più deviazioni, con importo e esito |
| Esito | Result | Chiusura di un impatto economico: `settled`, `dropped` o `rejected` |
| Allegato | Attachment | File collegato ad attività, diario, cantiere o evento HSE |
| Invito personale | Personal invitation | Invito monouso con cui chi amministra l'applicazione apre un account |
| Ruolo di cantiere | Site role | `owner`, `editor`, `verifier`, `viewer` |
| Amministratore del cantiere | Site administrator | Ruolo `owner` del cantiere |
| Evidenza | Evidence | Nota testuale che accompagna la sottomissione |
| Appartenenza | Membership | Legame utente-cantiere con un ruolo |

La terminologia inglese è quella usata dall'interfaccia quando si seleziona **EN**; i valori tecnici (`todo`, `in_progress`, `to_verify`, `closed`, `blocked`) restano identici in entrambe le lingue.


## Etichette di gruppo e stati del singolo record

| Livello | Etichetta | Cosa significa |
| :-- | :-- | :-- |
| Indicatore / KPI | Deviazioni in gestione | aperte + approvate + in corso + lavoro completato |
| Colonna o gruppo della bacheca | Da avviare | aggregato di `open` + `approved`; non è uno stato |
| Stato del singolo record | Aperta | solo lo stato `open` |
| Stato del singolo record | Approvato / In corso / Lavoro completato / Chiusa / Respinta | il singolo stato del record |
| Colonna del report Avanzamento | Aperte | tutte le deviazioni non chiuse e non respinte, **incluso lo stato mancante** |

**Deviazioni in gestione**, **Da avviare** e **Aperta** non sono intercambiabili: la prima è un indicatore, la seconda un gruppo, la terza uno stato del singolo record.
