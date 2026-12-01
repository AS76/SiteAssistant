CREATE TABLE hse_inspection_links (
  site_id TEXT NOT NULL REFERENCES sites(id),
  inspection_id TEXT NOT NULL REFERENCES hse_inspections(id),
  person_id TEXT,
  company_id TEXT,
  person_label TEXT,
  company_label TEXT,
  fact_date DATE NOT NULL,
  person_attributed_at TEXT,
  person_batch_id TEXT,
  company_attributed_at TEXT,
  company_batch_id TEXT,
  PRIMARY KEY (site_id, inspection_id),
  FOREIGN KEY (site_id, person_id) REFERENCES registry_people(site_id, id),
  FOREIGN KEY (site_id, company_id) REFERENCES registry_companies(site_id, id),
  CONSTRAINT hse_inspection_links_target_check CHECK (person_id IS NOT NULL OR company_id IS NOT NULL)
);
