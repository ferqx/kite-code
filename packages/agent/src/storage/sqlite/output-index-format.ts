export const outputIndexType = 'builtin.files.output-index';
export const outputIndexVersion = 1n;

/** Reject unsupported private index records at profile admission. */
export const unsupportedOutputIndex = `SELECT 1 FROM extension_record
  WHERE extension_id='builtin.files' AND scope_kind='session'
    AND key>='output-index/' AND key<'output-index0'
    AND (content_type<>'${outputIndexType}' OR content_version<>${outputIndexVersion}) LIMIT 1`;
