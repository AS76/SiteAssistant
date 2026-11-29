CREATE TABLE handover_dossiers (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  title TEXT NOT NULL,
  current_revision_id UUID,
  created_by_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE handover_dossier_revisions (
  id UUID PRIMARY KEY NOT NULL,
  dossier_id UUID NOT NULL REFERENCES handover_dossiers(id),
  revision INTEGER NOT NULL,
  supersedes_id UUID REFERENCES handover_dossier_revisions(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'superseded')),
  title TEXT NOT NULL,
  intended_use TEXT NOT NULL,
  excluded_place_ids TEXT NOT NULL DEFAULT '[]',
  valid_until DATE,
  completion_due DATE,
  content_hash TEXT,
  published_by_id UUID REFERENCES users(id),
  published_at TIMESTAMPTZ,
  created_by_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (dossier_id, revision)
);

CREATE TABLE handover_revision_refs (
  id UUID PRIMARY KEY NOT NULL,
  revision_id UUID NOT NULL REFERENCES handover_dossier_revisions(id),
  ref_kind TEXT NOT NULL CHECK (ref_kind IN ('place', 'asset', 'document', 'evidence')),
  ref_id TEXT NOT NULL,
  label TEXT NOT NULL,
  ref_status TEXT NOT NULL,
  recorded_path TEXT,
  position INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (revision_id, ref_kind, ref_id)
);

CREATE INDEX handover_dossiers_site ON handover_dossiers(site_id);
CREATE INDEX handover_dossier_revisions_dossier_revision ON handover_dossier_revisions(dossier_id, revision);
CREATE INDEX handover_revision_refs_revision_position ON handover_revision_refs(revision_id, position);
