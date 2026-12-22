import type { Changes, SQLQueryBindings } from 'bun:sqlite';
import { nodeFfi } from '../../platform/native-ffi';

const OK = 0;
const ROW = 100;
const DONE = 101;
const TRANSIENT = 0xffffffffffffffffn;
const sqliteText = new TextDecoder('utf-8', { ignoreBOM: true });
export const openFlags = Object.freeze({
  SQLITE_OPEN_READONLY: 1,
  SQLITE_OPEN_READWRITE: 2,
  SQLITE_OPEN_CREATE: 4,
  SQLITE_OPEN_NOFOLLOW: 0x01000000,
});
const errorNames = [
  'SQLITE_OK',
  'SQLITE_ERROR',
  'SQLITE_INTERNAL',
  'SQLITE_PERM',
  'SQLITE_ABORT',
  'SQLITE_BUSY',
  'SQLITE_LOCKED',
  'SQLITE_NOMEM',
  'SQLITE_READONLY',
  'SQLITE_INTERRUPT',
  'SQLITE_IOERR',
  'SQLITE_CORRUPT',
  'SQLITE_NOTFOUND',
  'SQLITE_FULL',
  'SQLITE_CANTOPEN',
  'SQLITE_PROTOCOL',
  'SQLITE_EMPTY',
  'SQLITE_SCHEMA',
  'SQLITE_TOOBIG',
  'SQLITE_CONSTRAINT',
  'SQLITE_MISMATCH',
  'SQLITE_MISUSE',
  'SQLITE_NOLFS',
  'SQLITE_AUTH',
  'SQLITE_FORMAT',
  'SQLITE_RANGE',
  'SQLITE_NOTADB',
];

function loadEngine(path: string) {
  const ffi = nodeFfi();
  const library = ffi.load(path);
  const pointer = 'void *';
  const output = '_Out_ void **';
  const bind = (name: string, result: string, ...args: string[]) =>
    library.func('sqlite3_' + name, result, args);
  try {
    return {
      ffi,
      close: bind('close', 'int', pointer),
      open: bind('open_v2', 'int', 'str', output, 'int', pointer),
      version: bind('libversion', 'str'),
      sourceId: bind('sourceid', 'str'),
      exec: bind('exec', 'int', pointer, 'str', pointer, pointer, pointer),
      error: bind('errmsg', 'str', pointer),
      errorString: bind('errstr', 'str', 'int'),
      errorCode: bind('extended_errcode', 'int', pointer),
      autoCommit: bind('get_autocommit', 'int', pointer),
      prepare: bind('prepare_v2', 'int', pointer, 'str', 'int', output, pointer),
      finalize: bind('finalize', 'int', pointer),
      reset: bind('reset', 'int', pointer),
      clear: bind('clear_bindings', 'int', pointer),
      step: bind('step', 'int', pointer),
      bindCount: bind('bind_parameter_count', 'int', pointer),
      bindName: bind('bind_parameter_name', 'str', pointer, 'int'),
      bindNull: bind('bind_null', 'int', pointer, 'int'),
      bindInteger: bind('bind_int64', 'int', pointer, 'int', 'int64_t'),
      bindReal: bind('bind_double', 'int', pointer, 'int', 'double'),
      bindText: bind('bind_text64', 'int', pointer, 'int', pointer, 'uint64_t', pointer, 'uint8_t'),
      bindBlob: bind('bind_blob64', 'int', pointer, 'int', pointer, 'uint64_t', pointer),
      columnCount: bind('column_count', 'int', pointer),
      columnName: bind('column_name', 'str', pointer, 'int'),
      columnType: bind('column_type', 'int', pointer, 'int'),
      columnInteger: bind('column_int64', 'int64_t', pointer, 'int'),
      columnReal: bind('column_double', 'double', pointer, 'int'),
      columnText: bind('column_text', pointer, pointer, 'int'),
      columnBlob: bind('column_blob', pointer, pointer, 'int'),
      columnBytes: bind('column_bytes', 'int', pointer, 'int'),
      changes: bind('changes64', 'int64_t', pointer),
      lastId: bind('last_insert_rowid', 'int64_t', pointer),
      unload: () => library.unload(),
    };
  } catch (error) {
    library.unload();
    throw error;
  }
}

