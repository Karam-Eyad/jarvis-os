import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import loudness from "loudness";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, "..");
const readConfig = (name) => {
  const file = path.join(ROOT, "config", name);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
};
// apps.json is shared; apps.local.json (git-ignored) holds your own apps and project folders
const shared = readConfig("apps.json");
const local = readConfig("apps.local.json");
const config = {
  apps: { ...shared.apps, ...local.apps },
  projects: { ...shared.projects, ...local.projects },
};
const DESKTOP = path.join(os.homedir(), "Desktop");
const UNDO_LOG = path.join(ROOT, "undo-log.json");

const FOLDERS = {
  "Images": [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".heic"],
  "Videos": [".mp4", ".mov", ".mkv", ".avi", ".webm"],
  "Documents": [".pdf", ".docx", ".doc", ".xlsx", ".pptx", ".txt", ".md", ".csv"],
  "Archives": [".zip", ".rar", ".7z"],
  "Installers": [".exe", ".msi"],
};

// The plan Jarvis showed the user last; only this exact plan can be executed.
let pendingPlan = null;

export const toolDefinitions = [
  {
    name: "open_app",
    description:
      "Open one of the user's allowed apps, or open one of their project folders in VS Code. Only names in the enum exist.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", enum: [...Object.keys(config.apps), ...Object.keys(config.projects)] },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "organize_desktop",
    description:
      "Sort loose files on the Desktop into folders by type. Call with confirm=false first: it returns the plan and changes nothing. " +
      "Read the plan to the user and only call with confirm=true after they clearly say yes in their next message.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { confirm: { type: "boolean" } },
      required: ["confirm"],
      additionalProperties: false,
    },
  },
  {
    name: "set_volume",
    description: "Set the system volume, 0 to 100 percent.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { percent: { type: "integer" } },
      required: ["percent"],
      additionalProperties: false,
    },
  },
];

export async function runTool(name, input) {
  switch (name) {
    case "open_app":
      return openApp(input.name);
    case "organize_desktop":
      return input.confirm ? executeDesktopPlan() : planDesktop();
    case "set_volume":
      return setVolume(input.percent);
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

function openApp(name) {
  if (config.projects[name]) {
    spawn("cmd", ["/c", "code", config.projects[name]], { detached: true, stdio: "ignore" }).unref();
    return `opened project ${name} in VS Code`;
  }
  if (config.apps[name]) {
    spawn("cmd", ["/c", "start", "", config.apps[name]], { detached: true, stdio: "ignore" }).unref();
    return `opened ${name}`;
  }
  throw new Error(`${name} is not in config/apps.json`);
}

function folderFor(ext) {
  for (const [folder, exts] of Object.entries(FOLDERS)) if (exts.includes(ext)) return folder;
  return null;
}

function planDesktop() {
  const moves = [];
  for (const entry of fs.readdirSync(DESKTOP, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (ext === ".lnk" || ext === ".ini") continue; // leave shortcuts alone
    const folder = folderFor(ext);
    if (folder) moves.push({ file: entry.name, folder });
  }
  pendingPlan = moves;
  if (moves.length === 0) return "Desktop is already tidy, nothing to move.";
  const counts = {};
  for (const m of moves) counts[m.folder] = (counts[m.folder] || 0) + 1;
  return `Plan (nothing moved yet): ${moves.length} files -> ` + JSON.stringify(counts);
}

function executeDesktopPlan() {
  if (!pendingPlan || pendingPlan.length === 0) {
    return "No approved plan. Call organize_desktop with confirm=false first and ask the user.";
  }
  const done = [];
  for (const { file, folder } of pendingPlan) {
    const from = path.join(DESKTOP, file);
    const dir = path.join(DESKTOP, folder);
    const to = path.join(dir, file);
    if (!fs.existsSync(from) || fs.existsSync(to)) continue; // never overwrite
    fs.mkdirSync(dir, { recursive: true });
    fs.renameSync(from, to);
    done.push({ from, to });
  }
  fs.writeFileSync(UNDO_LOG, JSON.stringify(done, null, 2));
  pendingPlan = null;
  return `Moved ${done.length} files. Undo list saved in undo-log.json.`;
}

async function setVolume(percent) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  await loudness.setVolume(value);
  return `volume set to ${value}%`;
}
