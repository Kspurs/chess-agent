#!/usr/bin/env python3
from __future__ import annotations

import html
import re
import sys
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.colors import HexColor
from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate,
    Flowable,
    Frame,
    KeepTogether,
    PageBreak,
    PageTemplate,
    Paragraph,
    Preformatted,
    Spacer,
    Table,
    TableStyle,
)
from reportlab.platypus.tableofcontents import TableOfContents


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "docs" / "project-architecture-and-interview-guide-zh.md"
OUTPUT = ROOT / "output" / "pdf" / "chess-agent-project-architecture-and-interview-guide-zh.pdf"

PAGE_W, PAGE_H = A4
LEFT = RIGHT = 18 * mm
TOP = 20 * mm
BOTTOM = 18 * mm
CONTENT_W = PAGE_W - LEFT - RIGHT

NAVY = HexColor("#17233A")
BLUE = HexColor("#2563A8")
TEAL = HexColor("#147D78")
GOLD = HexColor("#B7791F")
INK = HexColor("#202938")
MUTED = HexColor("#5E6877")
LINE = HexColor("#D8DEE8")
SOFT_BLUE = HexColor("#EEF4FB")
SOFT_TEAL = HexColor("#EAF7F5")
SOFT_GOLD = HexColor("#FBF5E9")
SOFT_GRAY = HexColor("#F5F7FA")
WHITE = colors.white


def register_fonts() -> None:
    regular = "/System/Library/Fonts/Supplemental/Arial Unicode.ttf"
    medium = "/System/Library/Fonts/STHeiti Medium.ttc"
    pdfmetrics.registerFont(TTFont("CJK", regular))
    try:
        pdfmetrics.registerFont(TTFont("CJKBold", medium, subfontIndex=0))
    except Exception:
        pdfmetrics.registerFont(TTFont("CJKBold", regular))
    pdfmetrics.registerFontFamily("CJK", normal="CJK", bold="CJKBold", italic="CJK", boldItalic="CJKBold")


register_fonts()


def inline(text: str) -> str:
    value = html.escape(text.strip(), quote=False)
    value = re.sub(r"`([^`]+)`", r'<font name="Helvetica" color="#1E568C">\1</font>', value)
    value = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", value)
    value = re.sub(r"\*([^*]+)\*", r"<i>\1</i>", value)
    return value


