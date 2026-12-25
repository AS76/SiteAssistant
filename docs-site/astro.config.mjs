import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// Hosting: GitHub Pages by default; override with DOCS_SITE / DOCS_BASE
// (for example a custom domain: DOCS_SITE=https://docs.example.com DOCS_BASE=/).
const site = process.env.DOCS_SITE || 'https://as76.github.io';
const base = process.env.DOCS_BASE || '/SiteAssistant';
// Redirect destinations are emitted verbatim into the static redirect pages,
// so they must carry the base prefix themselves (empty when DOCS_BASE=/).
const basePrefix = base.replace(/\/+$/, '');

export default defineConfig({
  site,
  base,
  redirects: {
    '/amministrazione/utenti-e-ruoli': `${basePrefix}/concetti/utenti-ruoli`,
    '/note/novita': `${basePrefix}/riferimento/novita`,
    '/note/rilascio': `${basePrefix}/riferimento/stato-prodotto`,
    '/note/versione': `${basePrefix}/riferimento/versione`,
    '/en/amministrazione/utenti-e-ruoli': `${basePrefix}/en/concetti/utenti-ruoli`,
    '/en/note/novita': `${basePrefix}/en/riferimento/novita`,
    '/en/note/rilascio': `${basePrefix}/en/riferimento/stato-prodotto`,
    '/en/note/versione': `${basePrefix}/en/riferimento/versione`,
  },
  integrations: [
    starlight({
      title: { it: 'SiteAssistant Docs', en: 'SiteAssistant Docs' },
      description:
        'Manuale operativo e riferimento tecnico di SiteAssistant: cantieri, attività, verifiche e diario di cantiere.',
      logo: { src: './src/assets/logo.svg', alt: 'SiteAssistant' },
      defaultLocale: 'root',
      locales: {
        root: { label: 'Italiano', lang: 'it' },
        en: { label: 'English', lang: 'en' },
      },
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/AS76/SiteAssistant',
        },
      ],
      editLink: {
        baseUrl: 'https://github.com/AS76/SiteAssistant/edit/main/docs-site/',
      },
      customCss: ['./src/styles/brand.css'],
      sidebar: [
        { label: 'Benvenuto', translations: { en: 'Welcome' }, link: '/' },
        { label: 'Supporto', translations: { en: 'Support' }, slug: 'supporto' },
        {
          label: 'Guida',
          translations: { en: 'Guide' },
          items: [
            { label: 'Accesso e sessioni', translations: { en: 'Sign in and sessions' }, slug: 'guida/accesso' },
            { label: 'Dati dimostrativi', translations: { en: 'Demo data' }, slug: 'guida/dati-dimostrativi' },
            { label: 'Funzioni comuni', translations: { en: 'Common features' }, slug: 'guida/funzioni-comuni' },
            { label: 'Guida rapida mobile', translations: { en: 'Mobile quick guide' }, slug: 'guida/mobile' },
            { label: 'Percorso: dalla pianificazione ai consuntivi', translations: { en: 'Path: from planning to actuals' }, slug: 'guida/percorso-pianificazione' },
            { label: 'Percorso: dal turno alla consegna', translations: { en: 'Path: from the shift to the handover' }, slug: 'guida/percorso-operativo' },
            { label: 'Assistente dati', translations: { en: 'Data assistant' }, slug: 'guida/assistente-ai' },
            { label: 'Impostazioni', translations: { en: 'Settings' }, slug: 'guida/impostazioni' },
          ],
        },
        {
          label: 'Concetti di base',
          translations: { en: 'Basics' },
          items: [
            { label: 'Cantiere e giorno operativo', translations: { en: 'Site and operational day' }, slug: 'concetti/cantiere' },
            { label: 'Funzionamento offline e limiti', translations: { en: 'Offline behaviour and limits' }, slug: 'concetti/offline' },
            { label: 'Utenti, ruoli e accessi per modulo', translations: { en: 'Users, roles and module access' }, slug: 'concetti/utenti-ruoli' },
          ],
        },
        {
          label: 'Operazioni',
          translations: { en: 'Operations' },
          items: [
            { label: 'Panoramica', translations: { en: 'Overview' }, slug: 'moduli/panoramica' },
            { label: 'Eccezioni', translations: { en: 'Exceptions' }, slug: 'moduli/eccezioni' },
            { label: 'Attività e verifiche', translations: { en: 'Tasks and verification' }, slug: 'moduli/attivita' },
            { label: 'Lookahead settimanale e PPC', translations: { en: 'Weekly lookahead and PPC' }, slug: 'moduli/lookahead' },
            { label: 'Registro documenti', translations: { en: 'Document register' }, slug: 'moduli/documenti' },
            { label: 'Deviazioni', translations: { en: 'Deviations' }, slug: 'moduli/deviazioni' },
            { label: 'Comunicazione cliente', translations: { en: 'Client communication' }, slug: 'moduli/comunicazione-cliente' },
            { label: 'Diario di cantiere', translations: { en: 'Site diary' }, slug: 'moduli/diario' },
          ],
        },
        {
          label: 'Cantiere',
          translations: { en: 'Site' },
          items: [
            { label: 'Avanzamento di cantiere', translations: { en: 'Site progress' }, slug: 'moduli/avanzamento' },
            { label: 'Consuntivazione ore', translations: { en: 'Time entries' }, slug: 'moduli/prenotazioni-ore' },
            { label: 'Presenze in cantiere', translations: { en: 'Site attendance' }, slug: 'moduli/presenze' },
            { label: 'Struttura progetto (WBS)', translations: { en: 'Project structure (WBS)' }, slug: 'moduli/wbs' },
            { label: 'Luoghi', translations: { en: 'Places' }, slug: 'moduli/luoghi' },
            { label: 'Asset', translations: { en: 'Assets' }, slug: 'moduli/asset' },
            { label: 'Fascicolo di consegna', translations: { en: 'Handover dossier' }, slug: 'moduli/fascicolo-consegna' },
            { label: 'Aree', translations: { en: 'Areas' }, slug: 'moduli/aree' },
            { label: 'Anagrafica', translations: { en: 'Registry' }, slug: 'moduli/anagrafica' },
            { label: 'Corrispondenza', translations: { en: 'Correspondence' }, slug: 'moduli/corrispondenze' },
            { label: 'Registri qualità', translations: { en: 'Quality registers' }, slug: 'moduli/qualita' },
            { label: 'Punti ITP', translations: { en: 'ITP points' }, slug: 'moduli/punti-itp' },
            { label: 'Elenco pendenze', translations: { en: 'Punch list' }, slug: 'moduli/rimanenze' },
            { label: 'Impatti economici', translations: { en: 'Cost impacts' }, slug: 'moduli/impatti-economici' },
          ],
        },
        {
          label: 'Gestione',
          translations: { en: 'Management' },
          items: [
            { label: 'Cantieri', translations: { en: 'Sites' }, slug: 'moduli/cantieri' },
            { label: 'Attrezzature', translations: { en: 'Tools' }, slug: 'moduli/attrezzature' },
            { label: 'Abilitazioni e formazione', translations: { en: 'Certifications & training' }, slug: 'moduli/idoneita' },
            { label: 'HSE', translations: { en: 'HSE' }, slug: 'moduli/hse' },
            { label: 'Logistica', translations: { en: 'Procurement' }, slug: 'moduli/logistica' },
            { label: 'Stato importazioni', translations: { en: 'Import status' }, slug: 'moduli/reporting' },
          ],
        },
        {
          label: 'Amministrazione',
          translations: { en: 'Administration' },
          items: [
            { label: 'Configurare un cantiere', translations: { en: 'Configure a site' }, slug: 'amministrazione/configurare-cantiere' },
            { label: 'Importare un export di pianificazione', translations: { en: 'Import a planning export' }, slug: 'amministrazione/import-pianificazione' },
            { label: 'Privacy e responsabilità', translations: { en: 'Privacy and responsibilities' }, slug: 'amministrazione/privacy-responsabilita' },
            { label: 'Inventario dei trattamenti', translations: { en: 'Record of processing activities' }, slug: 'amministrazione/inventario-trattamenti' },
            { label: 'Checklist di adozione', translations: { en: 'Deployment checklist' }, slug: 'amministrazione/privacy-checklist' },
            { label: 'Italia e UE', translations: { en: 'Italy and the EU' }, slug: 'amministrazione/privacy-italia-ue' },
            { label: 'Regno Unito', translations: { en: 'United Kingdom' }, slug: 'amministrazione/privacy-uk' },
            { label: 'Informativa demo (artt. 13-14)', translations: { en: 'Demo notice (Arts. 13-14)' }, slug: 'amministrazione/privacy-demo-informativa' },
            { label: 'Diritti nella demo', translations: { en: 'Demo rights' }, slug: 'amministrazione/privacy-demo-diritti' },
            { label: "Condizioni d'uso della demo", translations: { en: 'Demo terms of use' }, slug: 'amministrazione/condizioni-demo' },
          ],
        },
        {
          label: 'Riferimento',
          translations: { en: 'Reference' },
          items: [
            { label: 'API REST', translations: { en: 'REST API' }, slug: 'riferimento/api' },
            { label: 'Glossario', translations: { en: 'Glossary' }, slug: 'riferimento/glossario' },
            { label: 'Novità', translations: { en: "What's new" }, slug: 'riferimento/novita' },
            { label: 'Stato del prodotto e limiti', translations: { en: 'Product status and known limits' }, slug: 'riferimento/stato-prodotto' },
            { label: 'Matrice delle funzioni', translations: { en: 'Feature matrix' }, slug: 'riferimento/matrice-funzioni' },
            { label: 'Versione', translations: { en: 'Version' }, slug: 'riferimento/versione' },
          ],
        },
      ],
    }),
  ],
});
