const path = require("path");
const Database = require("better-sqlite3");

const DB_PATH = path.join(__dirname, "..", "data", "absence.db");

// S'assurer que le dossier data/ existe
const fs = require("fs");
const dataDir = path.join(__dirname, "..", "data");
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const db = new Database(DB_PATH);

// Création des tables si elles n'existent pas
db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_number TEXT NOT NULL,
    sender_name TEXT,
    is_vip INTEGER NOT NULL DEFAULT 0,
    body TEXT,
    received_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    auto_replied INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS reply_cooldown (
    sender_number TEXT PRIMARY KEY,
    last_reply_at TEXT NOT NULL
  );
`);

/**
 * Enregistre un message reçu dans la base.
 */
function logMessage({ senderNumber, senderName, isVip, body, autoReplied }) {
  const stmt = db.prepare(`
    INSERT INTO messages (sender_number, sender_name, is_vip, body, auto_replied)
    VALUES (?, ?, ?, ?, ?)
  `);
  stmt.run(senderNumber, senderName || null, isVip ? 1 : 0, body || "", autoReplied ? 1 : 0);
}

/**
 * Vérifie si on a déjà répondu à ce numéro récemment (anti-spam de réponse auto).
 * Retourne true si on peut répondre (cooldown écoulé ou premier message).
 */
function canReply(senderNumber, cooldownMinutes) {
  const row = db
    .prepare(`SELECT last_reply_at FROM reply_cooldown WHERE sender_number = ?`)
    .get(senderNumber);

  if (!row) return true;

  const lastReply = new Date(row.last_reply_at.replace(" ", "T"));
  const diffMinutes = (Date.now() - lastReply.getTime()) / 60000;
  return diffMinutes >= cooldownMinutes;
}

/**
 * Marque qu'on vient de répondre à ce numéro (met à jour le cooldown).
 */
function markReplied(senderNumber) {
  const stmt = db.prepare(`
    INSERT INTO reply_cooldown (sender_number, last_reply_at)
    VALUES (?, datetime('now', 'localtime'))
    ON CONFLICT(sender_number) DO UPDATE SET last_reply_at = excluded.last_reply_at
  `);
  stmt.run(senderNumber);
}

/**
 * Récupère les statistiques (utile pour ton rapport de TP).
 */
function getStats() {
  const total = db.prepare(`SELECT COUNT(*) AS n FROM messages`).get().n;
  const vip = db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE is_vip = 1`).get().n;
  const replied = db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE auto_replied = 1`).get().n;
  const topSenders = db
    .prepare(
      `SELECT sender_number, sender_name, COUNT(*) AS n
       FROM messages GROUP BY sender_number ORDER BY n DESC LIMIT 5`
    )
    .all();
  return { total, vip, replied, topSenders };
}

module.exports = { logMessage, canReply, markReplied, getStats };
