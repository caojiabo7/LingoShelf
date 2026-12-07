/**
 * 在 `npx cap add android` 之后自动配置：
 * 1. 版本号 1.1.0 (versionCode 10100) 与正式 Release 签名脚本注入
 * 2. 允许连接局域网本地 Ollama 等明文 HTTP 接口（usesCleartextTraffic）
 * 3. 替换原生启动图标为 LingoShelf 品牌图标
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const androidAppDir = path.join(__dirname, "android", "app");
const buildGradlePath = path.join(androidAppDir, "build.gradle");
const manifestPath = path.join(androidAppDir, "src", "main", "AndroidManifest.xml");

if (!fs.existsSync(buildGradlePath)) {
  throw new Error(`未找到 ${buildGradlePath}，请先执行 npx cap add android`);
}

let gradle = fs.readFileSync(buildGradlePath, "utf-8");
gradle = gradle
  .replace(/versionCode\s+\d+/, "versionCode 10100")
  .replace(/versionName\s+"[^"]+"/, 'versionName "1.1.0"');

const signingSnippet = "\napply from: '../../android_release_signing.gradle'\n";
if (!gradle.includes("android_release_signing.gradle")) {
  gradle += signingSnippet;
}
fs.writeFileSync(buildGradlePath, gradle, "utf-8");

// 允许明文 HTTP（支持用户填写局域网 Ollama http://192.168.x.x:11434/v1）
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, "utf-8");
  if (!manifest.includes("android:usesCleartextTraffic")) {
    manifest = manifest.replace("<application", '<application\n        android:usesCleartextTraffic="true"');
    fs.writeFileSync(manifestPath, manifest, "utf-8");
  }
}

// 替换 Android mipmap 图标
const icon512 = path.join(rootDir, "frontend", "icons", "icon-512.png");
const resDir = path.join(androidAppDir, "src", "main", "res");
if (fs.existsSync(icon512) && fs.existsSync(resDir)) {
  const dirs = fs.readdirSync(resDir).filter((d) => d.startsWith("mipmap-"));
  for (const d of dirs) {
    const dirPath = path.join(resDir, d);
    for (const target of ["ic_launcher.png", "ic_launcher_round.png", "ic_launcher_foreground.png"]) {
      const dst = path.join(dirPath, target);
      if (fs.existsSync(dst)) {
        fs.copyFileSync(icon512, dst);
      }
    }
  }
}

console.log("[OK] Android 工程版本、签名配置与品牌图标已就绪");
