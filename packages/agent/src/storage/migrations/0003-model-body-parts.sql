CREATE TABLE model_body_part (
  body_hash TEXT NOT NULL REFERENCES blob(hash) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  part_hash TEXT NOT NULL,
  part_size INTEGER NOT NULL CHECK(part_size > 0),
  base64 INTEGER NOT NULL CHECK(base64 IN (0,1)),
  PRIMARY KEY(body_hash,ordinal)
);
CREATE INDEX model_body_part_hash ON model_body_part(part_hash);
