# Bot WhatsApp de gestion d'absence (TP ICT4D)

Bot Node.js qui se connecte à ton compte WhatsApp personnel (via QR code) et répond
automatiquement à tes messages entrants quand tu es absent, avec un traitement
différencié pour tes contacts VIP.

## Fonctionnalités

- **Mode absence** activable/désactivable en t'envoyant un message à toi-même :
  - `/absent on` → active le mode absence
  - `/absent off` → désactive le mode absence
  - `/absent status` → affiche les statistiques (nombre de messages, VIP, etc.)
- **Réponse automatique** différente selon l'expéditeur :
  - Contact normal → message d'absence standard
  - Contact VIP (configuré dans `config.json`) → message prioritaire + **notification**
    envoyée dans ton propre chat pour t'alerter immédiatement
- **Anti-spam** : un même contact ne reçoit pas une réponse auto en boucle
  (cooldown configurable, 30 min par défaut)
- **Historique** de tous les messages reçus dans une base SQLite (`data/absence.db`),
  pour appuyer ton rapport de TP avec des vraies statistiques

## Architecture

```
whatsapp-absence-bot/
├── config.json        # ton numéro, messages, liste des contacts VIP
├── package.json
├── src/
│   ├── index.js        # logique principale du bot (connexion, événements)
│   ├── db.js            # journalisation SQLite + anti-spam
│   └── state.js        # persistance du mode absence (on/off) entre redémarrages
└── data/               # créé automatiquement (session WhatsApp + base SQLite)
```

## Installation (PowerShell / CMD, Windows)

```powershell
cd whatsapp-absence-bot
npm install
```

> Note : `whatsapp-web.js` télécharge Chromium via Puppeteer au premier `npm install`.
> Si tu as des soucis de proxy/réseau à l'université, essaie depuis ton réseau perso
> ou en hotspot téléphone (comme pour tes autres projets).

## Configuration

Édite `config.json` avant de lancer le bot :

```json
{
  "myNumber": "237XXXXXXXXX@c.us",
  "vipContacts": {
    "237XXXXXXXXX@c.us": "Nom du contact"
  }
}
```

Le format d'un numéro WhatsApp est toujours : `<indicatif+numéro>@c.us` (sans le `+`).
Exemple pour le Cameroun : `237677777777@c.us`.

## Lancement

```powershell
npm start
```

Un QR code s'affiche dans le terminal : scanne-le depuis ton téléphone
(WhatsApp → Paramètres → Appareils liés → Lier un appareil).

Une fois connecté, envoie-toi (dans "Vous"/note à toi-même) :

```
/absent on
```

Le bot est maintenant actif. Teste en demandant à un ami de t'écrire, ou en faisant
un compte WhatsApp secondaire, et vérifie que :
1. Le message reçoit une réponse automatique
2. Si l'expéditeur est dans `vipContacts`, tu reçois en plus une notification
3. `/absent status` affiche bien les statistiques mises à jour

## Idées pour aller plus loin (bonus TP)

- Ajouter des plages horaires automatiques (absence programmée le soir/weekend)
- Exporter les stats en PDF ou Excel pour le rapport
- Ajouter une interface web (Express + petite page HTML) pour gérer `config.json`
  sans éditer le fichier à la main
- Détecter des mots-clés urgents dans le message ("urgent", "SOS") pour déclencher
  une notification même si l'expéditeur n'est pas VIP

## Sécurité / bonnes pratiques

- `data/` contient ta session WhatsApp active : ne la partage jamais et ne la commit
  pas sur GitHub (déjà exclu via `.gitignore`)
- Ce bot utilise WhatsApp Web de façon non-officielle (comme WhatsApp Desktop) ;
  évite les envois massifs pour ne pas risquer un bannissement du numéro