def make_styles():
    base = getSampleStyleSheet()
    styles = {}
    styles["Body"] = ParagraphStyle(
        "Body", parent=base["BodyText"], fontName="CJK", fontSize=9.4,
        leading=15.2, textColor=INK, alignment=TA_JUSTIFY, wordWrap="CJK",
        spaceAfter=5.2,
    )
    styles["Lead"] = ParagraphStyle(
        "Lead", parent=styles["Body"], fontSize=11.2, leading=18,
        textColor=NAVY, alignment=TA_LEFT, spaceAfter=8,
    )
    styles["H1"] = ParagraphStyle(
        "Heading1", parent=base["Heading1"], fontName="CJKBold", fontSize=20,
        leading=27, textColor=NAVY, spaceBefore=0, spaceAfter=12, keepWithNext=True,
        wordWrap="CJK",
    )
    styles["H2"] = ParagraphStyle(
        "Heading2", parent=base["Heading2"], fontName="CJKBold", fontSize=14.5,
        leading=21, textColor=BLUE, spaceBefore=8, spaceAfter=8, keepWithNext=True,
        wordWrap="CJK",
    )
    styles["H3"] = ParagraphStyle(
        "Heading3", parent=base["Heading3"], fontName="CJKBold", fontSize=11.5,
        leading=17, textColor=NAVY, spaceBefore=9, spaceAfter=5, keepWithNext=True,
        wordWrap="CJK",
    )
    styles["H4"] = ParagraphStyle(
        "Heading4", parent=styles["H3"], fontSize=10.3, leading=15,
        textColor=TEAL, spaceBefore=7, spaceAfter=4,
    )
    styles["Bullet"] = ParagraphStyle(
        "Bullet", parent=styles["Body"], leftIndent=13, firstLineIndent=-7,
        bulletIndent=2, spaceAfter=3.3, alignment=TA_LEFT,
    )
    styles["Number"] = ParagraphStyle(
        "Number", parent=styles["Body"], leftIndent=17, firstLineIndent=-12,
        spaceAfter=3.5, alignment=TA_LEFT,
    )
    styles["Quote"] = ParagraphStyle(
        "Quote", parent=styles["Body"], leftIndent=12, rightIndent=8,
        textColor=NAVY, leading=15.5, spaceAfter=0,
    )
    styles["Code"] = ParagraphStyle(
        "Code", parent=base["Code"], fontName="CJK", fontSize=7.1,
        leading=10, textColor=HexColor("#203044"), leftIndent=6, rightIndent=6,
        spaceBefore=4, spaceAfter=6,
    )
    styles["Caption"] = ParagraphStyle(
        "Caption", parent=styles["Body"], fontSize=8.2, leading=12,
        alignment=TA_CENTER, textColor=MUTED, spaceBefore=3, spaceAfter=9,
    )
    styles["Table"] = ParagraphStyle(
        "Table", parent=styles["Body"], fontSize=7.8, leading=11.2,
        alignment=TA_LEFT, spaceAfter=0,
    )
    styles["TableHead"] = ParagraphStyle(
        "TableHead", parent=styles["Table"], fontName="CJKBold",
        textColor=WHITE, leading=11.5,
    )
    styles["Small"] = ParagraphStyle(
        "Small", parent=styles["Body"], fontSize=8.2, leading=12.5,
        textColor=MUTED,
    )
    styles["CoverTitle"] = ParagraphStyle(
        "CoverTitle", parent=styles["H1"], fontSize=28, leading=38,
        alignment=TA_LEFT, textColor=NAVY, spaceAfter=10,
    )
    styles["CoverSub"] = ParagraphStyle(
        "CoverSub", parent=styles["Body"], fontSize=14, leading=21,
        alignment=TA_LEFT, textColor=BLUE,
    )
    return styles


STYLES = make_styles()


class InterviewDocTemplate(BaseDocTemplate):
    def __init__(self, filename: str):
        super().__init__(
            filename,
            pagesize=A4,
            leftMargin=LEFT,
            rightMargin=RIGHT,
            topMargin=TOP,
            bottomMargin=BOTTOM,
            title="Chess Agent 项目架构与面试指南",
            author="Chess Agent Project",
            subject="项目架构、模块技术栈与面试准备",
        )
        frame = Frame(LEFT, BOTTOM, CONTENT_W, PAGE_H - TOP - BOTTOM, id="main")
        self.addPageTemplates(PageTemplate(id="content", frames=[frame], onPage=draw_header_footer))

    def afterFlowable(self, flowable):
        if isinstance(flowable, Paragraph):
            style = flowable.style.name
            if style in {"Heading1", "Heading2", "Heading3"}:
                level = {"Heading1": 0, "Heading2": 1, "Heading3": 2}[style]
                text = flowable.getPlainText()
                key = f"heading-{self.seq.nextf('heading')}"
                self.canv.bookmarkPage(key)
                self.canv.addOutlineEntry(text, key, level=level, closed=False)
                self.notify("TOCEntry", (level, text, self.page, key))


def draw_header_footer(canvas, doc) -> None:
    canvas.saveState()
    if doc.page > 1:
        canvas.setStrokeColor(LINE)
        canvas.setLineWidth(0.5)
        canvas.line(LEFT, PAGE_H - 13 * mm, PAGE_W - RIGHT, PAGE_H - 13 * mm)
        canvas.setFont("CJK", 7.4)
        canvas.setFillColor(MUTED)
        canvas.drawString(LEFT, PAGE_H - 10 * mm, "Chess Agent 项目架构与面试指南")
        canvas.drawRightString(PAGE_W - RIGHT, 9 * mm, f"第 {doc.page} 页")
    canvas.restoreState()


