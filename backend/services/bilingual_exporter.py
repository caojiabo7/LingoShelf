"""离线双语对照电子书导出器（支持生成标准双语 EPUB 与单文件双语 HTML）。"""

from __future__ import annotations

import html
import io
import json
import uuid
import zipfile
from typing import Any, Optional

from backend.services.translator import translate_paragraphs_batch


async def build_bilingual_chapters(
    book: dict[str, Any],
    chapters: list[dict[str, Any]],
    target_lang: str,
    llm_cfg: Optional[dict[str, str]] = None,
    auto_translate: bool = True,
    max_auto_paragraphs: int = 80,
) -> list[dict[str, Any]]:
    """
    为章节段落补齐双语译文（优先复用全局 translation_cache，未命中时按需自动翻译）。
    """
    source_lang = book.get("source_lang") or "en"
    enriched: list[dict[str, Any]] = []
    remaining_budget = max_auto_paragraphs

    for ch in chapters:
        content = json.loads(ch["content_json"])
        paragraphs = content.get("paragraphs", [])
        texts = [p.get("text", "").strip() for p in paragraphs if p.get("text", "").strip()]

        trans_map: dict[int, str] = {}
        if texts and auto_translate and remaining_budget > 0:
            batch_texts = texts[:remaining_budget]
            remaining_budget -= len(batch_texts)
            results = await translate_paragraphs_batch(
                texts=batch_texts,
                source_lang=source_lang,
                target_lang=target_lang,
                llm_cfg=llm_cfg,
            )
            t_idx = 0
            for p_idx, p in enumerate(paragraphs):
                if p.get("text", "").strip():
                    if t_idx < len(results):
                        trans_map[p_idx] = results[t_idx].get("translation", "")
                    t_idx += 1

        out_paras = []
        for p_idx, p in enumerate(paragraphs):
            out_paras.append(
                {
                    "type": p.get("type", "paragraph"),
                    "text": p.get("text", ""),
                    "translation": trans_map.get(p_idx, ""),
                }
            )
        enriched.append(
            {
                "chapter_index": ch["chapter_index"],
                "title": ch["title"],
                "paragraphs": out_paras,
            }
        )
    return enriched


def render_bilingual_html(
    book: dict[str, Any],
    enriched_chapters: list[dict[str, Any]],
    target_lang: str,
) -> str:
    """生成排版清爽、支持手机/电脑离线打开的单文件双语对照 HTML。"""
    title_esc = html.escape(book.get("title") or "Untitled")
    author_esc = html.escape(book.get("author") or "Unknown")

    toc_html = "".join(
        f'<li><a href="#ch-{ch["chapter_index"]}">{html.escape(ch["title"])}</a></li>'
        for ch in enriched_chapters
    )

    body_sections: list[str] = []
    for ch in enriched_chapters:
        paras_html: list[str] = []
        for p in ch["paragraphs"]:
            orig = html.escape(p["text"])
            trans = html.escape(p["translation"]) if p["translation"] else ""
            if p["type"] == "heading":
                paras_html.append(
                    f'<div class="para heading"><div class="orig">{orig}</div>'
                    + (f'<div class="trans">{trans}</div>' if trans else "")
                    + "</div>"
                )
            else:
                paras_html.append(
                    f'<div class="para"><div class="orig">{orig}</div>'
                    + (f'<div class="trans">{trans}</div>' if trans else "")
                    + "</div>"
                )
        body_sections.append(
            f'<section id="ch-{ch["chapter_index"]}">'
            f'<h2>{html.escape(ch["title"])}</h2>'
            f'{"".join(paras_html)}'
            f"</section>"
        )

    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>{title_esc} · 双语对照版 ({html.escape(target_lang)})</title>
