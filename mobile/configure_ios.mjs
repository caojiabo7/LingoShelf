/**
 * 在 `npx cap add ios` 之后自动配置 LingoShelf 图标、版本号与局域网 HTTP 权限。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const iosAppDir = path.join(__dirname, "ios", "App", "App");
const plistPath = path.join(iosAppDir, "Info.plist");
const pbxprojPath = path.join(__dirname, "ios", "App", "App.xcodeproj", "project.pbxproj");

if (fs.existsSync(pbxprojPath)) {
  let pbx = fs.readFileSync(pbxprojPath, "utf-8");
  pbx = pbx.replace(/MARKETING_VERSION = [^;]+;/g, "MARKETING_VERSION = 1.1.0;");
  pbx = pbx.replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, "CURRENT_PROJECT_VERSION = 10100;");
  fs.writeFileSync(pbxprojPath, pbx, "utf-8");
}

if (fs.existsSync(plistPath)) {
  let plist = fs.readFileSync(plistPath, "utf-8");
  if (!plist.includes("NSAllowsArbitraryLoads")) {
    plist = plist.replace(
      "</dict>\n</plist>",
      `  <key>NSAppTransportSecurity</key>\n  <dict>\n    <key>NSAllowsArbitraryLoads</key>\n    <true/>\n  </dict>\n</dict>\n</plist>`
    );
    fs.writeFileSync(plistPath, plist, "utf-8");
  }
}

const icon512 = path.join(rootDir, "frontend", "icons", "icon-512.png");
const iconSetDir = path.join(iosAppDir, "Assets.xcassets", "AppIcon.appiconset");
if (fs.existsSync(icon512) && fs.existsSync(iconSetDir)) {
  for (const f of fs.readdirSync(iconSetDir)) {
    if (f.endsWith(".png")) {
      fs.copyFileSync(icon512, path.join(iconSetDir, f));
    }
  }
}

console.log("[OK] iOS 工程版本号与品牌图标已就绪");
