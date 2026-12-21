import { randomUUID } from 'node:crypto';

import { getConnection } from '@/modules/database/connection.js';

export type SshHostAuthType = 'password' | 'key';

/** A saved host as stored; the encrypted columns never leave the server. */
export type SshHostRow = {
    host_id: string;
    user_id: number;
    name: string;
    hostname: string;
    port: number;
    username: string;
    auth_type: SshHostAuthType;
    secret_encrypted: string;
    passphrase_encrypted: string | null;
    host_fingerprint: string | null;
    created_at: string;
    updated_at: string;
};

/** The shape returned by the REST API and the websocket host resolver. */
export type SshHostMetadata = Omit<
    SshHostRow,
    'secret_encrypted' | 'passphrase_encrypted' | 'user_id'
> & {
    hasPassphrase: boolean;
};

export type CreateSshHostInput = {
    userId: number;
    name: string;
    hostname: string;
    port: number;
    username: string;
    authType: SshHostAuthType;
    secretEncrypted: string;
    passphraseEncrypted: string | null;
};

export type UpdateSshHostInput = {
    name?: string;
    hostname?: string;
    port?: number;
    username?: string;
    authType?: SshHostAuthType;
    secretEncrypted?: string;
    passphraseEncrypted?: string | null;
    hostFingerprint?: string | null;
};

export function toSshHostMetadata(row: SshHostRow): SshHostMetadata {
    return {
        host_id: row.host_id,
        name: row.name,
        hostname: row.hostname,
        port: row.port,
        username: row.username,
        auth_type: row.auth_type,
        host_fingerprint: row.host_fingerprint,
        hasPassphrase: Boolean(row.passphrase_encrypted),
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

export const sshHostsDb = {
    list(userId: number): SshHostRow[] {
        const db = getConnection();
        return db.prepare(`
            SELECT * FROM ssh_hosts
            WHERE user_id = ?
            ORDER BY name COLLATE NOCASE, host_id
        `).all(userId) as SshHostRow[];
    },

    getById(hostId: string, userId: number): SshHostRow | null {
        const db = getConnection();
        const row = db.prepare(`
            SELECT * FROM ssh_hosts
            WHERE host_id = ? AND user_id = ?
        `).get(hostId, userId) as SshHostRow | undefined;
        return row ?? null;
    },

    create(input: CreateSshHostInput): SshHostRow {
        const db = getConnection();
        const hostId = randomUUID();
        db.prepare(`
            INSERT INTO ssh_hosts (
                host_id, user_id, name, hostname, port, username,
                auth_type, secret_encrypted, passphrase_encrypted
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            hostId,
            input.userId,
            input.name,
            input.hostname,
            input.port,
            input.username,
            input.authType,
            input.secretEncrypted,
            input.passphraseEncrypted,
        );

        const row = sshHostsDb.getById(hostId, input.userId);
        if (!row) {
            throw new Error('SSH host was not saved');
        }
        return row;
    },

    /**
     * Updates only the fields present in `input`, so a rename cannot clear the
     * saved credential and editing metadata cannot rotate it by accident.
     */
    update(hostId: string, userId: number, input: UpdateSshHostInput): SshHostRow | null {
        const current = sshHostsDb.getById(hostId, userId);
        if (!current) {
            return null;
        }

        const db = getConnection();
        db.prepare(`
            UPDATE ssh_hosts
            SET name = ?,
                hostname = ?,
                port = ?,
                username = ?,
                auth_type = ?,
                secret_encrypted = ?,
                passphrase_encrypted = ?,
                host_fingerprint = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE host_id = ? AND user_id = ?
        `).run(
            input.name ?? current.name,
            input.hostname ?? current.hostname,
            input.port ?? current.port,
            input.username ?? current.username,
            input.authType ?? current.auth_type,
            input.secretEncrypted ?? current.secret_encrypted,
            input.passphraseEncrypted !== undefined
                ? input.passphraseEncrypted
                : current.passphrase_encrypted,
            input.hostFingerprint !== undefined
                ? input.hostFingerprint
                : current.host_fingerprint,
            hostId,
            userId,
        );

        return sshHostsDb.getById(hostId, userId);
    },

    /** Records trust-on-first-use without letting a stale connection overwrite a changed key. */
    rememberFingerprint(hostId: string, userId: number, fingerprint: string): void {
        const db = getConnection();
        db.prepare(`
            UPDATE ssh_hosts
            SET host_fingerprint = ?, updated_at = CURRENT_TIMESTAMP
            WHERE host_id = ? AND user_id = ?
              AND (host_fingerprint IS NULL OR host_fingerprint = ?)
        `).run(fingerprint, hostId, userId, fingerprint);
    },

    clearFingerprint(hostId: string, userId: number): boolean {
        const db = getConnection();
        const result = db.prepare(`
            UPDATE ssh_hosts
            SET host_fingerprint = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE host_id = ? AND user_id = ?
        `).run(hostId, userId);
        return result.changes > 0;
    },

    delete(hostId: string, userId: number): boolean {
        const db = getConnection();
        const result = db.prepare(`
            DELETE FROM ssh_hosts
            WHERE host_id = ? AND user_id = ?
        `).run(hostId, userId);
        return result.changes > 0;
    },
};
