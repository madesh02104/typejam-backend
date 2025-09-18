import { spawn } from "node:child_process";
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";

// Render a MIDI buffer to WAV using fluidsynth CLI and a GM soundfont
export async function midiToWav(midiBuffer) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tj-"));
  const midiPath = path.join(tmpDir, "in.mid");
  const wavPath = path.join(tmpDir, "out.wav");
  await fs.writeFile(midiPath, midiBuffer);

  const sf2 = "/usr/share/sounds/sf2/FluidR3_GM.sf2";

  await new Promise((resolve, reject) => {
    const proc = spawn("fluidsynth", ["-F", wavPath, sf2, midiPath], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    proc.on("error", reject);
    proc.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`fluidsynth exited with code ${code}`));
    });
  });

  const wav = await fs.readFile(wavPath);
  // Cleanup best-effort
  try {
    await fs.rm(tmpDir, { recursive: true, force: true });
  } catch {}
  return wav;
}
