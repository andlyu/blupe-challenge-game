import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const assets = await Promise.all([["HTML","index.html"],["CSS","style.css"],["BROWSER","browser.js"]].map(async ([name,path]) =>
  `const ${name} = ${JSON.stringify(await readFile(root + "game/" + path, "utf8"))};\n`));
const portraits = await readFile(root + "game/seat-characters.webp");
assets.push(`const CHARACTER_SHEET = ${JSON.stringify(portraits.toString("base64"))};\n`);
const source = await Promise.all(["core.mjs","blupe.mjs","handler.mjs"].map(file => readFile(root + "game/" + file, "utf8")));
await mkdir(root + "dist/server", { recursive:true });
await mkdir(root + "dist/.openai", { recursive:true });
await writeFile(root + "dist/server/index.js", assets.join("") + source.join("\n"));
await copyFile(root + ".openai/hosting.json", root + "dist/.openai/hosting.json");
