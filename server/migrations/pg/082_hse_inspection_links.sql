CREATE TABLE hse_inspection_links (
  site_id UUID NOT NULL REFERENCES sites(id),
  inspection_id UUID NOT NULL REFERENCES hse_inspections(id),
  person_id UUID,
  company_id UUID,
  person_label TEXT,
  company_label TEXT,
  fact_date DATE NOT NULL,
  person_attributed_at TIMESTAMPTZ,
  person_batch_id UUID,
  company_attributed_at TIMESTAMPTZ,
  company_batch_id UUID,
  PRIMARY KEY (site_id, inspection_id),
  FOREIGN KEY (site_id, person_id) REFERENCES registry_people(site_id, id),
  FOREIGN KEY (site_id, company_id) REFERENCES registry_companies(site_id, id),
  CONSTRAINT hse_inspection_links_target_check CHECK (person_id IS NOT NULL OR company_id IS NOT NULL)
);
