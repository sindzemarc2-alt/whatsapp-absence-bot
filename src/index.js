const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, downloadMediaMessage, getContentType } = require("@whiskeysockets/baileys");
const pino = require("pino");
const qrcodeTerminal = require("qrcode-terminal");
const QRCode = require("qrcode");
const express = require("express");
const path = require("path");

const { logMessage, canReply, markReplied, getStats } = require("./db");
const { isAbsent, setAbsent, getCustomAbsenceMessage, setCustomAbsenceMessage, getCustomVipMessage, setCustomVipMessage, getIgnoreGroups, setIgnoreGroups, getVipContacts, addVipContact, removeVipContact, getWelcomeMessage, setWelcomeMessage, resetWelcomeMessage, isWelcomeEnabled, setWelcomeEnabled } = require("./state");

const configPath = path.join(__dirname, "..", "config.json");
const config = require(configPath);

const app = express();
let botStatus = "initializing";
let latestQrDataUrl = null;

app.get("/healthz", (_req, res) => {
  res.json({ status: botStatus, connected: botStatus === "connected" });
});

app.get("/qr", (_req, res) => {
  if (!latestQrDataUrl) {
    res.status(404).send("Aucun QR code disponible pour le moment.");
    return;
  }

  res.type("html").send(`<!doctype html><html><head><meta charset="utf-8" /><title>QR WhatsApp</title><style>body{font-family:Arial,sans-serif;padding:20px;text-align:center}</style></head><body><h2>Scanner le QR code</h2><img src="${latestQrDataUrl}" alt="QR code WhatsApp" /><p>Le bot reste en attente de connexion.</p></body></html>`);
});

app.get("/", (_req, res) => {
  res.type("html").send(`<!doctype html><html><head><meta charset="utf-8" /><title>Bot WhatsApp</title></head><body><h1>Bot WhatsApp en ligne</h1><p>État : ${botStatus}</p><p><a href="/healthz">/healthz</a></p><p><a href="/qr">/qr</a></p></body></html>`);
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`🌐 Serveur web prêt sur le port ${port}`);
});

function isVip(senderId) {
  const vipContacts = { ...config.vipContacts, ...getVipContacts() };
  return Object.prototype.hasOwnProperty.call(vipContacts, senderId);
}

function vipName(senderId) {
  const vipContacts = { ...config.vipContacts, ...getVipContacts() };
  return vipContacts[senderId] || null;
}

function normalizeJid(jid) {
  if (!jid) return null;
  if (jid.includes("@")) return jid;
  return `${jid}@s.whatsapp.net`;
}

function formatTemplate(template, senderName) {
  return template.replace(/\{name\}/gi, senderName || "");
}

function buildAutoReply(vip, senderName) {
  const template = vip ? getCustomVipMessage() || config.vipMessage : getCustomAbsenceMessage() || config.absenceMessage;
  return formatTemplate(template, senderName);
}

// Fonction utilitaire pour extraire la cible (mention ou numéro)
function extractTarget(msg, messageBody) {
  const contextInfo = msg.message.extendedTextMessage?.contextInfo || 
                      msg.message.imageMessage?.contextInfo || 
                      msg.message.videoMessage?.contextInfo;
                      
  const mentionedJids = contextInfo?.mentionedJid || [];
  if (mentionedJids.length > 0) {
    return mentionedJids[0];
  }

  const parts = messageBody.trim().split(" ");
  if (parts.length >= 2) {
    const num = parts[1].replace(/[^0-9]/g, "");
    if (num.length > 5) {
      return `${num}@s.whatsapp.net`;
    }
  }
  return null;
}

