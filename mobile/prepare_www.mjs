/**
 * 构建前准备 mobile/www 离线包：
 * 1. 拷贝 frontend/ 全部静态资源及 31k 离线词典 ecdict_core.json.gz
 * 2. 改写 index.html 中的 /static/ 路径为相对路径 ./ 以适配 Capacitor 本地加载
 * 3. 内置 jszip 与 pdfjs-dist 到 www/vendor/（100% 离线，零 CDN）
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const frontendDir = path.join(rootDir, "frontend");
const wwwDir = path.join(__dirname, "www");
const vendorDir = path.join(wwwDir, "vendor");

fs.rmSync(wwwDir, { recursive: true, force: true });
fs.mkdirSync(wwwDir, { recursive: true });
fs.cpSync(frontendDir, wwwDir, { recursive: true });

// 适配相对资源路径
const indexPath = path.join(wwwDir, "index.html");
let indexHtml = fs.readFileSync(indexPath, "utf-8");
indexHtml = indexHtml
  .replaceAll('href="/static/', 'href="./')
  .replaceAll('src="/static/', 'src="./')
  .replaceAll('href="/manifest.webmanifest"', 'href="./manifest.webmanifest"');
fs.writeFileSync(indexPath, indexHtml, "utf-8");

// 复制本地离线解析库（JSZip + PDF.js）
fs.mkdirSync(vendorDir, { recursive: true });
const jszipSrc = path.join(__dirname, "node_modules", "jszip", "dist", "jszip.min.js");
const pdfMinSrc = path.join(__dirname, "node_modules", "pdfjs-dist", "build", "pdf.min.mjs");
const pdfWorkerSrc = path.join(__dirname, "node_modules", "pdfjs-dist", "build", "pdf.worker.min.mjs");

for (const [src, dstName] of [
  [jszipSrc, "jszip.min.js"],
  [pdfMinSrc, "pdf.min.mjs"],
  [pdfWorkerSrc, "pdf.worker.min.mjs"],
]) {
  if (!fs.existsSync(src)) {
    throw new Error(`缺少依赖文件: ${src}，请先在 mobile/ 目录运行 npm install`);
  }
  fs.copyFileSync(src, path.join(vendorDir, dstName));
}

// 校验离线 31k 词典
const dictGz = path.join(wwwDir, "assets", "ecdict_core.json.gz");
if (!fs.existsSync(dictGz) || fs.statSync(dictGz).size < 500_000) {
  throw new Error(`未找到完整的离线词典 ${dictGz}，请先运行 python scripts/export_mobile_dict.py`);
}

console.log(
  `[OK] mobile/www 已准备完毕 | 离线词典: ${(fs.statSync(dictGz).size / 1024 / 1024).toFixed(2)} MB | 内置 JSZip & PDF.js`
);