class ArchitectureDiagram(Flowable):
    def __init__(self, width: float):
        super().__init__()
        self.width = width
        self.height = 380

    def wrap(self, avail_width, avail_height):
        return min(self.width, avail_width), self.height

    def draw(self):
        c = self.canv
        w = self.width

        def box(x, y, bw, bh, title, subtitle, fill, border=BLUE):
            c.setFillColor(fill)
            c.setStrokeColor(border)
            c.setLineWidth(0.7)
            c.roundRect(x, y, bw, bh, 5, fill=1, stroke=1)
            c.setFillColor(NAVY)
            c.setFont("CJKBold", 7.4)
            c.drawCentredString(x + bw / 2, y + bh - 11, title)
            c.setFont("CJK", 6.4)
            c.setFillColor(MUTED)
            c.drawCentredString(x + bw / 2, y + 7, subtitle)

        def arrow(x1, y1, x2, y2, color=MUTED):
            c.setStrokeColor(color)
            c.setFillColor(color)
            c.setLineWidth(0.65)
            c.line(x1, y1, x2, y2)
            import math
            angle = math.atan2(y2 - y1, x2 - x1)
            size = 3.2
            points = [
                (x2, y2),
                (x2 - size * math.cos(angle - 0.55), y2 - size * math.sin(angle - 0.55)),
                (x2 - size * math.cos(angle + 0.55), y2 - size * math.sin(angle + 0.55)),
            ]
            path = c.beginPath()
            path.moveTo(*points[0])
            path.lineTo(*points[1])
            path.lineTo(*points[2])
            path.close()
            c.drawPath(path, fill=1, stroke=0)

        c.setFillColor(SOFT_GRAY)
        c.roundRect(0, 0, w, self.height, 7, fill=1, stroke=0)
        center = w / 2
        box(center - 57, 342, 114, 28, "用户请求", "自然语言目标", SOFT_GOLD, GOLD)

        client_y = 292
        client_w = 92
        gap = 16
        start = center - (3 * client_w + 2 * gap) / 2
        for i, (title, sub) in enumerate([
            ("React Web", "棋盘 / 复盘 / 谜题"),
            ("Node CLI", "终端 / Unicode 棋盘"),
            ("Tauri 2", "桌面壳 / WebView"),
        ]):
            box(start + i * (client_w + gap), client_y, client_w, 34, title, sub, SOFT_BLUE)
        arrow(center, 342, center, 326)
        arrow(center, 292, center, 274)

        box(center - 125, 238, 250, 36, "Fastify API", "认证 / 限流 / Session / REST / SSE", SOFT_BLUE)
        arrow(center, 238, center, 220)

        ctx_y = 186
        ctx_w = 104
        box(12, ctx_y, ctx_w, 34, "上下文组装", "Policy / Skills / RAG", SOFT_TEAL, TEAL)
        box(center - ctx_w / 2, ctx_y, ctx_w, 34, "Agent Runtime", "Custom 或 LangChain", SOFT_BLUE)
        box(w - 12 - ctx_w, ctx_y, ctx_w, 34, "模型服务", "Ollama/Qwen3/OpenAI", SOFT_GOLD, GOLD)
        arrow(116, ctx_y + 17, center - ctx_w / 2, ctx_y + 17)
        arrow(center + ctx_w / 2, ctx_y + 22, w - 12 - ctx_w, ctx_y + 22)
        arrow(w - 12 - ctx_w, ctx_y + 12, center + ctx_w / 2, ctx_y + 12)
        arrow(center, ctx_y, center, 166)

        box(center - 125, 130, 250, 36, "AgentToolExecutor", "14 Tools / Schema / 权限 / Revision / 公平策略 / 审计", SOFT_GOLD, GOLD)
        arrow(center, 130, center, 112)

        svc_y = 64
        svc_w = 88
        svc_gap = (w - 4 * svc_w - 24) / 3
        for i, (title, sub) in enumerate([
            ("Chess Domain", "chess.js / 棋规"),
            ("Lichess", "OAuth / Board API"),
            ("Review + Engine", "Stockfish / MultiPV"),
            ("Puzzle", "Rating / Hint / Review"),
        ]):
            x = 12 + i * (svc_w + svc_gap)
            box(x, svc_y, svc_w, 36, title, sub, SOFT_TEAL, TEAL)
            arrow(center, 112, x + svc_w / 2, svc_y + 36)

        box(center - 108, 12, 216, 32, "FileStateStore + AES-256-GCM", "会话 / 事件 / 缓存 / 复盘 / 凭证", SOFT_BLUE)
        arrow(center, svc_y, center, 44)


