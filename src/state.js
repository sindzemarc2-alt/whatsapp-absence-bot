const fs = require("fs");
const path = require("path");

const STATE_PATH = path.join(__dirname, "..", "data", "state.json");

function loadState() {
  try {
    const raw = fs.readFileSync(STATE_PATH, "utf-8");
    return JSON.parse(raw);
  } catch (e) {
    return {
      absenceMode: false,
      absenceMessage: null,
      vipMessage: null,
      ignoreGroups: false,
    };
  }
}

function saveState(state) {
  const dataDir = path.join(__dirname, "..", "data");
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

let state = loadState();

function isAbsent() {
  return !!state.absenceMode;
}

function setAbsent(value) {
  state.absenceMode = value;
  saveState(state);
}

function getCustomAbsenceMessage() {
  return state.absenceMessage || null;
}

function setCustomAbsenceMessage(text) {
  state.absenceMessage = text;
  saveState(state);
}

function getCustomVipMessage() {
  return state.vipMessage || null;
}

function setCustomVipMessage(text) {
  state.vipMessage = text;
  saveState(state);
}

function getIgnoreGroups() {
  return !!state.ignoreGroups;
}

function setIgnoreGroups(value) {
  state.ignoreGroups = value;
  saveState(state);
}

module.exports = { isAbsent, setAbsent, getCustomAbsenceMessage, setCustomAbsenceMessage, getCustomVipMessage, setCustomVipMessage, getIgnoreGroups, setIgnoreGroups };