<style>
  body {{ margin:0; padding:24px 16px 64px; background:#f8fafc; color:#0f172a; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; line-height:1.75; }}
  .wrap {{ max-width:860px; margin:0 auto; background:#fff; border:1px solid #e2e8f0; border-radius:14px; padding:36px 32px; box-shadow:0 4px 18px rgba(15,23,42,.06); }}
  header {{ border-bottom:1px solid #e2e8f0; padding-bottom:18px; margin-bottom:24px; }}
  h1 {{ margin:0 0 6px; font-size:26px; font-family:Georgia,serif; }}
  .meta {{ color:#64748b; font-size:13.5px; }}
  nav.toc {{ background:#f1f5f9; border-radius:10px; padding:14px 18px; margin-bottom:28px; }}
  nav.toc h3 {{ margin:0 0 8px; font-size:14px; color:#475569; }}
  nav.toc ol {{ margin:0; padding-left:20px; font-size:14px; }}
  nav.toc a {{ color:#2563eb; text-decoration:none; }}
  section {{ margin-bottom:36px; }}
  h2 {{ font-size:21px; font-family:Georgia,serif; border-bottom:1px solid #e2e8f0; padding-bottom:8px; margin:28px 0 16px; }}
  .para {{ margin-bottom:18px; }}
  .para.heading .orig {{ font-weight:700; font-size:19px; }}
  .orig {{ font-family:Georgia,"Times New Roman",serif; font-size:17.5px; color:#0f172a; }}
  .trans {{ margin-top:6px; padding:8px 12px; border-left:3px solid #2563eb; background:#f8fafc; color:#475569; font-size:15px; border-radius:0 6px 6px 0; }}
  @media (min-width: 900px) {{
    .split .para {{ display:grid; grid-template-columns:1fr 1fr; gap:20px; align-items:start; }}
    .split .trans {{ margin-top:0; }}
  }}
  .toolbar {{ position:sticky; top:10px; float:right; }}
  .toolbar button {{ padding:6px 12px; border-radius:6px; border:1px solid #cbd5e1; background:#fff; cursor:pointer; font-size:13px; }}
</style>
</head>
<body>
<div class="wrap" id="doc">
  <div class="toolbar"><button onclick="document.getElementById('doc').classList.toggle('split')">切换 上下 / 左右分栏</button></div>
  <header>
    <h1>{title_esc}</h1>
    <div class="meta">作者：{author_esc} · 目标语言：{html.escape(target_lang)} · 由 LingoShelf 生成</div>
  </header>
  <nav class="toc"><h3>目录</h3><ol>{toc_html}</ol></nav>
  {"".join(body_sections)}
</div>
</body>
</html>"""


def render_bilingual_epub_bytes(
    book: dict[str, Any],
    enriched_chapters: list[dict[str, Any]],
    target_lang: str,
) -> bytes:
    """打包符合 EPUB3 规范的双语对照电子书字节流，可直接导入 Kindle / Apple Books / 微信读书。"""
    uid = f"lingoshelf-bilingual-{uuid.uuid4().hex[:12]}"
    title_esc = html.escape(f"{book.get('title') or 'Untitled'} (双语对照)")
    author_esc = html.escape(book.get("author") or "Unknown")

    style_css = """
body { font-family: Georgia, serif; line-height: 1.75; color: #1e293b; margin: 1em; }
h1, h2 { font-family: Georgia, serif; margin-bottom: 0.8em; }
.para { margin-bottom: 1.1em; }
.orig { margin: 0; font-size: 1.05em; }
.trans { margin: 0.35em 0 0; padding-left: 0.7em; border-left: 3px solid #2563eb; color: #475569; font-family: sans-serif; font-size: 0.92em; }
"""

    manifest_items = ['<item id="css" href="style.css" media-type="text/css"/>', '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>']
    spine_items: list[str] = []
    nav_links: list[str] = []

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>""",
        )
        zf.writestr("OEBPS/style.css", style_css)

        for idx, ch in enumerate(enriched_chapters):
            item_id = f"ch{idx + 1}"
            href = f"{item_id}.xhtml"
            manifest_items.append(f'<item id="{item_id}" href="{href}" media-type="application/xhtml+xml"/>')
            spine_items.append(f'<itemref idref="{item_id}"/>')
            ch_title_esc = html.escape(ch["title"])
            nav_links.append(f'<li><a href="{href}">{ch_title_esc}</a></li>')

            paras_xhtml: list[str] = []
            for p in ch["paragraphs"]:
                orig = html.escape(p["text"])
                trans = html.escape(p["translation"]) if p["translation"] else ""
                tag = "h3" if p["type"] == "heading" else "p"
                paras_xhtml.append(
                    f'<div class="para"><{tag} class="orig">{orig}</{tag}>'
                    + (f'<p class="trans">{trans}</p>' if trans else "")
                    + "</div>"
                )

            xhtml = f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>{ch_title_esc}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
<h1>{ch_title_esc}</h1>
{"".join(paras_xhtml)}
</body>
</html>"""
            zf.writestr(f"OEBPS/{href}", xhtml)

        nav_xhtml = f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>目录</title></head>
<body>
<nav epub:type="toc"><h1>目录</h1><ol>{"".join(nav_links)}</ol></nav>
</body>
</html>"""
        zf.writestr("OEBPS/nav.xhtml", nav_xhtml)

        opf = f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">{uid}</dc:identifier>
    <dc:title>{title_esc}</dc:title>
    <dc:creator>{author_esc}</dc:creator>
    <dc:language>{html.escape(target_lang)}</dc:language>
  </metadata>
  <manifest>
    {"".join(manifest_items)}
  </manifest>
  <spine>
    {"".join(spine_items)}
  </spine>
</package>"""
        zf.writestr("OEBPS/content.opf", opf)

    return buf.getvalue()
