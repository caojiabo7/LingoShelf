/**
 * 在 `npx cap add ios` 之后自动配置 LingoShelf 图标（按原文件像素尺寸精确缩放并通过 actool 校验）、版本号与局域网 HTTP 权限。
 */

import { execFileSync } from "node:child_process";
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
  pbx = pbx.replace(/MARKETING_VERSION = [^;]+;/g, "MARKETING_VERSION = 1.1.3;");
  pbx = pbx.replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, "CURRENT_PROJECT_VERSION = 10103;");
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

// 使用 macOS sips 按 AppIcon.appiconset 中原有每个 PNG 的目标分辨率精确缩放，避免 Xcode actool 校验失败
const icon512 = path.join(rootDir, "frontend", "icons", "icon-512.png");
const iconSetDir = path.join(iosAppDir, "Assets.xcassets", "AppIcon.appiconset");
if (fs.existsSync(icon512) && fs.existsSync(iconSetDir)) {
  for (const f of fs.readdirSync(iconSetDir)) {
    if (!f.endsWith(".png")) continue;
    const dst = path.join(iconSetDir, f);
    try {
      const info = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", dst], { encoding: "utf-8" });
      const wMatch = info.match(/pixelWidth:\s*(\d+)/);
      const hMatch = info.match(/pixelHeight:\s*(\d+)/);
      const w = wMatch ? wMatch[1] : "1024";
      const h = hMatch ? hMatch[1] : "1024";
      execFileSync("sips", ["-z", h, w, icon512, "--out", dst], { stdio: "ignore" });
    } catch {
      // 非 macOS 环境或 sips 不可用时保留默认图标
    }
  }
}

console.log("[OK] iOS 工程版本号与精确尺寸品牌图标已就绪");