class ReviewSequenceDiagram(Flowable):
    def __init__(self, width: float):
        super().__init__()
        self.width = width
        self.height = 275

    def wrap(self, avail_width, avail_height):
        return min(self.width, avail_width), self.height

    def draw(self):
        c = self.canv
        w = self.width
        names = ["User", "Agent", "Tools", "Review", "Stockfish", "SSE"]
        xs = [25 + i * (w - 50) / (len(names) - 1) for i in range(len(names))]
        top = 247
        bottom = 20
        c.setFillColor(SOFT_GRAY)
        c.roundRect(0, 0, w, self.height, 7, fill=1, stroke=0)
        for x, name in zip(xs, names):
            c.setFillColor(NAVY)
            c.setFont("CJKBold", 7.1)
            c.drawCentredString(x, top + 10, name)
            c.setStrokeColor(LINE)
            c.setDash(2, 2)
            c.line(x, top, x, bottom)
        c.setDash()

        def msg(frm, to, y, label, color=BLUE):
            x1, x2 = xs[frm], xs[to]
            c.setStrokeColor(color)
            c.setFillColor(color)
            c.setLineWidth(0.7)
            c.line(x1, y, x2, y)
            direction = 1 if x2 > x1 else -1
            c.line(x2, y, x2 - direction * 4, y + 2.5)
            c.line(x2, y, x2 - direction * 4, y - 2.5)
            c.setFillColor(INK)
            c.setFont("CJK", 6.3)
            c.drawCentredString((x1 + x2) / 2, y + 4, label)

        msg(0, 1, 226, "复盘最近完成的一局")
        msg(1, 2, 202, "list_recent_games")
        msg(2, 1, 180, "权威棋局列表", TEAL)
        msg(1, 2, 158, "review_game(gameId)")
        msg(2, 3, 136, "startReview")
        msg(3, 2, 114, "jobId / queued", TEAL)
        msg(1, 0, 92, "任务已启动", TEAL)
        msg(3, 4, 70, "逐局面 depth=18, MultiPV=2")
        msg(4, 3, 48, "cp/mate + PV + bestmove", TEAL)
        msg(3, 5, 26, "progress / review.completed", GOLD)


def make_table(rows: list[list[str]]) -> Table:
    count = max(len(row) for row in rows)
    if count == 2:
        widths = [CONTENT_W * 0.28, CONTENT_W * 0.72]
    elif count == 3:
        widths = [CONTENT_W * 0.22, CONTENT_W * 0.24, CONTENT_W * 0.54]
    elif count == 4:
        widths = [CONTENT_W * 0.18, CONTENT_W * 0.20, CONTENT_W * 0.29, CONTENT_W * 0.33]
    else:
        widths = [CONTENT_W / count] * count
    data = []
    for ridx, row in enumerate(rows):
        padded = row + [""] * (count - len(row))
        style = STYLES["TableHead"] if ridx == 0 else STYLES["Table"]
        data.append([Paragraph(inline(cell), style) for cell in padded])
    table = Table(data, colWidths=widths, repeatRows=1, hAlign="LEFT", splitByRow=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), NAVY),
        ("TEXTCOLOR", (0, 0), (-1, 0), WHITE),
        ("GRID", (0, 0), (-1, -1), 0.35, LINE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [WHITE, SOFT_GRAY]),
    ]))
    return table


