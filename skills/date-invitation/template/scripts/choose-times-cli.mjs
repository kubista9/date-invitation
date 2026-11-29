#!/usr/bin/env node
// Interactive terminal calendar and date-option form. It writes a config-ready JSON handoff locally.
import { createInterface } from "node:readline/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

const args = process.argv.slice(2);
const outputAt = args.indexOf("--output");
const output = outputAt >= 0 ? args[outputAt + 1] : "date-choices.json";

if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: node scripts/choose-times-cli.mjs [--output date-choices.json]");
  console.log("Use arrows or h/j/k/l to move, Space to select days, Enter to continue.");
  process.exit(0);
}

if (outputAt >= 0 && !output) {
  console.error("Missing a path after --output.");
  process.exit(1);
}

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error("This calendar needs an interactive terminal. Run it directly in your terminal, not through a background command runner.");
  process.exit(1);
}

const pad = (n) => String(n).padStart(2, "0");
const ymd = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const fromYmd = (value) => new Date(`${value}T12:00:00`);
const addDays = (date, amount) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount);
const monthName = (date) => new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(date);
const clear = () => process.stdout.write("\x1b[2J\x1b[H");
const today = ymd(new Date());
const PERIODS = ["morning", "noon", "afternoon", "evening", "night"];
const HOUR_RE = /^([01]?\d|2[0-3])(?::00)?$/;

// "1"–"5" or a word = part of day, "6" = ask for the hour, "19" / "19:00" / "07" = that whole hour. null = not understood.
function parseWhen(text) {
  const t = text.trim().toLowerCase();
  if (/^[1-5]$/.test(t)) return { period: PERIODS[t - 1] };
  if (t === "6") return { askHour: true };
  if (PERIODS.includes(t)) return { period: t };
  const m = HOUR_RE.exec(t);
  return m ? { hour: Number(m[1]) } : null;
}

function monthGrid(view) {
  const first = new Date(view.getFullYear(), view.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  return Array.from({ length: 42 }, (_, index) => addDays(start, index));
}

function drawCalendar(cursor, selected) {
  clear();
  console.log(`Choose dates — ${monthName(cursor)}`);
  console.log("Arrows or h/j/k/l: move · Space: select · n/p: month · Enter: continue · q: quit\n");
  console.log(" Sun  Mon  Tue  Wed  Thu  Fri  Sat");
  for (let row = 0; row < 6; row++) {
    const cells = monthGrid(cursor).slice(row * 7, row * 7 + 7).map((date) => {
      const outside = date.getMonth() !== cursor.getMonth() || ymd(date) < today; // past days can't be picked
      const active = ymd(date) === ymd(cursor);
      const picked = selected.has(ymd(date));
      const value = `${picked ? "*" : " "}${pad(date.getDate())}`;
      const dim = outside ? "\x1b[2m" : "";
      const inverse = active ? "\x1b[7m" : "";
      return `${dim}${inverse}${value}\x1b[0m`;
    });
    console.log(cells.join("  "));
  }
  console.log(`\nSelected: ${selected.size || "none"}${ymd(cursor) < today ? "  (days before today can't be picked)" : ""}`);
}

function chooseDays() {
  return new Promise((resolveChoice, rejectChoice) => {
    const selected = new Set();
    let cursor = new Date();
    cursor.setHours(12, 0, 0, 0);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdout.write("\x1b[?25l");

    const finish = (error) => {
      process.stdin.off("data", onKey);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write("\x1b[?25h\n");
      error ? rejectChoice(error) : resolveChoice([...selected].sort());
    };

    const onKey = (data) => {
      const key = data.toString("utf8"); // raw mode delivers each key, arrows included, as one chunk; unknown keys are ignored
      if (key === "\u0003" || key.toLowerCase() === "q") return finish(new Error("Date selection cancelled."));
      if (key === "\r" || key === "\n") return selected.size ? finish() : drawCalendar(cursor, selected);
      if (key === " ") {
        const keyDate = ymd(cursor);
        if (keyDate >= today) selected.has(keyDate) ? selected.delete(keyDate) : selected.add(keyDate);
      } else if (key === "\x1b[A" || key === "k") cursor = addDays(cursor, -7);
      else if (key === "\x1b[B" || key === "j") cursor = addDays(cursor, 7);
      else if (key === "\x1b[C" || key === "l") cursor = addDays(cursor, 1);
      else if (key === "\x1b[D" || key === "h") cursor = addDays(cursor, -1);
      else if (key === "n") cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, Math.min(cursor.getDate(), 28));
      else if (key === "p") cursor = new Date(cursor.getFullYear(), cursor.getMonth() - 1, Math.min(cursor.getDate(), 28));
      drawCalendar(cursor, selected);
    };

    process.stdin.on("data", onKey);
    drawCalendar(cursor, selected);
  });
}

async function askDateDetails(days) {
  const ui = createInterface({ input: process.stdin, output: process.stdout });
  const picked = [];
  const choices = ["Morning", "Noon", "Afternoon", "Evening", "Night", "Exact whole hour"];
  try {
    for (const [index, date] of days.entries()) {
      console.log(`\nDate ${index + 1} of ${days.length}: ${new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(fromYmd(date))}`);
      choices.forEach((choice, choiceIndex) => console.log(`  ${choiceIndex + 1}. ${choice}`));
      let when;
      while (!(when = parseWhen(await ui.question("When? (1–6, a word like evening, or an hour like 19:00) ")))) {
        console.log("  Not understood. Type a number from 1 to 6, a word like evening, or an hour like 19 or 19:00.");
      }
      while (when.askHour) {
        const m = HOUR_RE.exec((await ui.question("Exact hour (0–23, e.g. 19 or 19:00): ")).trim());
        if (m) when = { hour: Number(m[1]) };
        else console.log("  Type a whole hour from 0 to 23, e.g. 19 or 19:00.");
      }
      const day = when.period ? { date, tbd: true, period: when.period } : { date, tbd: false, time: `${pad(when.hour)}:00` };
      day.location = await ui.question("Where? (Central Station / Central Square / blank): ");
      day.activities = await ui.question("Activities, comma-separated (optional): ");
      day.note = await ui.question("Note (optional): ");
      picked.push(day);
    }
  } finally {
    ui.close();
  }
  return picked;
}

// Same rules as the browser picker: clean text, length limits, period buckets.
const core = { window: {} };
vm.runInNewContext(readFileSync(new URL("../choose-times-core.js", import.meta.url), "utf8"), core);

try {
  const days = await chooseDays();
  const result = core.window.ChooseTimes.buildOutput(await askDateDetails(days), { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  if (result.error) throw new Error(result.error);
  const destination = resolve(output);
  if (existsSync(destination)) console.warn(`Overwriting ${destination}`);
  writeFileSync(destination, `${JSON.stringify(result.json, null, 2)}\n`, "utf8");
  console.log(`\nSaved ${destination}. Return to your agent; it can read this file directly.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
