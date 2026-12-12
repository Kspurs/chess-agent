import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../apps/miniprogram/", import.meta.url));

export async function buildMiniProgram(domain, appId, outputRoot) {
  if (!domain || domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain)) {
    throw new Error("Set API_DOMAIN to your public API hostname without a scheme, port or path");
  }
  if (appId && !/^wx[0-9a-f]{16}$/i.test(appId)) throw new Error("Invalid WECHAT_APP_ID");
  const project = JSON.parse(await readFile(join(source, "project.config.json"), "utf8"));
  if (appId) project.appid = appId;
  project.setting.urlCheck = true;
  await mkdir(outputRoot, { recursive: true });
  const output = await mkdtemp(join(outputRoot, "miniprogram-"));
  for (const entry of ["app.js", "app.json", "app.wxss", "pages", "lib", "components"]) {
    await cp(join(source, entry), join(output, entry), {
      recursive: true, filter: (path) => !basename(path).startsWith(".")
    });
  }
  await writeFile(join(output, "project.config.json"), JSON.stringify(project, null, 2) + "\n");
  await writeFile(join(output, "config.js"), 'module.exports = { apiBaseUrl: "https://' + domain + '" };\n');
  return output;
}

if (import.meta.main) {
  const output = await buildMiniProgram(process.env.API_DOMAIN, process.env.WECHAT_APP_ID, fileURLToPath(new URL("../dist/", import.meta.url)));
  console.log("Import this directory into WeChat Developer Tools", output);
}