def cover_story() -> list:
    metrics = Table(
        [
            [Paragraph("14", STYLES["H2"]), Paragraph("97/102", STYLES["H2"]), Paragraph("4 + 7 + 3", STYLES["H2"])],
            [Paragraph("类型化工具", STYLES["Small"]), Paragraph("当前测试通过", STYLES["Small"]), Paragraph("Apps / Packages / Services", STYLES["Small"])],
        ],
        colWidths=[CONTENT_W / 3] * 3,
    )
    metrics.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), SOFT_BLUE),
        ("BOX", (0, 0), (-1, -1), 0.6, LINE),
        ("INNERGRID", (0, 0), (-1, -1), 0.4, LINE),
        ("ALIGN", (0, 0), (-1, -1), "CENTER"),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
    ]))
    return [
        Spacer(1, 24 * mm),
        Paragraph("Chess Agent", STYLES["CoverTitle"]),
        Paragraph("项目架构、模块技术栈与面试指南", STYLES["CoverSub"]),
        Spacer(1, 8 * mm),
        Table([[""]], colWidths=[42 * mm], rowHeights=[2.2 * mm], style=TableStyle([("BACKGROUND", (0, 0), (-1, -1), BLUE)])),
        Spacer(1, 11 * mm),
        Paragraph(
            "本地优先的对话式国际象棋平台：LLM 负责意图理解和工具编排，Lichess、chess.js、Stockfish 与领域服务负责权威状态、规则、计算和安全。",
            STYLES["Lead"],
        ),
        Spacer(1, 8 * mm),
        metrics,
        Spacer(1, 15 * mm),
        Table(
            [[Paragraph("技术主线", STYLES["TableHead"])], [Paragraph("TypeScript Monorepo · Fastify · React · Tauri · Ollama/Qwen3 · LangChain · Stockfish · Lichess OAuth PKCE · LoRA/PEFT", STYLES["Body"])]],
            colWidths=[CONTENT_W],
            style=TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), NAVY),
                ("BACKGROUND", (0, 1), (-1, -1), SOFT_GRAY),
                ("BOX", (0, 0), (-1, -1), 0.5, LINE),
                ("LEFTPADDING", (0, 0), (-1, -1), 9),
                ("RIGHTPADDING", (0, 0), (-1, -1), 9),
                ("TOPPADDING", (0, 0), (-1, -1), 8),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
            ]),
        ),
        Spacer(1, 18 * mm),
        Paragraph("依据当前工作区代码生成 · 2026-08-06", STYLES["Small"]),
        PageBreak(),
    ]


def toc_story() -> list:
    toc = TableOfContents()
    toc.levelStyles = [
        ParagraphStyle(name="TOC1", fontName="CJKBold", fontSize=10, leading=16, leftIndent=0, firstLineIndent=0, textColor=NAVY, spaceBefore=4),
        ParagraphStyle(name="TOC2", fontName="CJK", fontSize=8.5, leading=13, leftIndent=14, firstLineIndent=0, textColor=BLUE),
        ParagraphStyle(name="TOC3", fontName="CJK", fontSize=7.8, leading=11, leftIndent=28, firstLineIndent=0, textColor=MUTED),
    ]
    return [Paragraph("目录", STYLES["H1"]), Spacer(1, 4), toc, PageBreak()]


