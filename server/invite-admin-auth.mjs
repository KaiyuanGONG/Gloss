import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { DatabaseSync } from "node:sqlite";

const digest = value => createHash("sha256").update(value).digest("hex");
const LOGIN_MS = 10 * 60_000;
export const ADMIN_SESSION_MS = 30 * 24 * 60 * 60_000;

export function clientAddress(req) {
  const peer = req.socket.remoteAddress;
  // Only the operator's loopback reverse proxy supplies a trusted final hop.
  const forwarded = req.get("X-Forwarded-For")?.split(",").at(-1)?.trim();
  const address = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer) && isIP(forwarded || "") ? forwarded : peer;
  if (isIP(address) === 6) return new URL("http://[" + address.split("%", 1)[0] + "]").hostname;
  return address || "unknown";
}

// Only the SSH operator CLI can mint a login code. The public gateway can
// exchange an unspent code or validate an existing browser session.
export function openAdminAuth(file, { now = Date.now } = {}) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS invite_admin_logins(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invite_admin_sessions(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
  `);
  const newLogin = db.prepare("INSERT INTO invite_admin_logins VALUES (?,?)");
  const spend = db.prepare("DELETE FROM invite_admin_logins WHERE hash=? AND expires>?");
  const newSession = db.prepare("INSERT INTO invite_admin_sessions VALUES (?,?)");
  const active = db.prepare("SELECT 1 FROM invite_admin_sessions WHERE hash=? AND expires>?");
  const remove = db.prepare("DELETE FROM invite_admin_sessions WHERE hash=?");
  const clearLogin = db.prepare("DELETE FROM invite_admin_logins WHERE expires<=?");
  const clearSession = db.prepare("DELETE FROM invite_admin_sessions WHERE expires<=?");
  return {
    issueLogin() {
      const at = now();
      clearLogin.run(at); clearSession.run(at);
      const code = "gla_" + randomBytes(32).toString("hex");
      newLogin.run(digest(code), at + LOGIN_MS);
      return { code, expiresAt: new Date(at + LOGIN_MS).toISOString() };
    },
    login(code) {
      if (typeof code !== "string" || !/^gla_[a-f0-9]{64}$/.test(code)) return null;
      const at = now();
      db.exec("BEGIN IMMEDIATE");
      try {
        let token = null;
        if (spend.run(digest(code), at).changes === 1) {
          token = "glas_" + randomBytes(32).toString("hex");
          newSession.run(digest(token), at + ADMIN_SESSION_MS);
        }
        db.exec("COMMIT");
        return token;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    authorized(token) {
      return typeof token === "string" && /^glas_[a-f0-9]{64}$/.test(token) && Boolean(active.get(digest(token), now()));
    },
    logout(token) { if (typeof token === "string") remove.run(digest(token)); },
    close() { db.close(); },
  };
}