type Engine = ReturnType<typeof loadEngine>;
type Handle = bigint;
let selected: { path: string; engine: Engine } | undefined;

export function selectNativeSqlite(path: string, identity: { version: string; sourceId: string }) {
  if (selected && selected.path !== path) throw Error('sqlite_engine_selection_changed');
  const engine = selected?.engine ?? loadEngine(path);
  if (engine.version() !== identity.version || engine.sourceId() !== identity.sourceId) {
    if (!selected) engine.unload();
    throw Error('sqlite_engine_identity_mismatch');
  }
  selected = { path, engine };
}

type Parameters = SQLQueryBindings[];
type Cell = string | number | bigint | Uint8Array | null;
type SqliteOptions = {
  readonly?: boolean;
  create?: boolean;
  readwrite?: boolean;
  strict?: boolean;
};
interface StatementOwner {
  engine: Engine;
  check(code: number): void;
  changeSummary(): Changes;
  forget(): void;
  strict: boolean;
}
class NativeStatement {
  #statement: Handle | null;
  #active = false;
  #bigInts = false;

  readonly #owner: StatementOwner;

  constructor(statement: Handle, owner: StatementOwner) {
    this.#statement = statement;
    this.#owner = owner;
  }

  safeIntegers(enabled = true): this {
    this.#bigInts = enabled;
    return this;
  }

