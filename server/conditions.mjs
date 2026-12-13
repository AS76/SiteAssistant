import { instanceAssistantDisabled, languageFromRequest, pageShell } from './privacy.mjs';

// Descriptive terms of use for the hosted demo. They exist so the footer can
// link to a real page instead of a placeholder. They are not a contract and
// they record nothing: there is no acceptance checkbox anywhere in the product
// and no acceptance is persisted. Legal review is pending, as stated on the
// page itself. Do not invent legal substance here.
export function renderConditionsPage(language) {
  const it = language === 'it';
  const instanceOff = instanceAssistantDisabled();
  return pageShell({
    language,
    title: it ? 'Condizioni d’uso della demo' : 'Demo terms of use',
    body: `<a class="back" href="/">← SiteAssistant</a>
<h1>${it ? 'Condizioni d’uso della demo' : 'Demo terms of use'}</h1>
<p class="meta">${it ? 'Ultimo aggiornamento' : 'Last updated'}: <time datetime="2026-12-13">2026-12-13</time></p>
<div class="note"><strong>${it ? 'Documento descrittivo.' : 'Descriptive document.'}</strong> ${it ? 'Queste condizioni descrivono come usare la demo ospitata. Non richiedono alcuna accettazione: non esiste una casella da spuntare e nessuna accettazione viene registrata. Il testo è in attesa di revisione legale.' : 'These terms describe how to use the hosted demo. They do not require any acceptance: there is no checkbox to tick and no acceptance is recorded. The text is pending legal review.'}</div>
<h2>${it ? 'Scopo della demo' : 'Purpose of the demo'}</h2>
<p>${it ? 'La demo ospitata di SiteAssistant serve esclusivamente a valutare il prodotto prima di un’eventuale adozione. Non è un servizio di produzione e non è offerta per l’uso operativo reale di cantieri.' : 'The hosted SiteAssistant demo exists solely to evaluate the product before any adoption. It is not a production service and it is not offered for the real operational use of construction sites.'}</p>
<h2>${it ? 'Uso consentito' : 'Permitted use'}</h2>
<ul>
<li>${it ? 'Usare la demo solo con dati sintetici e fittizi, forniti dal sistema o creati a scopo di prova.' : 'Use the demo only with synthetic, fictional data, provided by the system or created for evaluation.'}</li>
<li>${it ? 'Non inserire dati reali di progetto, documenti riservati, dati personali di terzi, dati sanitari, termini contrattuali o credenziali di terzi.' : 'Do not enter real project data, confidential documents, personal data of third parties, health data, contractual terms or third-party credentials.'}</li>
<li>${it ? 'Non utilizzare la demo per scopi illeciti, abusivi o per compromettere la sicurezza del servizio o di terzi.' : 'Do not use the demo for unlawful or abusive purposes or to compromise the security of the service or of third parties.'}</li>
</ul>
<h2>${it ? 'Limiti del servizio' : 'Service limits'}</h2>
<ul>
<li>${it ? 'SiteAssistant in demo non è production-ready: funzionalità possono cambiare o essere rimosse senza preavviso.' : 'SiteAssistant in demo is not production-ready: features may change or be removed without notice.'}</li>
<li>${it ? 'La demo non è un servizio di produzione: può essere modificata, sospesa o interrotta.' : 'The demo is not a production service: it may be changed, suspended or interrupted.'}</li>
<li>${it ? 'Il funzionamento offline è limitato ad attività e diario di cantiere; gli altri moduli richiedono la connessione.' : 'Offline operation is limited to tasks and the site diary; other modules require a connection.'}</li>
<li>${it ? (instanceOff ? 'Sull’istanza demo l’assistente AI è disattivato a livello di istanza e non può essere attivato dai proprietari dei cantieri.' : 'L’assistente AI è disattivato per impostazione predefinita; un proprietario di cantiere può attivarlo e l’informativa va aggiornata prima dell’attivazione.') : (instanceOff ? 'On the demo instance the AI assistant is disabled at instance level and cannot be enabled by site owners.' : 'The AI assistant is disabled by default; a site owner can enable it and the notice must be updated before activation.')}</li>
</ul>
<h2>${it ? 'Accesso' : 'Access'}</h2>
<ul>
<li>${it ? 'L’accesso è su invito personale: non esiste un modulo pubblico per richiedere un account.' : 'Access is by personal invitation: there is no public form to request an account.'}</li>
<li>${it ? 'Attivare un account non registra alcuna accettazione delle presenti condizioni.' : 'Activating an account does not record any acceptance of these terms.'}</li>
<li>${it ? 'Il titolare può sospendere o revocare l’accesso in qualsiasi momento, in caso di violazione di queste condizioni o per motivi di sicurezza.' : 'The controller may suspend or revoke access at any time, in case of breach of these terms or for security reasons.'}</li>
<li>${it ? 'Gli account demo inattivi possono essere disattivati dopo 30 giorni dall’ultimo accesso; la procedura è in verifica.' : 'Inactive demo accounts may be disabled after 30 days without a sign-in; the procedure is under verification.'}</li>
</ul>
<h2>${it ? 'Privacy' : 'Privacy'}</h2>
<p>${it ? 'Il trattamento dei dati è descritto nell’informativa privacy, inclusi conservazione e diritti. La pagina è raggiungibile dal piè di pagina o a <a href="/privacy?lang=it">/privacy</a>.' : 'How data is processed is described in the privacy notice, including retention and rights. It is reachable from the footer or at <a href="/privacy?lang=en">/privacy</a>.'}</p>
<h2>${it ? 'Norme inderogabili' : 'Mandatory law'}</h2>
<p>${it ? 'Restano applicabili le norme inderogabili eventualmente applicabili alla demo ospitata, a prescindere da queste condizioni.' : 'Any mandatory provisions of applicable law remain applicable to the hosted demo, regardless of these terms.'}</p>
<h2>${it ? 'Modifiche' : 'Changes'}</h2>
<p>${it ? 'Queste condizioni possono essere modificate; le modifiche saranno pubblicate su questa pagina con la data di aggiornamento.' : 'These terms may change; changes will be published on this page with the updated date.'}</p>
<p class="small">${it ? 'Documento descrittivo; non è una dichiarazione di conformità né un atto di accettazione.' : 'Descriptive document; it is not a declaration of compliance and not an act of acceptance.'}</p>`
  });
}

export function conditionsResponse(request, response, url) {
  const path = url.pathname;
  if (path === '/condizioni/') {
    response.writeHead(308, { Location: '/condizioni' + url.search });
    response.end();
    return true;
  }
  if (path !== '/condizioni') return false;
  const language = languageFromRequest(request, url);
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Vary': 'Accept-Language', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  response.end(renderConditionsPage(language));
  return true;
}
