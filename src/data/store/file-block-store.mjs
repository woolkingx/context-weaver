import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import { assertReadOnlyStatement, installReadOnlyAuthorizer } from '../sql/sql-guard.mjs';
import { CacheSchema } from './cache-schema.mjs';
import { FileBlocks } from './file-blocks.mjs';
import { FileLedger } from './file-ledger.mjs';
import { GraphProjection } from '../projection/graph-projection.mjs';
import { OwnerManifest } from './owner-manifest.mjs';
import { OwnerPublication } from './owner-publication.mjs';

// Canonical Store owner and composition root of one cache database. It owns the
// SQLite connection, its transaction and read-snapshot lifecycle, and close.
// Table access lives in the composed targets, which consumers reach by
// `store.<target>.method(payload)`; the raw database handle is never exposed.
export class FileBlockStore {
  #db = null;

  #dbPath = null;

  #jsonbSupported = false;

  #readSnapshotOpen = false;

  #wrote = false;

  #targets = null;

  open({ dbPath } = {}) {
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    this.#db = db;
    this.#dbPath = dbPath;
    this.#wrote = false;
    try {
      db.exec('PRAGMA busy_timeout=5000');
      if (dbPath !== ':memory:') {
        db.exec('PRAGMA journal_mode=WAL');
        db.exec('PRAGMA synchronous=NORMAL');
        db.exec('PRAGMA temp_store=MEMORY');
        db.exec('PRAGMA journal_size_limit=16777216');
        const [{ page_count: pageCount } = { page_count: 0 }] = db.prepare('PRAGMA page_count').all();
        if (pageCount === 0) db.exec('PRAGMA auto_vacuum=INCREMENTAL');
      }
      ({ jsonbSupported: this.#jsonbSupported } = CacheSchema.ensure({ db, dbPath }));
      const jsonbSupported = this.#jsonbSupported;
      const transaction = (work) => this.#transaction(work);
      const blocks = new FileBlocks({ db, jsonbSupported });
      const ledger = new FileLedger({ db, jsonbSupported });
      const projection = new GraphProjection({ db });
      const manifests = new OwnerManifest({ db, jsonbSupported, blocks });
      this.#targets = {
        blocks,
        ledger,
        manifests,
        publication: new OwnerPublication({
          transaction, blocks, ledger, manifests, projection,
        }),
      };
      return this;
    } catch (error) {
      this.#db = null;
      this.#jsonbSupported = false;
      this.#readSnapshotOpen = false;
      this.#targets = null;
      try {
        db.close();
      } catch {
        // Keep the initialization error as the observable failure.
      }
      throw error;
    }
  }

  get blocks() {
    this.#ensureOpen();
    return this.#targets.blocks;
  }

  get ledger() {
    this.#ensureOpen();
    return this.#targets.ledger;
  }

  get manifests() {
    this.#ensureOpen();
    return this.#targets.manifests;
  }

  get publication() {
    this.#ensureOpen();
    return this.#targets.publication;
  }

  supportsJsonb() {
    this.#ensureOpen();
    return this.#jsonbSupported;
  }

  query({ sql, params = [] } = {}) {
    this.#ensureOpen();
    return this.#db.prepare(sql).all(...params);
  }

  exec({ sql } = {}) {
    this.#ensureOpen();
    this.#db.exec(sql);
  }

  readOnlyQuery({
    sql, params = [], blockedTables = [], forbiddenTables = [],
  } = {}) {
    this.#ensureOpen();
    assertReadOnlyStatement(sql);
    installReadOnlyAuthorizer(this.#db, { blockedTables, forbiddenTables });
    try {
      return this.query({ sql, params });
    } finally {
      this.#db.setAuthorizer(() => 0);
    }
  }

  beginReadSnapshot() {
    if (!this.#db) throw new Error('FileBlockStore is not open.');
    if (this.#readSnapshotOpen) return;
    try {
      this.#db.exec('BEGIN DEFERRED');
      this.#db.prepare('SELECT COUNT(*) FROM file_blocks').get();
      this.#readSnapshotOpen = true;
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch {
        // Preserve the original error.
      }
      throw error;
    }
  }

  endReadSnapshot() {
    if (!this.#db || !this.#readSnapshotOpen) return;
    this.#db.exec('ROLLBACK');
    this.#readSnapshotOpen = false;
  }

  compact({ force = false } = {}) {
    this.#ensureOpen();
    if (this.#dbPath === ':memory:') return { compacted: false };
    this.endReadSnapshot();
    const [{ page_count: pageCount } = { page_count: 0 }] = this.#db.prepare('PRAGMA page_count').all();
    const [{ freelist_count: freelistCount } = { freelist_count: 0 }] = this.#db.prepare('PRAGMA freelist_count').all();
    const [{ auto_vacuum: autoVacuum } = { auto_vacuum: 0 }] = this.#db.prepare('PRAGMA auto_vacuum').all();
    let reclaimed = false;
    if (force || (autoVacuum === 0 && freelistCount > 0)) {
      if (autoVacuum === 0) this.#db.exec('PRAGMA auto_vacuum=INCREMENTAL');
      this.#db.exec('VACUUM');
      this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      reclaimed = true;
    } else if (autoVacuum === 2 && (freelistCount >= 1024 || (pageCount > 0 && freelistCount / pageCount >= 0.2))) {
      this.#db.exec(`PRAGMA incremental_vacuum(${freelistCount})`);
      this.#db.exec('PRAGMA wal_checkpoint(PASSIVE)');
      reclaimed = true;
    }
    this.#db.exec('PRAGMA optimize');
    return {
      compacted: reclaimed, pageCount, freelistCount, autoVacuum,
    };
  }

  close() {
    try {
      this.endReadSnapshot();
      if (this.#db && this.#dbPath !== ':memory:' && this.#wrote) {
        try {
          this.#db.exec('PRAGMA optimize');
          this.#db.exec('PRAGMA wal_checkpoint(PASSIVE)');
        } catch {
          // Best-effort maintenance on close.
        }
      }
    } finally {
      this.#db?.close();
      this.#db = null;
      this.#dbPath = null;
      this.#readSnapshotOpen = false;
      this.#wrote = false;
      this.#targets = null;
    }
  }

  #transaction(work) {
    this.#ensureOpen();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      this.#wrote = true;
      return result;
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch { /* preserve the source error */ }
      throw error;
    }
  }

  #ensureOpen() {
    if (!this.#db) throw new Error('FileBlockStore is not open.');
  }
}