def parse_markdown(source: str) -> list:
    lines = source.splitlines()
    story: list = []
    index = 1  # Skip source H1; PDF has a cover.
    first_h2 = True

    while index < len(lines):
        line = lines[index]
        stripped = line.strip()
        if not stripped:
            index += 1
            continue

        if stripped.startswith("```"):
            language = stripped[3:].strip()
            code_lines = []
            index += 1
            while index < len(lines) and not lines[index].strip().startswith("```"):
                code_lines.append(lines[index])
                index += 1
            index += 1
            code = "\n".join(code_lines)
            if language == "mermaid":
                if "sequenceDiagram" in code:
                    story.extend([ReviewSequenceDiagram(CONTENT_W), Paragraph("图 2：赛后复盘的异步分析与事件推送链路", STYLES["Caption"])])
                else:
                    story.extend([ArchitectureDiagram(CONTENT_W), Paragraph("图 1：Chess Agent 分层架构与可信执行边界", STYLES["Caption"])])
            else:
                story.append(Table([[Preformatted(code, STYLES["Code"], maxLineLength=92)]], colWidths=[CONTENT_W], style=TableStyle([
                    ("BACKGROUND", (0, 0), (-1, -1), SOFT_GRAY),
                    ("BOX", (0, 0), (-1, -1), 0.4, LINE),
                    ("LEFTPADDING", (0, 0), (-1, -1), 5),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ])))
            continue

        if stripped.startswith("|") and "|" in stripped[1:]:
            table_lines = []
            while index < len(lines) and lines[index].strip().startswith("|"):
                table_lines.append(lines[index].strip())
                index += 1
            rows = []
            for pos, raw in enumerate(table_lines):
                cells = [cell.strip() for cell in raw.strip("|").split("|")]
                if pos == 1 and all(re.fullmatch(r":?-{3,}:?", cell.replace(" ", "")) for cell in cells):
                    continue
                rows.append(cells)
            if rows:
                story.extend([make_table(rows), Spacer(1, 6)])
            continue

        heading = re.match(r"^(#{2,4})\s+(.+)$", stripped)
        if heading:
            level = len(heading.group(1))
            raw_title = heading.group(2)
            title = inline(raw_title)
            if level == 2:
                if re.match(r"^\d+\.\d+\s", raw_title):
                    story.append(Paragraph(title, STYLES["H2"]))
                else:
                    if not first_h2:
                        story.append(PageBreak())
                    first_h2 = False
                    story.append(Paragraph(title, STYLES["H1"]))
            elif level == 3:
                story.append(Paragraph(title, STYLES["H2"]))
            else:
                story.append(Paragraph(title, STYLES["H3"]))
            index += 1
            continue

        if stripped.startswith(">"):
            quote_lines = []
            while index < len(lines) and lines[index].strip().startswith(">"):
                quote_lines.append(lines[index].strip()[1:].strip())
                index += 1
            quote = " ".join(quote_lines)
            box = Table([[Paragraph(inline(quote), STYLES["Quote"])]], colWidths=[CONTENT_W - 4], style=TableStyle([
                ("BACKGROUND", (0, 0), (-1, -1), SOFT_BLUE),
                ("LINEBEFORE", (0, 0), (0, -1), 3, BLUE),
                ("LEFTPADDING", (0, 0), (-1, -1), 9),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 7),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
            ]))
            story.extend([box, Spacer(1, 7)])
            continue

        bullet = re.match(r"^(\s*)[-*]\s+(.+)$", line)
        if bullet:
            depth = len(bullet.group(1)) // 2
            style = ParagraphStyle(
                f"Bullet{depth}", parent=STYLES["Bullet"],
                leftIndent=13 + depth * 11, bulletIndent=2 + depth * 11,
            )
            story.append(Paragraph(inline(bullet.group(2)), style, bulletText="•"))
            index += 1
            continue

        numbered = re.match(r"^(\s*)(\d+)\.\s+(.+)$", line)
        if numbered:
            depth = len(numbered.group(1)) // 2
            style = ParagraphStyle(
                f"Number{depth}", parent=STYLES["Number"],
                leftIndent=17 + depth * 11,
            )
            story.append(Paragraph(inline(numbered.group(3)), style, bulletText=f"{numbered.group(2)}."))
            index += 1
            continue

        paragraph_lines = [stripped]
        index += 1
        while index < len(lines):
            nxt = lines[index].strip()
            if not nxt:
                break
            if nxt.startswith(("##", "```", ">", "|")) or re.match(r"^(\s*)[-*]\s+", lines[index]) or re.match(r"^(\s*)\d+\.\s+", lines[index]):
                break
            paragraph_lines.append(nxt)
            index += 1
        text = " ".join(paragraph_lines)
        style = STYLES["Lead"] if text.startswith("Chess Agent 是") else STYLES["Body"]
        story.append(Paragraph(inline(text), style))

    return story


def main() -> None:
    if not SOURCE.exists():
        raise SystemExit(f"missing source: {SOURCE}")
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    story = cover_story() + toc_story() + parse_markdown(SOURCE.read_text(encoding="utf-8"))
    doc = InterviewDocTemplate(str(OUTPUT))
    doc.multiBuild(story)
    print(OUTPUT)


if __name__ == "__main__":
    main()
