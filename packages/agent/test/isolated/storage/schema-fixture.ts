import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import {
  currentSchema,
  type SchemaVersion,
  schemaQuery,
} from '../../../src/storage/sqlite/migrations';

/** Generate previous snapshots only to exercise rejection and SQL fixtures. */
export function supportedSchemas(): SchemaVersion[] {
  const db = new Database(':memory:');
  const migrations: SchemaVersion['migrations'] = [];
  try {
    return currentSchema().migrations.map((step) => {
      db.exec(step.sql);
      migrations.push(step);
      return {
        schema: JSON.stringify(db.query(schemaQuery).all()),
        checksum:
          migrations.length === 1
            ? step.checksum
            : createHash('sha256')
                .update(migrations.map((item) => item.checksum).join(':'))
                .digest('hex'),
        migrations: [...migrations],
      };
    });
  } finally {
    db.close(true);
  }
}