  finalize(): void {
    if (this.#statement === null) return;
    if (this.#active) throw Error('sqlite_statement_in_use');
    const statement = this.#statement;
    this.#statement = null;
    this.#owner.forget();
    this.#owner.check(this.#owner.engine.finalize(statement));
  }

  *#read(args: Parameters, arrays: boolean): IterableIterator<Cell[] | Record<string, Cell>> {
    if (this.#statement === null) throw Error('sqlite_statement_closed');
    if (this.#active) throw Error('sqlite_statement_in_use');
    this.#active = true;
    const stmt = this.#statement;
    const engine = this.#owner.engine;
    try {
      this.#bind(stmt, args);
      for (;;) {
        const result: number = engine.step(stmt);
        if (result === DONE) return;
        if (result !== ROW) this.#owner.check(result);
        const names = Array.from(
          { length: engine.columnCount(stmt) },
          (_, index) => engine.columnName(stmt, index) as string,
        );
        const values = names.map((_, index) => this.#cell(stmt, index));
        yield arrays
          ? values
          : Object.fromEntries(names.map((name, index) => [name, values[index]!]));
      }
    } finally {
      // reset returns the prior step's result. That error was handled at step().
      engine.reset(stmt);
      engine.clear(stmt);
      this.#active = false;
    }
  }

  #bind(stmt: Handle, args: Parameters) {
    const engine = this.#owner.engine;
    const count: number = engine.bindCount(stmt);
    const first = args[0];
    const named =
      args.length === 1 && first && Object.getPrototypeOf(first) === Object.prototype
        ? (first as Record<string, SQLQueryBindings>)
        : undefined;
    if ((!named && args.length > count) || (this.#owner.strict && !named && args.length !== count))
      throw Error('sqlite_bindings_mismatch');
    for (let index = 1; index <= count; index++) {
      const key: string | null = named ? engine.bindName(stmt, index) : null;
      const value =
        named && key
          ? Object.hasOwn(named, key)
            ? named[key]
            : named[key.slice(1)]
          : args[index - 1];
      if (named && this.#owner.strict && value === undefined)
        throw Error('sqlite_bindings_mismatch');
      let result: number;
      if (value === null || value === undefined) result = engine.bindNull(stmt, index);
      else if (
        typeof value === 'bigint' ||
        typeof value === 'boolean' ||
        Number.isSafeInteger(value)
      )
        result = engine.bindInteger(stmt, index, BigInt(value as bigint | boolean | number));
      else if (typeof value === 'number') result = engine.bindReal(stmt, index, value);
      else if (typeof value === 'string') {
        const encoded = Buffer.from(value + '\0');
        result = engine.bindText(stmt, index, encoded, encoded.length - 1, TRANSIENT, 1);
      } else {
        const encoded = ArrayBuffer.isView(value)
          ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
          : value instanceof ArrayBuffer || value instanceof SharedArrayBuffer
            ? Buffer.from(value)
            : undefined;
        if (!encoded) throw Error('sqlite_binding_invalid');
        result = engine.bindBlob(
          stmt,
          index,
          encoded.length ? encoded : Buffer.alloc(1),
          encoded.length,
          TRANSIENT,
        );
      }
      this.#owner.check(result);
    }
  }

  #cell(stmt: Handle, index: number): Cell {
    const engine = this.#owner.engine;
    const type = engine.columnType(stmt, index);
    if (type === 1) {
      const value = engine.columnInteger(stmt, index);
      return this.#bigInts ? BigInt(value) : Number(value);
    }
    if (type === 2) return engine.columnReal(stmt, index);
    if (type === 3 || type === 4) {
      const address = (type === 3 ? engine.columnText : engine.columnBlob)(stmt, index);
      const length = engine.columnBytes(stmt, index);
      const data = length
        ? (engine.ffi.decode(address, 'uint8_t', length) as Uint8Array)
        : new Uint8Array();
      return type === 3 ? sqliteText.decode(data) : data;
    }
    return null;
  }

  iterate(...args: Parameters) {
    return this.#read(args, false);
  }

  get(...args: Parameters) {
    const rows = this.iterate(...args);
    try {
      return rows.next().value ?? null;
    } finally {
      rows.return?.();
    }
  }

  // The owner serializes connection access until the last native callback has returned.
  async getAsync(args: Parameters, signal?: AbortSignal) {
    let row: Record<string, Cell> | null = null;
    await this.readAsync(
      args,
      () => signal?.throwIfAborted(),
      (value) => {
        row = value;
        return false;
      },
    );
    return row as Record<string, Cell> | null;
  }

  async readAsync(
    args: Parameters,
    checkpoint: () => void,
    visit: (row: Record<string, Cell>) => boolean,
  ) {
    const stmt = this.#statement;
    if (stmt === null) throw Error('sqlite_statement_closed');
    if (this.#active) throw Error('sqlite_statement_in_use');
    this.#active = true;
    const engine = this.#owner.engine;
    try {
      this.#bind(stmt, args);
      let names: string[] | undefined;
      for (let index = 0; ; index++) {
        checkpoint();
        // Start every scan on a native thread. Drain a bounded burst on this
        // dedicated read host, then yield again so other WAL lanes can progress.
        const result: number =
          index % 32 !== 0
            ? engine.step(stmt)
            : await new Promise<number>((resolve, reject) => {
                engine.step.async(stmt, (error: unknown, code: number) =>
                  error ? reject(error) : resolve(code),
                );
              });
        checkpoint();
        if (result === DONE) return;
        if (result !== ROW) this.#owner.check(result);
        names ??= Array.from(
          { length: engine.columnCount(stmt) },
          (_, i) => engine.columnName(stmt, i) as string,
        );
        const row: Record<string, Cell> = {};
        for (let i = 0; i < names.length; i++) row[names[i]!] = this.#cell(stmt, i);
        if (!visit(row)) return;
      }
    } finally {
      engine.reset(stmt);
      engine.clear(stmt);
      this.#active = false;
    }
  }

  all(...args: Parameters) {
    return Array.from(this.iterate(...args));
  }

  values(...args: Parameters) {
    return Array.from(this.#read(args, true));
  }

  run(...args: Parameters) {
    for (const _row of this.iterate(...args)) {
      // PRAGMAs may return rows. Step through completion before releasing the statement.
    }
    const summary = this.#owner.changeSummary();
    return this.#bigInts
      ? summary
      : { ...summary, lastInsertRowid: Number(summary.lastInsertRowid) };
  }
}

export class NativeSqliteDatabase {
  readonly filename: string;
  readonly #engine: Engine;
  #handle: Handle | null;
  readonly #statements = new Set<NativeStatement>();
  readonly #cache = new Map<string, NativeStatement>();
  readonly #strict: boolean;

  constructor(path = ':memory:', options?: SqliteOptions | number) {
    if (!selected) throw Error('sqlite_engine_selection_required');
    this.filename = path;
    this.#engine = selected.engine;
    this.#strict = typeof options === 'object' && !!options.strict;
    if (path.includes('\0')) throw Error('sqlite_database_path_invalid');
    const flags =
      typeof options === 'number'
        ? options
        : options?.readonly
          ? openFlags.SQLITE_OPEN_READONLY
          : openFlags.SQLITE_OPEN_READWRITE |
            (options?.create === false || options?.readwrite === true
              ? 0
              : openFlags.SQLITE_OPEN_CREATE);
    const out: [Handle | null] = [null];
    const result: number = this.#engine.open(
      path,
      out,
      flags | openFlags.SQLITE_OPEN_NOFOLLOW,
      null,
    );
    this.#handle = out[0];
    if (result !== OK) {
      try {
        this.#check(result);
      } finally {
        this.close();
      }
    }
  }

  #check(code: number): void {
    if (code === OK) return;
    const errorCode: number =
      this.#handle === null ? code : this.#engine.errorCode(this.#handle) || code;
    const message: string =
      this.#handle === null ? this.#engine.errorString(code) : this.#engine.error(this.#handle);
    const name = errorNames[errorCode & 0xff] ?? 'SQLITE_ERROR';
    const exact =
      errorCode === (errorCode & 0xff)
        ? name
        : ({
            261: 'SQLITE_BUSY_RECOVERY',
            517: 'SQLITE_BUSY_SNAPSHOT',
            773: 'SQLITE_BUSY_TIMEOUT',
          }[errorCode] ?? `${name}_${errorCode}`);
    throw Object.assign(Error(message), { name: 'SQLiteError', code: exact, errno: errorCode });
  }

  #open(): Handle {
    if (this.#handle === null) throw Error('sqlite_database_closed');
    return this.#handle;
  }

  get inTransaction(): boolean {
    return this.#handle !== null && !this.#engine.autoCommit(this.#handle);
  }

  prepare(sql: string, ...args: Parameters): NativeStatement {
    const db = this.#open();
    const out: [Handle | null] = [null];
    this.#check(this.#engine.prepare(db, sql, -1, out, null));
    if (out[0] === null) throw Error('sqlite_statement_empty');
    const statement = new NativeStatement(out[0], {
      engine: this.#engine,
      check: (code) => this.#check(code),
      changeSummary: () => ({
        changes: Number(this.#engine.changes(db)),
        lastInsertRowid: BigInt(this.#engine.lastId(db)),
      }),
      forget: () => {
        this.#statements.delete(statement);
        if (this.#cache.get(sql) === statement) this.#cache.delete(sql);
      },
      strict: this.#strict,
    });
    if (args.length) {
      // Current consumers bind at execution. Refuse unsupported implicit binding.
      statement.finalize();
      throw Error('sqlite_prepare_bindings_unsupported');
    }
    this.#statements.add(statement);
    return statement;
  }

  query(sql: string): NativeStatement {
    const existing = this.#cache.get(sql);
    if (existing) return existing;
    const statement = this.prepare(sql);
    this.#cache.set(sql, statement);
    return statement;
  }

  exec(sql: string): void {
    this.#check(this.#engine.exec(this.#open(), sql, null, null, null));
  }

  run(sql: string, ...args: (SQLQueryBindings | SQLQueryBindings[])[]): Changes {
    const statement = this.prepare(sql);
    try {
      return statement.run(...(Array.isArray(args[0]) ? args[0] : (args as Parameters)));
    } finally {
      statement.finalize();
    }
  }

  transaction<A extends unknown[], Result>(work: (...args: A) => Result) {
    const begin =
      (mode: string) =>
      (...args: A) => {
        const nested = this.inTransaction;
        if (!nested) this.exec(mode);
        else this.exec('SAVEPOINT kite_transaction');
        try {
          const value = work(...args);
          this.exec(nested ? 'RELEASE kite_transaction' : 'COMMIT');
          return value;
        } catch (error) {
          try {
            if (this.inTransaction)
              this.exec(
                nested ? 'ROLLBACK TO kite_transaction; RELEASE kite_transaction' : 'ROLLBACK',
              );
          } catch (cleanup) {
            throw new AggregateError([error, cleanup], 'sqlite_rollback_failed');
          }
          throw error;
        }
      };
    const deferred = begin('BEGIN DEFERRED');
    const immediate = begin('BEGIN IMMEDIATE');
    const exclusive = begin('BEGIN EXCLUSIVE');
    return Object.assign(deferred, { deferred, immediate, exclusive });
  }

  close(): void {
    if (this.#handle === null) return;
    for (const statement of this.#statements) statement.finalize();
    this.#check(this.#engine.close(this.#handle));
    this.#handle = null;
  }
}