function extractTargets(msg, messageBody) {
  const contextInfo = msg.message.extendedTextMessage?.contextInfo || 
                      msg.message.imageMessage?.contextInfo || 
                      msg.message.videoMessage?.contextInfo;
  const mentionedJids = contextInfo?.mentionedJid || [];
  const targets = [...new Set(mentionedJids)];

  const parts = messageBody.trim().split(" ");
  for (let i = 1; i < parts.length; i++) {
    const num = parts[i].replace(/[^0-9]/g, "");
    if (num.length > 5) {
      targets.push(`${num}@s.whatsapp.net`);
    }
  }

  return [...new Set(targets)];
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(__dirname, "..", "data", "session"));
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false,
  });

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      botStatus = "waiting_for_qr";
      console.log("\n📱 Scanne ce QR code avec WhatsApp :\n");
      qrcodeTerminal.generate(qr, { small: true });
      try {
        latestQrDataUrl = await QRCode.toDataURL(qr);
      } catch (err) {
        console.error("Erreur génération QR web :", err);
      }
    }
    if (connection === "close") {
      botStatus = "reconnecting";
      const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log("⚠️ Connexion fermée. Reconnexion...", shouldReconnect);
      if (shouldReconnect) startBot();
    } else if (connection === "open") {
      botStatus = "connected";
      latestQrDataUrl = null;
      console.log("✅ Bot connecté et prêt avec Baileys !");
    }
  });

  sock.ev.on("group-participants.update", async (update) => {
    if (!isWelcomeEnabled()) return;
    const message = getWelcomeMessage() || "Bienvenue {name} dans le groupe !";
    if (!update?.participants?.length) return;

    for (const participant of update.participants) {
      const memberName = participant.split("@")[0];
      const welcomeText = formatTemplate(message, memberName);
      try {
        await sock.sendMessage(update.id, { text: welcomeText });
      } catch (err) {
        console.error("Erreur envoi bienvenue groupe :", err);
      }
    }
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;

    for (const msg of messages) {
      if (!msg.message) continue;

      const remoteJid = msg.key.remoteJid;
      const isGroup = remoteJid.endsWith("@g.us");
      const fromMe = msg.key.fromMe;
      
      const messageBody = msg.message.conversation || 
                          msg.message.extendedTextMessage?.text || 
                          "";
      const bodyClean = messageBody.trim().toLowerCase();

      // --- COMMANDES PERSONNELLES (envoyées par vous-même) ---
      if (fromMe) {
        if (bodyClean === "/absent on") {
          setAbsent(true);
          await sock.sendMessage(remoteJid, { text: "🔴 Mode absence ACTIVÉ." });
          continue;
        }
        if (bodyClean === "/absent off") {
          setAbsent(false);
          await sock.sendMessage(remoteJid, { text: "🟢 Mode absence DÉSACTIVÉ." });
          continue;
        }
        if (bodyClean === "/absent status") {
          const s = getStats();
          const topList = s.topSenders.map((t) => `  - ${t.sender_name || t.sender_number} : ${t.n} msg(s)`).join("\n");
          await sock.sendMessage(remoteJid, {
            text: `📊 Statut\nAbsence : ${isAbsent() ? "ON" : "OFF"}\nReçus : ${s.total}\nVIP : ${s.vip}\nRéponses : ${s.replied}\n\nTop :\n${topList || "aucun"}`,
          });
          continue;
        }

        // --- Commande /kick ---
        if (bodyClean.startsWith("/kick")) {
          if (!isGroup) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Cette commande doit être exécutée dans un groupe." });
            continue;
          }

          try {
            const targetJid = extractTarget(msg, messageBody);
            if (!targetJid) {
              await sock.sendMessage(remoteJid, { text: "⚠️ Utilisation : `/kick @Nom` ou `/kick 2376XXXXXXXX`" });
              continue;
            }

            await sock.groupParticipantsUpdate(remoteJid, [targetJid], "remove");
            await sock.sendMessage(remoteJid, { text: `✅ Membre retiré avec succès.` });
          } catch (err) {
            console.error("Erreur /kick :", err);
            await sock.sendMessage(remoteJid, { text: `❌ Erreur : assurez-vous que vous êtes admin et que le bot l'est aussi.` });
          }
          continue;
        }

        // --- Commande /add ---
        if (bodyClean.startsWith("/add")) {
          if (!isGroup) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Cette commande doit être exécutée dans un groupe." });
            continue;
          }

          try {
            const targetJid = extractTarget(msg, messageBody);
            if (!targetJid) {
              await sock.sendMessage(remoteJid, { text: "⚠️ Utilisation : `/add @Nom` ou `/add 2376XXXXXXXX`" });
              continue;
            }

            await sock.groupParticipantsUpdate(remoteJid, [targetJid], "add");
            await sock.sendMessage(remoteJid, { text: `✅ Membre ajouté avec succès.` });
          } catch (err) {
            console.error("Erreur /add :", err);
            await sock.sendMessage(remoteJid, { text: `❌ Erreur lors de l'ajout.` });
          }
          continue;
        }

        // --- Commande /removeall /kickall ---
        if (bodyClean.startsWith("/removeall") || bodyClean.startsWith("/kickall")) {
          if (!isGroup) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Cette commande doit être exécutée dans un groupe." });
            continue;
          }

          try {
            const targets = extractTargets(msg, messageBody);
            if (targets.length === 0) {
              await sock.sendMessage(remoteJid, { text: "⚠️ Réponds ou mentionne plusieurs personnes, ou envoie leurs numéros après la commande." });
              continue;
            }

            await sock.groupParticipantsUpdate(remoteJid, targets, "remove");
            const removedList = targets.map((jid) => `• ${jid.split("@")[0]}`).join("\n");
            await sock.sendMessage(remoteJid, { text: `✅ Membres retirés :\n${removedList}` });
          } catch (err) {
            console.error("Erreur /removeall :", err);
            await sock.sendMessage(remoteJid, { text: `❌ Impossible de supprimer ces membres. Vérifie que tu es admin et que le bot peut les retirer.` });
          }
          continue;
        }

        // --- Commande /promote ---
        if (bodyClean.startsWith("/promote")) {
          if (!isGroup) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Cette commande doit être exécutée dans un groupe." });
            continue;
          }

          try {
            const targetJid = extractTarget(msg, messageBody);
            if (!targetJid) {
              await sock.sendMessage(remoteJid, { text: "⚠️ Utilisation : `/promote @Nom` ou `/promote 2376XXXXXXXX`" });
              continue;
            }

            await sock.groupParticipantsUpdate(remoteJid, [targetJid], "promote");
            await sock.sendMessage(remoteJid, { text: `✅ Membre promu administrateur avec succès.` });
          } catch (err) {
            console.error("Erreur /promote :", err);
            await sock.sendMessage(remoteJid, { text: `❌ Erreur : le bot doit être admin pour promouvoir.` });
          }
          continue;
        }

        // --- Commande /demote ---
        if (bodyClean.startsWith("/demote")) {
          if (!isGroup) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Cette commande doit être exécutée dans un groupe." });
            continue;
          }

          try {
            const targetJid = extractTarget(msg, messageBody);
            if (!targetJid) {
              await sock.sendMessage(remoteJid, { text: "⚠️ Utilisation : `/demote @Nom` ou `/demote 2376XXXXXXXX`" });
              continue;
            }

            await sock.groupParticipantsUpdate(remoteJid, [targetJid], "demote");
            await sock.sendMessage(remoteJid, { text: `✅ Statut d'administrateur retiré avec succès.` });
          } catch (err) {
            console.error("Erreur /demote :", err);
            await sock.sendMessage(remoteJid, { text: `❌ Erreur lors de la rétrogradation. Vérifiez que vous êtes admin du groupe et que le bot a les droits.` });
          }
          continue;
        }

        // --- Commande /removeadmin ---
        if (bodyClean.startsWith("/removeadmin")) {
          if (!isGroup) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Cette commande doit être exécutée dans un groupe." });
            continue;
          }

          try {
            const targetJid = extractTarget(msg, messageBody);
            if (!targetJid) {
              await sock.sendMessage(remoteJid, { text: "⚠️ Utilisation : `/removeadmin @Nom` ou `/removeadmin 2376XXXXXXXX`" });
              continue;
            }

            await sock.groupParticipantsUpdate(remoteJid, [targetJid], "demote");
            await sock.sendMessage(remoteJid, { text: `✅ Les droits d'administrateur ont été retirés.` });
          } catch (err) {
            console.error("Erreur /removeadmin :", err);
            await sock.sendMessage(remoteJid, { text: `❌ Impossible de retirer les droits. Assurez-vous d'être administrateur du groupe.` });
          }
          continue;
        }

        // --- Commande /tagall ---
        if (bodyClean.startsWith("/tagall")) {
          if (!isGroup) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Cette commande doit être exécutée dans un groupe." });
            continue;
          }

          try {
            const metadata = await sock.groupMetadata(remoteJid);
            const participants = metadata.participants;
            
            const customText = messageBody.slice(7).trim();
            let text = customText ? `📢 *Annonce :* ${customText}\n\n` : `📢 *Mention générale :*\n\n`;

            const mentions = [];
            for (const p of participants) {
              text += `@${p.id.split("@")[0]}\n`;
              mentions.push(p.id);
            }

            await sock.sendMessage(remoteJid, { text: text, mentions: mentions });
          } catch (err) {
            console.error("Erreur /tagall :", err);
            await sock.sendMessage(remoteJid, { text: `❌ Erreur lors du tag général.` });
          }
          continue;
        }

        // --- Commande /info ---
        if (bodyClean === "/info") {
          if (isGroup) {
            try {
              const metadata = await sock.groupMetadata(remoteJid);
              const admins = metadata.participants.filter(p => p.admin).length;
              const members = metadata.participants.length;
              const creationDate = new Date(metadata.creation * 1000).toLocaleDateString("fr-FR");

              const infoText = `📊 *Informations du groupe*\n\n` +
                               `📌 *Nom :* ${metadata.subject}\n` +
                               `👑 *Créateur :* @${metadata.owner ? metadata.owner.split("@")[0] : "Inconnu"}\n` +
                               `📅 *Créé le :* ${creationDate}\n` +
                               `👥 *Membres totaux :* ${members}\n` +
                               `🛡️ *Administrateurs :* ${admins}`;

              const ownerJid = metadata.owner ? [metadata.owner] : [];
              await sock.sendMessage(remoteJid, { text: infoText, mentions: ownerJid });
            } catch (err) {
              console.error("Erreur /info groupe :", err);
              await sock.sendMessage(remoteJid, { text: `❌ Erreur lors de la récupération des infos du groupe.` });
            }
          } else {
            try {
              const [result] = await sock.onWhatsApp(remoteJid);
              const isOnWhatsApp = result?.exists;
              const profilePicture = await sock.profilePictureUrl(remoteJid, "preview").catch(() => undefined);
              const displayName = msg.pushName || "Inconnu";
              const infoText = `📌 *Informations du chat privé*\n\n` +
                               `👤 *Numéro :* ${remoteJid.split("@")[0]}\n` +
                               `🧑‍💼 *Nom WhatsApp :* ${displayName}\n` +
                               `📱 *Sur WhatsApp :* ${isOnWhatsApp ? "Oui" : "Non"}\n` +
                               `🖼️ *Photo :* ${profilePicture || "Indisponible"}`;
              await sock.sendMessage(remoteJid, { text: infoText });
            } catch (err) {
              console.error("Erreur /info privé :", err);
              await sock.sendMessage(remoteJid, { text: `❌ Impossible de récupérer les informations du contact.` });
            }
          }
          continue;
        }

        // --- Commande /setabsent ---
        if (bodyClean.startsWith("/setabsent ")) {
          const newMessage = messageBody.slice(11).trim();
          if (!newMessage) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Utilisation : /setabsent Votre message d'absence ici." });
            continue;
          }

          setCustomAbsenceMessage(newMessage);
          await sock.sendMessage(remoteJid, { text: "✅ Message d'absence personnalisé enregistré." });
          continue;
        }

        // --- Commande /setvip ---
        if (bodyClean.startsWith("/setvip ")) {
          const newMessage = messageBody.slice(8).trim();
          if (!newMessage) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Utilisation : /setvip Votre message VIP ici." });
            continue;
          }

          setCustomVipMessage(newMessage);
          await sock.sendMessage(remoteJid, { text: "✅ Message VIP personnalisé enregistré." });
          continue;
        }

        // --- Commande /ignoregroups ---
        if (bodyClean === "/ignoregroups on") {
          setIgnoreGroups(true);
          await sock.sendMessage(remoteJid, { text: "✅ Le bot ignore désormais les messages de groupe." });
          continue;
        }

        if (bodyClean === "/ignoregroups off") {
          setIgnoreGroups(false);
          await sock.sendMessage(remoteJid, { text: "✅ Le bot prend désormais en compte les messages de groupe." });
          continue;
        }

        // --- Commande /statusmsg ---
        if (bodyClean === "/statusmsg") {
          const currentAbsence = getCustomAbsenceMessage() || config.absenceMessage;
          const currentVip = getCustomVipMessage() || config.vipMessage;
          await sock.sendMessage(remoteJid, {
            text: `📌 Messages actifs :\n\nAbsence : ${currentAbsence}\n\nVIP : ${currentVip}`
          });
          continue;
        }

        if (bodyClean === "/help") {
          const vipContacts = { ...config.vipContacts, ...getVipContacts() };
          const vipList = Object.entries(vipContacts)
            .map(([jid, name]) => `  - ${name} (${jid.split("@")[0]})`)
            .join("\n") || "Aucun VIP défini.";

          await sock.sendMessage(remoteJid, {
            text:
`📘 Commandes disponibles :

/absent on
/absent off
/absent status
/setabsent <message>
/setvip <message>
/resetabsent
/resetvip
/statusmsg
/ignoregroups on
/ignoregroups off
/help
/delete
/supprimer

Commandes groupe : /kick /add /promote /demote /removeadmin /tagall /info /mute /unmute

Commandes VIP : /addvip <num> <nom>, /removevip <num>, /listvip
Commandes groupe automatique : /welcome on, /welcome off, /setwelcome <message>

VIP actuels :\n${vipList}`
          });
          continue;
        }

        if (bodyClean === "/resetabsent") {
          setCustomAbsenceMessage(null);
          await sock.sendMessage(remoteJid, { text: "✅ Message d'absence réinitialisé à la valeur par défaut." });
          continue;
        }

        if (bodyClean === "/resetvip") {
          setCustomVipMessage(null);
          await sock.sendMessage(remoteJid, { text: "✅ Message VIP réinitialisé à la valeur par défaut." });
          continue;
        }

        // --- Commande /addvip ---
        if (bodyClean.startsWith("/addvip ")) {
          const args = messageBody.slice(8).trim().split(" ");
          const num = args.shift();
          const name = args.join(" ") || num;
          const jid = normalizeJid(num);
          if (!num) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Utilisation : /addvip 2376XXXXXX Nom" });
            continue;
          }
          addVipContact(jid, name);
          await sock.sendMessage(remoteJid, { text: `✅ VIP ajouté : ${name} (${jid.split("@")[0]})` });
          continue;
        }

        // --- Commande /removevip ---
        if (bodyClean.startsWith("/removevip ")) {
          const num = messageBody.slice(10).trim();
          const jid = normalizeJid(num);
          if (!num) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Utilisation : /removevip 2376XXXXXX" });
            continue;
          }
          removeVipContact(jid);
          await sock.sendMessage(remoteJid, { text: `✅ VIP supprimé : ${jid.split("@")[0]}` });
          continue;
        }

        // --- Commande /listvip ---
        if (bodyClean === "/listvip") {
          const vipContacts = { ...config.vipContacts, ...getVipContacts() };
          const vipList = Object.entries(vipContacts)
            .map(([jid, name]) => `• ${name} (${jid.split("@")[0]})`)
            .join("\n") || "Aucun VIP défini.";
          await sock.sendMessage(remoteJid, { text: `📌 VIP actuels :\n${vipList}` });
          continue;
        }

        // --- Commande /welcome on ---
        if (bodyClean === "/welcome on") {
          setWelcomeEnabled(true);
          await sock.sendMessage(remoteJid, { text: "✅ Bienvenue automatique activée pour les nouveaux membres de groupe." });
          continue;
        }

        if (bodyClean === "/welcome off") {
          setWelcomeEnabled(false);
          await sock.sendMessage(remoteJid, { text: "✅ Bienvenue automatique désactivée." });
          continue;
        }

        // --- Commande /setwelcome ---
        if (bodyClean.startsWith("/setwelcome ")) {
          const welcomeText = messageBody.slice(12).trim();
          if (!welcomeText) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Utilisation : /setwelcome Bienvenue {name} !" });
            continue;
          }
          setWelcomeMessage(welcomeText);
          await sock.sendMessage(remoteJid, { text: "✅ Message de bienvenue enregistré." });
          continue;
        }

        if (bodyClean === "/resetabsent") {
          setCustomAbsenceMessage(null);
          await sock.sendMessage(remoteJid, { text: "✅ Message d'absence réinitialisé à la valeur par défaut." });
          continue;
        }

        if (bodyClean === "/resetvip") {
          setCustomVipMessage(null);
          await sock.sendMessage(remoteJid, { text: "✅ Message VIP réinitialisé à la valeur par défaut." });
          continue;
        }

        // --- Commande /mute ---
        if (bodyClean === "/mute") {
          if (!isGroup) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Cette commande doit être exécutée dans un groupe." });
            continue;
          }

          try {
            await sock.groupSettingUpdate(remoteJid, "announcement");
            await sock.sendMessage(remoteJid, { text: "🔒 Groupe fermé : seuls les administrateurs peuvent envoyer des messages." });
          } catch (err) {
            console.error("Erreur /mute :", err);
            await sock.sendMessage(remoteJid, { text: `❌ Erreur : assurez-vous que le bot est administrateur du groupe.` });
          }
          continue;
        }

        // --- Commande /unmute ---
        if (bodyClean === "/unmute") {
          if (!isGroup) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Cette commande doit être exécutée dans un groupe." });
            continue;
          }

          try {
            await sock.groupSettingUpdate(remoteJid, "not_announcement");
            await sock.sendMessage(remoteJid, { text: "🔓 Groupe ouvert : tout le monde peut envoyer des messages." });
          } catch (err) {
            console.error("Erreur /unmute :", err);
            await sock.sendMessage(remoteJid, { text: `❌ Erreur : assurez-vous que le bot est administrateur du groupe.` });
          }
          continue;
        }

        // --- Commande /delete ---
        if (bodyClean === "/delete" || bodyClean === "/supprimer") {
          const quoted = msg.message.extendedTextMessage?.contextInfo;
          const quotedMessageKey = quoted?.stanzaId
            ? {
                remoteJid,
                id: quoted.stanzaId,
                participant: quoted.participant || remoteJid,
              }
            : null;

          if (!quotedMessageKey) {
            await sock.sendMessage(remoteJid, { text: "⚠️ Réponds au message que tu veux supprimer avec /delete ou /supprimer." });
            continue;
          }

          try {
            await sock.sendMessage(remoteJid, { delete: quotedMessageKey });
            await sock.sendMessage(remoteJid, { text: "✅ Message supprimé." });
          } catch (err) {
            console.error("Erreur /delete :", err);
            await sock.sendMessage(remoteJid, { text: "❌ Impossible de supprimer le message. Vérifie que tu as les droits nécessaires." });
          }
          continue;
        }
      }

      // --- CAPTURE UNIVERSELLE DES VUES UNIQUES (PHOTOS & VIDÉOS) ---
      try {
        const messageType = getContentType(msg.message);
        let actualMessage = msg.message;
        
        if (messageType === 'viewOnceMessage' || messageType === 'viewOnceMessageV2' || messageType === 'viewOnceMessageV2Extension') {
          actualMessage = msg.message[messageType]?.message;
        }

        const innerType = actualMessage ? getContentType(actualMessage) : null;

        if (innerType === 'imageMessage' || innerType === 'videoMessage') {
          const mediaType = innerType === 'imageMessage' ? 'image' : 'video';
          const buffer = await downloadMediaMessage(
            { message: actualMessage },
            'buffer',
            {},
            { logger: sock.logger, reuploadRequest: sock.updateMediaMessage }
          );

          const caption = actualMessage[innerType]?.caption || "👁️ Média en vue unique intercepté !";

          if (config.myNumber) {
            await sock.sendMessage(config.myNumber, {
              [mediaType]: buffer,
              caption: `👁️ *Vue Unique (${mediaType.toUpperCase()}) détectée*\n📍 Provenance : ${remoteJid}\n💬 Légende : ${caption}`
            });
            console.log(`✅ ${mediaType === 'image' ? 'Photo' : 'Vidéo'} en vue unique récupérée et transférée en privé !`);
          }
        }
      } catch (err) {
        // Ignore les messages normaux
      }

      // --- GESTION DES MESSAGES ENTRANTS (Mode Absence) ---
      if (fromMe || remoteJid === "status@broadcast") continue;

      const ignoreGroups = getIgnoreGroups();
      if (isGroup) {
        const mentions = msg.message.extendedTextMessage?.contextInfo?.mentionedJid || [];
        const botNumber = sock.user.id.split(":")[0] + "@s.whatsapp.net";
        const isTagged = mentions.includes(botNumber);
        if (ignoreGroups && !isTagged) continue;
      }

      const vip = isVip(remoteJid);
      let senderName = vipName(remoteJid) || remoteJid.split("@")[0];

      let autoReplied = false;
      if (isAbsent()) {
        if (canReply(remoteJid, config.cooldownMinutes)) {
          const replyText = buildAutoReply(vip, senderName);
          await sock.sendMessage(remoteJid, { text: replyText });
          markReplied(remoteJid);
          autoReplied = true;

          if (vip) {
            await sock.sendMessage(normalizeJid(config.myNumber), {
              text: `🔔 VIP : *${senderName}* vous a identifié dans un groupe :\n"${messageBody}"`,
            });
          }
        }
      }

      logMessage({
        senderNumber: remoteJid,
        senderName,
        isVip: vip,
        body: messageBody,
        autoReplied,
      });
    }
  });
}

startBot();